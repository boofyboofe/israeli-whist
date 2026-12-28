import { SUIT_RANK, type Card, type PlayerView } from '../engine';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import { popcount13 } from './knowledge';
import { computeZeroDanger } from './trickEstimator';

function hasRank(mask: number, rank: number): boolean {
  return (mask & (1 << (rank - 2))) !== 0;
}

/**
 * Evaluate how strong a 10-card remaining hand is for an offensive / trump-declaring role,
 * minus a gift penalty for valuable cards passed to the left opponent.
 */
function scoreOffense(
  remMasks: readonly [number, number, number, number],
  d0: Card,
  d1: Card,
  d2: Card,
  nextMinBid: number,
  evAware: boolean = false,
  leadingLate: boolean = false,
): number {
  let bestSuitScore = -Infinity;

  for (let trumpIdx = 0; trumpIdx < 4; trumpIdx++) {
    const tMask = remMasks[trumpIdx];
    const tLen = popcount13(tMask);
    let score = 0;

    // Candidate trump suit strength
    if (tLen >= 4) {
      score += (tLen - 3) * 2.1;
      if (tLen >= 5) score += 1.4;
      if (tLen >= 6) score += 1.2;
    } else {
      score += tLen * 0.4;
    }

    const hasTA = hasRank(tMask, 14);
    const hasTK = hasRank(tMask, 13);
    const hasTQ = hasRank(tMask, 12);
    const hasTJ = hasRank(tMask, 11);
    const hasT10 = hasRank(tMask, 10);

    if (hasTA) score += 1.9;
    if (hasTK) score += tLen >= 2 ? 1.4 : 0.4;
    if (hasTQ) score += tLen >= 3 ? 0.95 : 0.25;
    if (hasTJ) score += tLen >= 4 ? 0.6 : 0.15;
    if (hasT10) score += tLen >= 4 ? 0.3 : 0.05;

    // Solidity bonus for touching top honors
    if (hasTA && hasTK) score += 0.45;
    if (hasTK && hasTQ) score += 0.35;
    if (hasTQ && hasTJ) score += 0.25;

    // Side-suit structure (voids, singletons, aces, protected kings, penalty for awkward middle cards)
    for (let s = 0; s < 4; s++) {
      if (s === trumpIdx) continue;
      const m = remMasks[s];
      const len = popcount13(m);

      if (len === 0) {
        score += 2.2;
        continue;
      }
      if (len === 1) {
        score += 1.1;
        if (hasRank(m, 14)) score += 1.45;
        continue;
      }

      const hasA = hasRank(m, 14);
      const hasK = hasRank(m, 13);
      const hasQ = hasRank(m, 12);

      if (hasA) score += 1.5;
      if (hasK) score += hasA ? 1.0 : 0.75;
      if (hasQ) score += hasA || hasK ? 0.45 : 0.15;

      // Penalize awkward unguarded middle cards (8, 9, 10, J) in 2..3 card side suits
      if (len <= 3 && !hasA && !hasK) {
        const midCount = popcount13(m & 0x3c0); // ranks 8..11 -> bits 6..9
        score -= midCount * 0.28;
      }
    }

    // Scaling when escalating minBid is high
    if (nextMinBid >= 7 && tLen < 5) {
      score -= (nextMinBid - 6) * (evAware ? 1.15 : 0.4);
    }
    if (evAware && nextMinBid >= 7) {
      // Mediocre hands without concentrated top trump honors struggle to reach 7/8
      const topHonors = (hasTA ? 1 : 0) + (hasTK ? 1 : 0) + (hasTQ ? 1 : 0);
      if (topHonors < 2 && tLen <= 5) {
        score -= (nextMinBid - 5) * 0.7;
      }
    }
    if (evAware && leadingLate) {
      // Leading late in match: favor solid top trump honors over risky distribution gambles
      score += (hasTA ? 0.55 : 0) + (hasTK && tLen >= 2 ? 0.4 : 0);
    }

    if (score > bestSuitScore) {
      bestSuitScore = score;
    }
  }

  // Gift penalty for passing high cards or concentrated suits to left opponent
  let giftPenalty = 0;
  const discards = [d0, d1, d2];
  const suitCounts = [0, 0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const c = discards[i];
    suitCounts[SUIT_RANK[c.suit]]++;
    if (c.rank === 14) giftPenalty += 1.4;
    else if (c.rank === 13) giftPenalty += 0.8;
    else if (c.rank === 12) giftPenalty += 0.3;
  }
  for (let s = 0; s < 4; s++) {
    if (suitCounts[s] >= 2) {
      giftPenalty += 0.5;
    }
  }

  return bestSuitScore - giftPenalty;
}

/**
 * Evaluate how strong a 10-card remaining hand is for a 0-bid (+50/+25) strategy.
 * Shedding the 3 most dangerous high cards maximizes this score.
 */
function scoreZero(
  remMasks: readonly [number, number, number, number],
  d0: Card,
  d1: Card,
  d2: Card,
  evAware: boolean = false,
  nextMinBid: number = 5,
  leadingLate: boolean = false,
): number {
  const danger = computeZeroDanger(remMasks, 'NT', {
    isDeclarer: false,
    declarerBid: null,
    predictedMode: 'unknown',
  });

  // Base zero potential inversely proportional to remaining danger
  let score = 11.5 - danger * 3.4;

  if (evAware) {
    // At high minBid (7/8), viable zero-bid escape hands become relatively more valuable
    if (nextMinBid >= 7) {
      score += (nextMinBid - 6) * (danger < 1.2 ? 0.9 : -0.4);
    }
    // Leading late in match: reward low-danger safe hands, penalize shaky zero attempts
    if (leadingLate) {
      score += danger < 0.8 ? 0.8 : -0.7;
    }
  }

  // Reward low cards remaining and penalize any remaining high honors
  for (let s = 0; s < 4; s++) {
    const m = remMasks[s];
    if (m === 0) {
      score += 0.35;
      continue;
    }
    if (hasRank(m, 14)) score -= 2.2;
    if (hasRank(m, 13)) score -= 1.5;
    if (hasRank(m, 12)) score -= 0.85;
    if (hasRank(m, 11)) score -= 0.4;
    if (hasRank(m, 10)) score -= 0.15;

    // Reward low ducking cards (2..6)
    const lowCount = popcount13(m & 0x1f);
    score += lowCount * 0.25;
  }

  // Bonus for shedding high cards to left opponent (encourages them to open)
  const discards = [d0, d1, d2];
  for (let i = 0; i < 3; i++) {
    const r = discards[i].rank;
    if (r === 14) score += 0.8;
    else if (r === 13) score += 0.5;
    else if (r === 12) score += 0.3;
    else if (r === 11) score += 0.15;
  }

  return score;
}

/**
 * Exhaustively evaluates all C(13, 3) = 286 deterministic 3-card discard subsets
 * and selects the subset maximizing max(offenseScore, zeroScore), with ascending
 * canonical numericId tie-breaking.
 */
export function chooseFrischPass(
  view: PlayerView,
  config: AiConfig = BASELINE_AI_CONFIG,
): readonly [Card, Card, Card] {
  const hand = [...view.myHand].sort((a, b) => a.numericId - b.numericId);
  const n = hand.length;
  if (n < 3) {
    throw new Error(`Cannot choose Frisch pass with fewer than 3 cards (got ${n})`);
  }

  const evAware = config.evFrischPassing;
  let leadingLate = false;
  if (evAware) {
    const myScore = view.scores[view.mySeat];
    let bestOpp = -Infinity;
    for (let s = 0; s < 4; s++) {
      if (s === view.mySeat) continue;
      if (view.scores[s] > bestOpp) bestOpp = view.scores[s];
    }
    const inLateMatch =
      view.isTiebreaker ||
      (view.settings.gameEndMode === 'rounds'
        ? view.roundNumber >= Math.max(1, view.settings.targetRounds - 2)
        : Math.max(myScore, bestOpp) >= view.settings.targetScore - 60);
    leadingLate = inLateMatch && myScore - bestOpp >= 20;
  }

  const nextMinBid = view.settings.frischEscalatingMin
    ? Math.min(8, view.minBid + 1)
    : view.minBid;

  // Full hand suit masks
  const fullMasks: [number, number, number, number] = [0, 0, 0, 0];
  const cardSuit = new Int32Array(n);
  const cardBit = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = SUIT_RANK[hand[i].suit];
    const b = 1 << (hand[i].rank - 2);
    cardSuit[i] = s;
    cardBit[i] = b;
    fullMasks[s] |= b;
  }

  let bestScore = -Infinity;
  let bestI = 0;
  let bestJ = 1;
  let bestK = 2;

  const remMasks: [number, number, number, number] = [0, 0, 0, 0];

  for (let i = 0; i < n - 2; i++) {
    const si = cardSuit[i];
    const bi = cardBit[i];
    for (let j = i + 1; j < n - 1; j++) {
      const sj = cardSuit[j];
      const bj = cardBit[j];
      for (let k = j + 1; k < n; k++) {
        const sk = cardSuit[k];
        const bk = cardBit[k];

        remMasks[0] = fullMasks[0];
        remMasks[1] = fullMasks[1];
        remMasks[2] = fullMasks[2];
        remMasks[3] = fullMasks[3];
        remMasks[si] ^= bi;
        remMasks[sj] ^= bj;
        remMasks[sk] ^= bk;

        const off = scoreOffense(
          remMasks,
          hand[i],
          hand[j],
          hand[k],
          nextMinBid,
          evAware,
          leadingLate,
        );
        const zero = scoreZero(
          remMasks,
          hand[i],
          hand[j],
          hand[k],
          evAware,
          nextMinBid,
          leadingLate,
        );
        const total = off > zero ? off : zero;

        // Strictly greater preserves ascending canonical numericId tie-breaking
        if (total > bestScore + 1e-12) {
          bestScore = total;
          bestI = i;
          bestJ = j;
          bestK = k;
        }
      }
    }
  }

  return [hand[bestI], hand[bestJ], hand[bestK]];
}
