import { SUIT_RANK, nextSeat, type PlayerView, type Seat } from '../engine';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import {
  numericIdToRankIdx,
  numericIdToSuitIdx,
  popcount13,
  suitRankToNumericId,
} from './knowledge';
import {
  getPlayerMode,
  type CanonicalWorld,
  type CardBeliefMatrix,
  type ExactKnowledge,
} from './types';

import {
  checkHall3,
  sampleDeterministicProbabilisticWorlds,
  sampleGibbsMcmcWorlds,
} from './worldSampler';

const IPF_ITERATIONS = 10;
const PRIOR_FLOOR = 1e-4;

/**
 * Layer 2: Deterministic soft belief matrix P(card in seat) via
 * bidding/play-history priors and Sinkhorn/IPF normalization.
 */
export function buildCardBeliefs(
  view: PlayerView,
  knowledge: ExactKnowledge,
  config: AiConfig = BASELINE_AI_CONFIG,
): CardBeliefMatrix {
  const mySeat = view.mySeat;
  const probs = new Float64Array(52 * 4);

  // Fill exact known cards
  for (let p = 0; p < 4; p++) {
    for (let s = 0; s < 4; s++) {
      let mask = knowledge.knownCardsHeld[p][s];
      while (mask !== 0) {
        const lsb = mask & -mask;
        const rIdx = 31 - Math.clz32(lsb);
        const id = suitRankToNumericId(s, rIdx);
        probs[id * 4 + p] = 1.0;
        mask ^= lsb;
      }
    }
  }

  // Collect unassigned card IDs in canonical ascending numericId order
  const unassignedIds: number[] = [];
  for (let s = 0; s < 4; s++) {
    let mask = knowledge.unseenMask[s];
    while (mask !== 0) {
      const lsb = mask & -mask;
      const rIdx = 31 - Math.clz32(lsb);
      unassignedIds.push(suitRankToNumericId(s, rIdx));
      mask ^= lsb;
    }
  }

  const n = unassignedIds.length;
  if (n === 0) {
    return { unassignedIds, probs };
  }

  // Extract overcalled suit history per seat
  const overcalledSuits: [boolean[], boolean[], boolean[], boolean[]] = [
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
  ];
  for (let i = 0; i < view.biddingHistory.length; i++) {
    const entry = view.biddingHistory[i];
    const act = entry.action;
    if (act.type === 'openBid' || act.type === 'changeTrump') {
      if (act.trump !== 'NT' && act.trump !== view.currentTrump) {
        overcalledSuits[entry.seat][SUIT_RANK[act.trump]] = true;
      }
    }
  }

  // Extract play-history signals: SEEKING/SALVAGE_SEEKING opponent failed to beat a non-Ace in 3rd/4th seat
  const maxFailedRank: [number[], number[], number[], number[]] = [
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
  ];
  const trumpSuitIdx =
    view.currentTrump !== null && view.currentTrump !== 'NT'
      ? SUIT_RANK[view.currentTrump]
      : -1;

  const unlikelyTrump = [false, false, false, false];
  const avoidDuckLow: [number[], number[], number[], number[]] = [
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
  ];
  const avoidDuckHigh: [number[], number[], number[], number[]] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const richInf = config.richPlayInferences;
  const enhancedV29 = config.enhancedGibbsPosterior;
  const smartBelief = config.smartBeliefModel || enhancedV29;
  // v24: Lead-card inference trackers
  const seekLowLeadSuit: [boolean[], boolean[], boolean[], boolean[]] = [
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
  ];
  const avoidLeadMaxRank: [number[], number[], number[], number[]] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  // v29: Avoiding-slough upper-bound tracker (sloughing high card >= 10 implies unlikely to hold even higher)
  const maxAvoidSloughRank: [number[], number[], number[], number[]] = [
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
  ];

  if (view.completedTricks.length > 0 && view.phase === 'trick_play') {
    const runningWon = [0, 0, 0, 0];
    for (let t = 0; t < view.completedTricks.length; t++) {
      const trick = view.completedTricks[t];
      const remBefore = 13 - t;
      const plays = trick.plays;
      if (plays.length > 0) {
        const leadPlay = plays[0];
        const leadSuitIdx = SUIT_RANK[leadPlay.card.suit];
        let bestRank = leadPlay.card.rank;
        let trumped = leadSuitIdx === trumpSuitIdx;

        // v24: Lead-card play inferences
        if (smartBelief && leadPlay.seat !== mySeat && leadSuitIdx !== trumpSuitIdx) {
          const lp = leadPlay.seat;
          const lBid = view.bids[lp];
          if (lBid !== null) {
            const lMode = getPlayerMode(lBid, runningWon[lp], remBefore);
            if (
              (lMode === 'SEEKING' || lMode === 'SALVAGE_SEEKING') &&
              leadPlay.card.rank <= 7
            ) {
              seekLowLeadSuit[lp][leadSuitIdx] = true;
            } else if (
              lMode === 'AVOIDING_EXACT' ||
              lMode === 'AVOIDING_OVER'
            ) {
              if (leadPlay.card.rank > avoidLeadMaxRank[lp][leadSuitIdx]) {
                avoidLeadMaxRank[lp][leadSuitIdx] = leadPlay.card.rank;
              }
            }
          }
        }

        for (let i = 1; i < plays.length; i++) {
          const play = plays[i];
          const sIdx = SUIT_RANK[play.card.suit];
          const p = play.seat;
          const pBid = view.bids[p];

          if (p !== mySeat && pBid !== null) {
            const mode = getPlayerMode(pBid, runningWon[p], remBefore);
            if (
              i >= 2 &&
              sIdx === leadSuitIdx &&
              !trumped &&
              bestRank < 14 &&
              play.card.rank < bestRank &&
              (mode === 'SEEKING' || mode === 'SALVAGE_SEEKING')
            ) {
              if (bestRank < maxFailedRank[p][leadSuitIdx]) {
                maxFailedRank[p][leadSuitIdx] = bestRank;
              }
            }

            // v6: Void-no-ruff negative inference
            if (
              richInf &&
              sIdx !== leadSuitIdx &&
              leadSuitIdx !== trumpSuitIdx &&
              trumpSuitIdx >= 0 &&
              sIdx !== trumpSuitIdx &&
              (mode === 'SEEKING' || mode === 'SALVAGE_SEEKING')
            ) {
              unlikelyTrump[p] = true;
            }

            // v6: Avoiding opponent followed suit low when higher losing cards were below bestRank
            if (
              richInf &&
              sIdx === leadSuitIdx &&
              !trumped &&
              bestRank >= 10 &&
              play.card.rank <= 7 &&
              (mode === 'AVOIDING_EXACT' || mode === 'AVOIDING_OVER')
            ) {
              if (play.card.rank < avoidDuckLow[p][leadSuitIdx]) {
                avoidDuckLow[p][leadSuitIdx] = play.card.rank;
              }
              if (bestRank > avoidDuckHigh[p][leadSuitIdx]) {
                avoidDuckHigh[p][leadSuitIdx] = bestRank;
              }
            }

            // v29: Avoiding opponent void in lead suit sloughs highest-danger non-trump first
            if (
              enhancedV29 &&
              sIdx !== leadSuitIdx &&
              sIdx !== trumpSuitIdx &&
              play.card.rank >= 10 &&
              (mode === 'AVOIDING_EXACT' || mode === 'AVOIDING_OVER')
            ) {
              if (play.card.rank < maxAvoidSloughRank[p][sIdx]) {
                maxAvoidSloughRank[p][sIdx] = play.card.rank;
              }
            }
          }

          if (sIdx === trumpSuitIdx && !trumped) {
            trumped = true;
            bestRank = play.card.rank;
          } else if (
            (trumped && sIdx === trumpSuitIdx && play.card.rank > bestRank) ||
            (!trumped && sIdx === leadSuitIdx && play.card.rank > bestRank)
          ) {
            bestRank = play.card.rank;
          }
        }
      }
      runningWon[trick.winner]++;
    }
  }

  // Track seats that passed in opening bidding
  const passedOpening = [false, false, false, false];
  for (let i = 0; i < view.biddingHistory.length; i++) {
    const entry = view.biddingHistory[i];
    if (entry.action.type === 'pass') {
      passedOpening[entry.seat] = true;
    }
  }

  // Build prior matrix W[n * 4]
  const W = new Float64Array(n * 4);
  const declarer = view.declarer;
  const declarerBid =
    declarer !== null ? (view.bids[declarer] ?? view.currentHighBid ?? 5) : 5;
  const sharpPriors = config.biddingBeliefPriors;

  for (let i = 0; i < n; i++) {
    const id = unassignedIds[i];
    const sIdx = numericIdToSuitIdx(id);
    const rank = numericIdToRankIdx(id) + 2;
    const isTrump = sIdx === trumpSuitIdx;
    const rowOff = i * 4;

    for (let p = 0; p < 4; p++) {
      if (p === mySeat) continue;
      if (knowledge.unknownSlots[p] <= 0 || knowledge.knownVoids[p][sIdx]) {
        continue;
      }

      let w = 1.0;

      // Declarer priors
      if (p === declarer && view.currentTrump !== null) {
        if (view.currentTrump !== 'NT') {
          if (isTrump) {
            w *= sharpPriors
              ? 1.35 + 0.42 * declarerBid
              : 1.0 + 0.35 * declarerBid;
            if (rank >= (sharpPriors ? 10 : 11)) {
              w *= sharpPriors ? 1.75 : 1.4;
            }
          }
        } else if (rank >= (sharpPriors ? 12 : 12)) {
          w *= sharpPriors
            ? 1.45 + 0.3 * declarerBid
            : 1.0 + 0.25 * declarerBid;
        }
      }

      const pBid = view.bids[p];
      if (pBid === 0) {
        if (sharpPriors) {
          if (rank === 14) w *= 0.08;
          else if (rank === 13) w *= 0.14;
          else if (rank >= 10) w *= 0.22;
          if (isTrump) w *= rank >= 10 ? 0.18 : 0.28;
          if (rank <= 6) w *= 2.1;
        } else {
          if (rank >= 11) w *= 0.15;
          if (isTrump) w *= 0.25;
          if (rank <= 6) w *= 1.8;
        }
      } else if (pBid !== null && pBid >= 4 && p !== declarer) {
        if (rank >= 12 || isTrump) {
          w *= sharpPriors ? 1.35 + 0.25 * pBid : 1.0 + 0.2 * pBid;
        }
      } else if (sharpPriors && pBid === 1 && p !== declarer) {
        // Low 1-bidder slightly less likely to hold Aces/high trumps
        if (rank === 14) w *= 0.72;
        if (isTrump && rank >= 11) w *= 0.75;
      }

      // Passed-opening cap: player who passed minBid is slightly less likely to hold monster honors
      if (sharpPriors && passedOpening[p] && p !== declarer && rank >= 13) {
        w *= 0.85;
      }

      // Overcalled suit history
      if (overcalledSuits[p][sIdx]) {
        w *= sharpPriors ? 2.6 : 2.2;
      }

      // Play-history signal
      if (rank > maxFailedRank[p][sIdx]) {
        w *= sharpPriors ? 0.18 : 0.25;
      }

      // v6: Rich play inferences (void-no-ruff & avoiding low-duck)
      if (richInf) {
        if (unlikelyTrump[p] && isTrump) {
          w *= 0.15;
        }
        if (
          rank > avoidDuckLow[p][sIdx] &&
          rank < avoidDuckHigh[p][sIdx]
        ) {
          w *= 0.35;
        }
      }

      // v24: Lead-card play inferences
      if (smartBelief) {
        if (seekLowLeadSuit[p][sIdx] && rank === 14) {
          w *= 0.55;
        }
        if (avoidLeadMaxRank[p][sIdx] > 0 && rank < avoidLeadMaxRank[p][sIdx]) {
          w *= 0.45;
        }
      }

      // v29: Avoiding-slough upper-bound inference
      if (enhancedV29 && rank > maxAvoidSloughRank[p][sIdx]) {
        w *= 0.45;
      }

      W[rowOff + p] = w < PRIOR_FLOOR ? PRIOR_FLOOR : w;
    }
  }

  // Sinkhorn / Iterative Proportional Fitting
  for (let iter = 0; iter < IPF_ITERATIONS; iter++) {
    // Row normalization (each card sums to 1.0)
    for (let i = 0; i < n; i++) {
      const rowOff = i * 4;
      const sum = W[rowOff] + W[rowOff + 1] + W[rowOff + 2] + W[rowOff + 3];
      if (sum > 1e-12) {
        const inv = 1.0 / sum;
        W[rowOff] *= inv;
        W[rowOff + 1] *= inv;
        W[rowOff + 2] *= inv;
        W[rowOff + 3] *= inv;
      } else {
        const sIdx = numericIdToSuitIdx(unassignedIds[i]);
        let elig = 0;
        for (let p = 0; p < 4; p++) {
          if (
            p !== mySeat &&
            knowledge.unknownSlots[p] > 0 &&
            !knowledge.knownVoids[p][sIdx]
          ) {
            elig++;
          }
        }
        if (elig > 0) {
          const u = 1.0 / elig;
          for (let p = 0; p < 4; p++) {
            if (
              p !== mySeat &&
              knowledge.unknownSlots[p] > 0 &&
              !knowledge.knownVoids[p][sIdx]
            ) {
              W[rowOff + p] = u;
            }
          }
        } else {
          // Fallback if synthetic fixture has impossible voids
          let capElig = 0;
          for (let p = 0; p < 4; p++) {
            if (p !== mySeat && knowledge.unknownSlots[p] > 0) capElig++;
          }
          if (capElig > 0) {
            const u = 1.0 / capElig;
            for (let p = 0; p < 4; p++) {
              if (p !== mySeat && knowledge.unknownSlots[p] > 0) {
                W[rowOff + p] = u;
              }
            }
          }
        }
      }
    }

    // Column normalization (each opponent sums to unknownSlots[p])
    for (let p = 0; p < 4; p++) {
      if (p === mySeat) continue;
      const target = knowledge.unknownSlots[p];
      if (target <= 0) continue;
      let colSum = 0;
      for (let i = 0; i < n; i++) {
        colSum += W[i * 4 + p];
      }
      if (colSum > 1e-12) {
        const scale = target / colSum;
        for (let i = 0; i < n; i++) {
          W[i * 4 + p] *= scale;
        }
      }
    }
  }

  // Final row normalization and write to probs
  for (let i = 0; i < n; i++) {
    const rowOff = i * 4;
    const id = unassignedIds[i];
    const sum = W[rowOff] + W[rowOff + 1] + W[rowOff + 2] + W[rowOff + 3];
    if (sum > 1e-12) {
      const inv = 1.0 / sum;
      for (let p = 0; p < 4; p++) {
        probs[id * 4 + p] = W[rowOff + p] * inv;
      }
    }
  }

  return { unassignedIds, probs };
}

function createBaseHands(knowledge: ExactKnowledge): Int32Array {
  const hands = new Int32Array(16);
  for (let p = 0; p < 4; p++) {
    for (let s = 0; s < 4; s++) {
      hands[p * 4 + s] = knowledge.knownCardsHeld[p][s];
    }
  }
  return hands;
}

function handsEqual(a: Int32Array, b: Int32Array): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Layer 3: Construct up to 3 deterministic Canonical Worlds {W1, W2, W3}
 * satisfying all hard void & hand-count constraints via exact 3-bin Hall's theorem.
 */
export function buildCanonicalWorlds(
  view: PlayerView,
  knowledge: ExactKnowledge,
  beliefs: CardBeliefMatrix,
  config: AiConfig = BASELINE_AI_CONFIG,
): CanonicalWorld[] {
  const baseHands = createBaseHands(knowledge);
  const unassigned = beliefs.unassignedIds;
  if (unassigned.length === 0) {
    return [{ hands: baseHands, weight: 1.0, label: 'W1' }];
  }

  const mySeat = view.mySeat;
  const opps: [Seat, Seat, Seat] = [0, 1, 2];
  let oppIdx = 0;
  for (let s = 0; s < 4; s++) {
    if (s !== mySeat) {
      opps[oppIdx++] = s as Seat;
    }
  }

  const baseCap = new Int32Array(3);
  for (let k = 0; k < 3; k++) {
    baseCap[k] = knowledge.unknownSlots[opps[k]];
  }

  const totalCap = baseCap[0] + baseCap[1] + baseCap[2];
  const n = unassigned.length;

  // Precompute eligibility bitmask (3-bit) and margin for each unassigned card
  const eligMasks = new Int32Array(n);
  const bitCounts = new Int32Array(n);
  const margins = new Float64Array(n);
  const maxProbs = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const id = unassigned[i];
    const sIdx = numericIdToSuitIdx(id);
    let m = 0;
    let bc = 0;
    let p1 = -1;
    let p2 = -1;

    for (let k = 0; k < 3; k++) {
      if (baseCap[k] > 0 && !knowledge.knownVoids[opps[k]][sIdx]) {
        m |= 1 << k;
        bc++;
        const pr = beliefs.probs[id * 4 + opps[k]];
        if (pr > p1) {
          p2 = p1;
          p1 = pr;
        } else if (pr > p2) {
          p2 = pr;
        }
      }
    }
    eligMasks[i] = m;
    bitCounts[i] = bc;
    maxProbs[i] = p1 < 0 ? 0 : p1;
    margins[i] = p1 < 0 ? 0 : p2 < 0 ? p1 : p1 - p2;
  }

  // Deterministic card ordering: fewest eligible opponents -> highest margin -> ascending numericId
  const order: number[] = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => {
    if (bitCounts[a] !== bitCounts[b]) return bitCounts[a] - bitCounts[b];
    if (margins[a] !== margins[b]) return margins[b] - margins[a];
    return unassigned[a] - unassigned[b];
  });

  // Check if initial 3-bin Hall's theorem holds
  const initCounts = new Int32Array(8);
  let hallPossible = totalCap === n;
  if (hallPossible) {
    for (let i = 0; i < n; i++) {
      if (eligMasks[i] === 0) {
        hallPossible = false;
        break;
      }
      initCounts[eligMasks[i]]++;
    }
    if (hallPossible && !checkHall3(initCounts, baseCap)) {
      hallPossible = false;
    }
  }

  const solveAssignment = (
    scoreFn: (cardIdx: number, oppK: number) => number,
  ): Int32Array => {
    const hands = new Int32Array(baseHands);
    const cap = new Int32Array(baseCap);
    const counts = new Int32Array(initCounts);
    const pref = [0, 1, 2];

    for (let oi = 0; oi < n; oi++) {
      const idx = order[oi];
      const id = unassigned[idx];
      const sIdx = numericIdToSuitIdx(id);
      const rBit = 1 << numericIdToRankIdx(id);
      const m = eligMasks[idx];

      // Sort 3 opponent indices by descending preference score, tie-breaking by ascending seat
      const sc0 = scoreFn(idx, 0);
      const sc1 = scoreFn(idx, 1);
      const sc2 = scoreFn(idx, 2);
      const scores = [sc0, sc1, sc2];
      pref[0] = 0;
      pref[1] = 1;
      pref[2] = 2;
      pref.sort((a, b) => {
        if (scores[a] !== scores[b]) return scores[b] - scores[a];
        return opps[a] - opps[b];
      });

      let chosen = -1;
      if (hallPossible) {
        counts[m]--;
        for (let p = 0; p < 3; p++) {
          const k = pref[p];
          if ((m & (1 << k)) === 0 || cap[k] <= 0) continue;
          cap[k]--;
          if (checkHall3(counts, cap)) {
            chosen = k;
            break;
          }
          cap[k]++;
        }
      }

      // Fallback (synthetic fixture with impossible voids or capacity mismatch)
      if (chosen === -1) {
        for (let p = 0; p < 3; p++) {
          const k = pref[p];
          if ((m & (1 << k)) !== 0 && cap[k] > 0) {
            cap[k]--;
            chosen = k;
            break;
          }
        }
      }
      if (chosen === -1) {
        for (let p = 0; p < 3; p++) {
          const k = pref[p];
          if (cap[k] > 0) {
            cap[k]--;
            chosen = k;
            break;
          }
        }
      }

      if (chosen !== -1) {
        hands[opps[chosen] * 4 + sIdx] |= rBit;
      }
    }

    return hands;
  };

  // World 1: Mode (Most-Likely)
  const w1Hands = solveAssignment((idx, k) => {
    const id = unassigned[idx];
    return Math.log(beliefs.probs[id * 4 + opps[k]] + 1e-6);
  });

  // Determine target number of canonical worlds
  const useProbSampling =
    config.deterministicWorldSampling || config.gibbsMcmcWorldSampling;
  const desiredWorlds =
    config.worldCountOverride !== undefined
      ? Math.max(1, Math.min(64, Math.floor(config.worldCountOverride)))
      : useProbSampling
        ? 24
        : config.bayesianWorldReweighting
          ? 32
          : config.pimcMidgameRollouts
            ? 12
            : config.richPlayInferences
              ? 5
              : 3;

  if (useProbSampling && hallPossible) {
    const sampleCtx = {
      view,
      knowledge,
      beliefs,
      baseHands,
      opps,
      baseCap,
      eligMasks,
      bitCounts,
      initCounts,
      desiredWorlds,
      w1Hands,
      enhancedPosterior: config.enhancedGibbsPosterior,
    };
    return config.gibbsMcmcWorldSampling
      ? sampleGibbsMcmcWorlds(sampleCtx)
      : sampleDeterministicProbabilisticWorlds(sampleCtx);
  }

  // World 2: Conservative / Threat World
  const behindSeat = nextSeat(mySeat);
  const trumpSuitIdx =
    view.currentTrump !== null && view.currentTrump !== 'NT'
      ? SUIT_RANK[view.currentTrump]
      : -1;

  const w2Hands = solveAssignment((idx, k) => {
    const id = unassigned[idx];
    const sIdx = numericIdToSuitIdx(id);
    const rank = numericIdToRankIdx(id) + 2;
    const seat = opps[k];
    let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
    if (maxProbs[idx] < 0.75) {
      const isKey = rank >= 10 || sIdx === trumpSuitIdx;
      if (isKey) {
        if (seat === behindSeat) score += 0.55;
        if (seat === view.declarer) score += 0.35;
      } else if (rank <= 6 && view.bids[seat] === 0) {
        score += 0.45;
      }
    }
    return score;
  });

  // World 3: Alternate-Split World (swap 1st and 2nd most likely eligible seats for uncertain cards)
  const w3Hands = solveAssignment((idx, k) => {
    const id = unassigned[idx];
    const seat = opps[k];
    const pr = beliefs.probs[id * 4 + seat];
    if (maxProbs[idx] < 0.85 && bitCounts[idx] >= 2) {
      // Find top-1 and top-2 among eligible opponents
      let bestK = -1;
      let secondK = -1;
      let bestP = -1;
      let secondP = -1;
      const m = eligMasks[idx];
      for (let j = 0; j < 3; j++) {
        if ((m & (1 << j)) === 0) continue;
        const pj = beliefs.probs[id * 4 + opps[j]];
        if (pj > bestP) {
          secondP = bestP;
          secondK = bestK;
          bestP = pj;
          bestK = j;
        } else if (pj > secondP) {
          secondP = pj;
          secondK = j;
        }
      }
      if (k === bestK && secondK !== -1) {
        return Math.log(secondP + 1e-6) - 0.05;
      }
      if (k === secondK && bestK !== -1) {
        return Math.log(bestP + 1e-6) + 0.05;
      }
    }
    return Math.log(pr + 1e-6);
  });

  // Deduplicate and normalize weights
  let raw: {
    hands: Int32Array;
    weight: number;
    label: string;
  }[];

  if (
    config.richPlayInferences ||
    config.pimcMidgameRollouts ||
    config.bayesianWorldReweighting ||
    desiredWorlds > 3
  ) {
    const oppLeft = ((mySeat + 1) & 3) as Seat;
    const oppAcross = ((mySeat + 2) & 3) as Seat;
    const oppRight = ((mySeat + 3) & 3) as Seat;

    const w4Hands = solveAssignment((idx, k) => {
      const id = unassigned[idx];
      const sIdx = numericIdToSuitIdx(id);
      const rank = numericIdToRankIdx(id) + 2;
      const seat = opps[k];
      let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
      if (maxProbs[idx] < 0.78 && (rank >= 10 || sIdx === trumpSuitIdx)) {
        if (seat === oppRight) score += 0.6;
      }
      return score;
    });

    const w5Hands = solveAssignment((idx, k) => {
      const id = unassigned[idx];
      const sIdx = numericIdToSuitIdx(id);
      const seat = opps[k];
      let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
      if (
        maxProbs[idx] < 0.8 &&
        sIdx === trumpSuitIdx &&
        view.declarer !== null
      ) {
        // Alternate split: trumps shifted away from declarer
        if (seat === view.declarer) score -= 0.45;
        else score += 0.25;
      }
      return score;
    });

    if (
      config.pimcMidgameRollouts ||
      config.bayesianWorldReweighting ||
      desiredWorlds > 5
    ) {
      const makeHonorBias = (targetSeat: Seat, boost: number) =>
        solveAssignment((idx, k) => {
          const id = unassigned[idx];
          const sIdx = numericIdToSuitIdx(id);
          const rank = numericIdToRankIdx(id) + 2;
          const seat = opps[k];
          let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
          if (maxProbs[idx] < 0.85 && (rank >= 11 || sIdx === trumpSuitIdx)) {
            score += seat === targetSeat ? boost : -boost * 0.35;
          }
          return score;
        });

      const makeTrumpBias = (targetSeat: Seat, boost: number) =>
        solveAssignment((idx, k) => {
          const id = unassigned[idx];
          const sIdx = numericIdToSuitIdx(id);
          const seat = opps[k];
          let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
          if (maxProbs[idx] < 0.88 && sIdx === trumpSuitIdx) {
            score += seat === targetSeat ? boost : -boost * 0.4;
          } else if (
            maxProbs[idx] < 0.85 &&
            trumpSuitIdx < 0 &&
            numericIdToRankIdx(id) + 2 >= 12
          ) {
            score += seat === targetSeat ? boost : -boost * 0.4;
          }
          return score;
        });

      const makeModSwap = (mod: number, rem: number) =>
        solveAssignment((idx, k) => {
          const id = unassigned[idx];
          const seat = opps[k];
          const pr = beliefs.probs[id * 4 + seat];
          if (
            idx % mod === rem &&
            maxProbs[idx] < 0.88 &&
            bitCounts[idx] >= 2
          ) {
            let bestK = -1;
            let secondK = -1;
            let bestP = -1;
            let secondP = -1;
            const m = eligMasks[idx];
            for (let j = 0; j < 3; j++) {
              if ((m & (1 << j)) === 0) continue;
              const pj = beliefs.probs[id * 4 + opps[j]];
              if (pj > bestP) {
                secondP = bestP;
                secondK = bestK;
                bestP = pj;
                bestK = j;
              } else if (pj > secondP) {
                secondP = pj;
                secondK = j;
              }
            }
            if (k === bestK && secondK !== -1) {
              return Math.log(secondP + 1e-6) - 0.1;
            }
            if (k === secondK && bestK !== -1) {
              return Math.log(bestP + 1e-6) + 0.1;
            }
          }
          return Math.log(pr + 1e-6);
        });

      raw = [
        { hands: w1Hands, weight: 0.22, label: 'W1' },
        { hands: w2Hands, weight: 0.12, label: 'W2' },
        { hands: w3Hands, weight: 0.1, label: 'W3' },
        { hands: w4Hands, weight: 0.08, label: 'W4' },
        { hands: w5Hands, weight: 0.08, label: 'W5' },
        { hands: makeHonorBias(oppLeft, 0.7), weight: 0.07, label: 'W6' },
        { hands: makeHonorBias(oppRight, 0.85), weight: 0.07, label: 'W7' },
        { hands: makeHonorBias(oppAcross, 0.75), weight: 0.06, label: 'W8' },
        { hands: makeTrumpBias(oppLeft, 0.8), weight: 0.05, label: 'W9' },
        { hands: makeTrumpBias(oppRight, 0.8), weight: 0.05, label: 'W10' },
        { hands: makeModSwap(2, 0), weight: 0.05, label: 'W11' },
        { hands: makeModSwap(2, 1), weight: 0.05, label: 'W12' },
      ];

      if (config.bayesianWorldReweighting || desiredWorlds > 12) {
        const makeSuitBias = (suitTarget: number, targetSeat: Seat, boost: number) =>
          solveAssignment((idx, k) => {
            const id = unassigned[idx];
            const sIdx = numericIdToSuitIdx(id);
            const seat = opps[k];
            let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
            if (maxProbs[idx] < 0.9 && sIdx === suitTarget) {
              score += seat === targetSeat ? boost : -boost * 0.4;
            }
            return score;
          });

        let wNum = 13;
        // 12 suit-specific concentration worlds (4 suits × 3 opponents)
        for (let s = 0; s < 4 && raw.length < desiredWorlds; s++) {
          for (let oi = 0; oi < 3 && raw.length < desiredWorlds; oi++) {
            raw.push({
              hands: makeSuitBias(s, opps[oi], 0.9),
              weight: 0.035,
              label: `W${wNum++}`,
            });
          }
        }
        // Declarer trump-heavy / light world
        if (raw.length < desiredWorlds) {
          raw.push({
            hands: solveAssignment((idx, k) => {
              const id = unassigned[idx];
              const sIdx = numericIdToSuitIdx(id);
              const seat = opps[k];
              let score = Math.log(beliefs.probs[id * 4 + seat] + 1e-6);
              if (maxProbs[idx] < 0.9 && view.declarer !== null) {
                if (sIdx === trumpSuitIdx || (trumpSuitIdx < 0 && numericIdToRankIdx(id) + 2 >= 11)) {
                  score += seat === view.declarer ? 1.05 : -0.45;
                }
              }
              return score;
            }),
            weight: 0.04,
            label: `W${wNum++}`,
          });
        }
        // Modular parity swaps (mod 3 and mod 4)
        for (let rem = 0; rem < 3 && raw.length < desiredWorlds; rem++) {
          raw.push({
            hands: makeModSwap(3, rem),
            weight: 0.035,
            label: `W${wNum++}`,
          });
        }
        for (let rem = 0; rem < 4 && raw.length < desiredWorlds; rem++) {
          raw.push({
            hands: makeModSwap(4, rem),
            weight: 0.03,
            label: `W${wNum++}`,
          });
        }
      }
    } else {
      raw = [
        { hands: w1Hands, weight: 0.36, label: 'W1' },
        { hands: w2Hands, weight: 0.22, label: 'W2' },
        { hands: w3Hands, weight: 0.18, label: 'W3' },
        { hands: w4Hands, weight: 0.14, label: 'W4' },
        { hands: w5Hands, weight: 0.1, label: 'W5' },
      ];
    }
  } else {
    raw = [
      { hands: w1Hands, weight: 0.5, label: 'W1' },
      { hands: w2Hands, weight: 0.3, label: 'W2' },
      { hands: w3Hands, weight: 0.2, label: 'W3' },
    ];
  }

  if (config.worldCountOverride !== undefined && desiredWorlds < raw.length) {
    raw = raw.slice(0, desiredWorlds);
  }

  const deduped: {
    hands: Int32Array;
    weight: number;
    label: string;
    order: number;
  }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cand = raw[i];
    let merged = false;
    for (let j = 0; j < deduped.length; j++) {
      if (handsEqual(deduped[j].hands, cand.hands)) {
        deduped[j].weight += cand.weight;
        merged = true;
        break;
      }
    }
    if (!merged) {
      deduped.push({
        hands: cand.hands,
        weight: cand.weight,
        label: cand.label,
        order: deduped.length,
      });
    }
  }

  if (
    config.bayesianWorldReweighting &&
    view.phase === 'trick_play' &&
    deduped.length > 1
  ) {
    reweightWorldsByPlayHistory(view, deduped);
  }

  let totalWeight = 0;
  for (let i = 0; i < deduped.length; i++) totalWeight += deduped[i].weight;
  const invTotal = totalWeight > 0 ? 1.0 / totalWeight : 1.0;

  const normalized = deduped.map((w) => ({
    hands: w.hands,
    weight: w.weight * invTotal,
    label: w.label,
    order: w.order,
  }));

  if (config.bayesianWorldReweighting) {
    normalized.sort((a, b) => {
      if (Math.abs(b.weight - a.weight) > 1e-12) return b.weight - a.weight;
      return a.order - b.order;
    });
  }

  return normalized.map(({ hands, weight, label }) => ({
    hands,
    weight,
    label,
  }));
}

/**
 * v16: Bayesian posterior reweighting of canonical worlds using observed opponent
 * play history (failed-to-beat, void-no-ruff, avoiding-duck, avoiding-high-lead)
 * and remaining hand-strength vs contract consistency.
 */
function reweightWorldsByPlayHistory(
  view: PlayerView,
  worlds: { hands: Int32Array; weight: number; label: string; order: number }[],
): void {
  const mySeat = view.mySeat;
  const trumpSuitIdx =
    view.currentTrump !== null && view.currentTrump !== 'NT'
      ? SUIT_RANK[view.currentTrump]
      : -1;

  // Collect observed negative-likelihood events per opponent
  const seekFailAbove: [number[], number[], number[], number[]] = [
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
  ];
  const seekNoRuff = [false, false, false, false];
  const avoidGapLow: [number[], number[], number[], number[]] = [
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
  ];
  const avoidGapHigh: [number[], number[], number[], number[]] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const avoidLeadHigh: [number[], number[], number[], number[]] = [
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
    [15, 15, 15, 15],
  ];

  const runningWon = [0, 0, 0, 0];
  const inspectTrick = (
    plays: readonly { readonly seat: Seat; readonly card: { readonly suit: 'spades' | 'hearts' | 'diamonds' | 'clubs'; readonly rank: number } }[],
    remBefore: number,
  ) => {
    if (plays.length === 0) return;
    const leadSuitIdx = SUIT_RANK[plays[0].card.suit];
    const leadSeat = plays[0].seat;
    const leadRank = plays[0].card.rank;
    const leadBid = view.bids[leadSeat];
    if (leadSeat !== mySeat && leadBid !== null && leadRank >= 9) {
      const lm = getPlayerMode(leadBid, runningWon[leadSeat], remBefore);
      if (lm === 'AVOIDING_EXACT' || lm === 'AVOIDING_OVER') {
        if (leadRank < avoidLeadHigh[leadSeat][leadSuitIdx]) {
          avoidLeadHigh[leadSeat][leadSuitIdx] = leadRank;
        }
      }
    }

    let bestRank = leadRank;
    let trumped = leadSuitIdx === trumpSuitIdx;

    for (let i = 1; i < plays.length; i++) {
      const play = plays[i];
      const p = play.seat;
      const sIdx = SUIT_RANK[play.card.suit];
      const r = play.card.rank;
      const pBid = view.bids[p];

      if (p !== mySeat && pBid !== null) {
        const mode = getPlayerMode(pBid, runningWon[p], remBefore);
        const seeking = mode === 'SEEKING' || mode === 'SALVAGE_SEEKING';
        if (seeking) {
          if (i >= 2 && sIdx === leadSuitIdx && !trumped && bestRank < 14 && r < bestRank) {
            if (bestRank < seekFailAbove[p][leadSuitIdx]) {
              seekFailAbove[p][leadSuitIdx] = bestRank;
            }
          }
          if (
            sIdx !== leadSuitIdx &&
            leadSuitIdx !== trumpSuitIdx &&
            trumpSuitIdx >= 0 &&
            sIdx !== trumpSuitIdx
          ) {
            seekNoRuff[p] = true;
          }
        } else {
          if (sIdx === leadSuitIdx && !trumped && r < bestRank) {
            if (r < avoidGapLow[p][leadSuitIdx]) avoidGapLow[p][leadSuitIdx] = r;
            if (bestRank > avoidGapHigh[p][leadSuitIdx]) avoidGapHigh[p][leadSuitIdx] = bestRank;
          }
        }
      }

      if (sIdx === trumpSuitIdx && !trumped) {
        trumped = true;
        bestRank = r;
      } else if (
        (trumped && sIdx === trumpSuitIdx && r > bestRank) ||
        (!trumped && sIdx === leadSuitIdx && r > bestRank)
      ) {
        bestRank = r;
      }
    }
  };

  for (let t = 0; t < view.completedTricks.length; t++) {
    const tr = view.completedTricks[t];
    inspectTrick(tr.plays, 13 - t);
    runningWon[tr.winner]++;
  }
  if (view.currentTrick.length > 0) {
    inspectTrick(view.currentTrick, 13 - view.completedTricks.length);
  }

  // Evaluate log-likelihood of each canonical world
  for (let wi = 0; wi < worlds.length; wi++) {
    const h = worlds[wi].hands;
    let logLik = 0;

    for (let p = 0; p < 4; p++) {
      if (p === mySeat) continue;
      const base = p * 4;

      // 1. Play-history consistency penalties
      if (seekNoRuff[p] && trumpSuitIdx >= 0) {
        logLik -= 1.1 * popcount13(h[base + trumpSuitIdx]);
      }

      for (let s = 0; s < 4; s++) {
        let m = h[base + s];
        if (m === 0) continue;
        const failMax = seekFailAbove[p][s];
        const gapLo = avoidGapLow[p][s];
        const gapHi = avoidGapHigh[p][s];
        const leadHi = avoidLeadHigh[p][s];

        if (failMax < 15) {
          const above = m & ~((1 << (failMax - 1)) - 1);
          logLik -= 1.4 * popcount13(above);
        }
        if (gapHi > gapLo) {
          while (m !== 0) {
            const lsb = m & -m;
            const r = (31 - Math.clz32(lsb)) + 2;
            m ^= lsb;
            if (r > gapLo && r < gapHi) logLik -= 0.85;
          }
          m = h[base + s];
        }
        if (leadHi < 15) {
          const lowerMask = m & ((1 << (leadHi - 2)) - 1);
          if (lowerMask !== 0) logLik -= 0.55;
        }
      }

      // 2. Bid-strength consistency
      const bid = view.bids[p];
      if (bid !== null) {
        let estExtra = 0;
        for (let s = 0; s < 4; s++) {
          const m = h[base + s];
          if (m === 0) continue;
          const len = popcount13(m);
          if (m & (1 << 12)) estExtra += s === trumpSuitIdx ? 0.95 : 0.85;
          if (m & (1 << 11)) estExtra += s === trumpSuitIdx ? 0.72 : 0.5;
          if (m & (1 << 10)) estExtra += s === trumpSuitIdx ? 0.45 : 0.22;
          if (s === trumpSuitIdx && len >= 2) {
            estExtra += (len - 1) * 0.42;
          }
        }
        const implied = view.tricksWon[p] + estExtra;
        const diff = Math.abs(implied - bid);
        if (diff > 1.3) {
          logLik -= 0.25 * (diff - 1.3);
        }
      }
    }

    const clampedLogLik = logLik < -8 ? -8 : logLik;
    worlds[wi].weight *= Math.exp(clampedLogLik);
  }
}
