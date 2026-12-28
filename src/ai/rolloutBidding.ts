import { SUIT_RANK, type Card, type GameMode, type Seat, type Trump } from '../engine';
import {
  highestRankIdxFromMask,
  lowestRankIdxFromMask,
  popcount13,
} from './knowledge';
import { rolloutTricksWon } from './rolloutEngine';
import type { TrickDistribution } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function cardBeatsSim(
  s: number,
  r: number,
  curWinSuit: number,
  curWinRank: number,
  leadSuit: number,
  trumpIdx: number,
): boolean {
  if (s === curWinSuit) return r > curWinRank;
  if (s === trumpIdx && curWinSuit !== trumpIdx) return true;
  if (curWinSuit === trumpIdx) return false;
  return s === leadSuit && curWinSuit !== leadSuit;
}

function pickSimCard(
  hands: Int32Array,
  seat: number,
  trickPos: number,
  leadSuit: number,
  curWinSuit: number,
  curWinRank: number,
  trumpIdx: number,
  seeking: boolean,
): { s: number; r: number } {
  const base = seat * 4;
  if (trickPos === 0) {
    // Lead: seeking leads highest non-trump ace/winner or longest suit; otherwise lowest card
    let chosenS = -1;
    let chosenR = -1;
    if (seeking) {
      let bestScore = -1;
      for (let s = 0; s < 4; s++) {
        const m = hands[base + s];
        if (m === 0) continue;
        const hi = highestRankIdxFromMask(m);
        const len = popcount13(m);
        const sc = hi + (s === trumpIdx ? 3 : 0) + len * 0.4;
        if (sc > bestScore) {
          bestScore = sc;
          chosenS = s;
          chosenR = hi;
        }
      }
    } else {
      let bestRank = 99;
      for (let s = 0; s < 4; s++) {
        const m = hands[base + s];
        if (m === 0) continue;
        const lo = lowestRankIdxFromMask(m);
        const adj = lo + (s === trumpIdx ? 4 : 0);
        if (adj < bestRank) {
          bestRank = adj;
          chosenS = s;
          chosenR = lo;
        }
      }
    }
    return { s: chosenS, r: chosenR };
  }

  const followMask = hands[base + leadSuit];
  if (followMask !== 0) {
    if (curWinSuit === leadSuit) {
      const aboveMask = followMask & ~((1 << (curWinRank + 1)) - 1);
      const belowMask = followMask & ((1 << curWinRank) - 1);
      if (seeking) {
        if (aboveMask !== 0) {
          return { s: leadSuit, r: lowestRankIdxFromMask(aboveMask) };
        }
        return { s: leadSuit, r: lowestRankIdxFromMask(followMask) };
      } else {
        if (belowMask !== 0) {
          return { s: leadSuit, r: highestRankIdxFromMask(belowMask) };
        }
        return { s: leadSuit, r: lowestRankIdxFromMask(followMask) };
      }
    }
    return {
      s: leadSuit,
      r: seeking
        ? lowestRankIdxFromMask(followMask)
        : highestRankIdxFromMask(followMask),
    };
  }

  // Void in lead suit
  if (seeking && trumpIdx >= 0) {
    const tMask = hands[base + trumpIdx];
    if (tMask !== 0) {
      if (curWinSuit !== trumpIdx) {
        return { s: trumpIdx, r: lowestRankIdxFromMask(tMask) };
      }
      const overMask = tMask & ~((1 << (curWinRank + 1)) - 1);
      if (overMask !== 0) {
        return { s: trumpIdx, r: lowestRankIdxFromMask(overMask) };
      }
    }
  }

  // Discard: seeking discards lowest non-trump; avoiding discards highest non-trump
  let bestS = -1;
  let bestR = seeking ? 99 : -1;
  for (let s = 0; s < 4; s++) {
    if (s === trumpIdx) continue;
    const m = hands[base + s];
    if (m === 0) continue;
    const r = seeking ? lowestRankIdxFromMask(m) : highestRankIdxFromMask(m);
    if ((seeking && r < bestR) || (!seeking && r > bestR)) {
      bestR = r;
      bestS = s;
    }
  }
  if (bestS !== -1) return { s: bestS, r: bestR };

  // Only trump left
  const tm = hands[base + trumpIdx];
  return {
    s: trumpIdx,
    r: seeking ? lowestRankIdxFromMask(tm) : highestRankIdxFromMask(tm),
  };
}

/**
 * Deterministic 5-deal rollout estimator blended with the analytical trickEstimator.
 * Evaluates 5 canonical opponent card splits across all 13 tricks with zero RNG.
 */
export function blendWithRolloutEstimate(
  hand: readonly Card[],
  trump: Trump,
  isDeclarer: boolean,
  baseDist: TrickDistribution,
): TrickDistribution {
  if (hand.length !== 13) {
    return baseDist;
  }

  const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];
  const myMasks = new Int32Array(4);
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    myMasks[SUIT_RANK[c.suit]] |= 1 << (c.rank - 2);
  }

  // Build unseen 39 cards in canonical numericId order
  const unseenS: number[] = [];
  const unseenR: number[] = [];
  for (let s = 0; s < 4; s++) {
    for (let r = 0; r < 13; r++) {
      if ((myMasks[s] & (1 << r)) === 0) {
        unseenS.push(s);
        unseenR.push(r);
      }
    }
  }

  const n = unseenS.length;
  if (n !== 39) return baseDist;

  // 5 deterministic canonical deal patterns (different stride & opponent concentrations)
  const patterns: readonly { offset: number; stride: number; biasTrumpTo: number }[] = [
    { offset: 0, stride: 1, biasTrumpTo: -1 },  // Balanced round-robin
    { offset: 1, stride: 2, biasTrumpTo: 1 },   // Trump concentrated in seat 1
    { offset: 2, stride: 4, biasTrumpTo: 2 },   // Trump concentrated in seat 2
    { offset: 0, stride: 5, biasTrumpTo: 3 },   // Trump concentrated in seat 3
    { offset: 2, stride: 7, biasTrumpTo: -1 },  // Skewed side-suit distribution
  ];

  let sumTricks = 0;
  let zeroCount = 0;

  for (let d = 0; d < patterns.length; d++) {
    const pat = patterns[d];
    const hands = new Int32Array(16);
    for (let s = 0; s < 4; s++) {
      hands[s] = myMasks[s];
    }

    const oppCount = [0, 0, 0, 0];
    // Assign trumps first if biased
    for (let i = 0; i < n; i++) {
      const s = unseenS[i];
      const r = unseenR[i];
      let target: number;
      if (pat.biasTrumpTo > 0 && s === trumpIdx && oppCount[pat.biasTrumpTo] < 13) {
        target = pat.biasTrumpTo;
      } else {
        target = 1 + ((i * pat.stride + pat.offset) % 3);
        while (oppCount[target] >= 13) {
          target = 1 + (target % 3);
        }
      }
      hands[target * 4 + s] |= 1 << r;
      oppCount[target]++;
    }

    // Play 13 tricks deterministically
    let leadSeat = isDeclarer ? 0 : (1 + (d % 3));
    let myTricks = 0;
    const seekSelf = baseDist.mu >= 1.2 || isDeclarer;

    for (let t = 0; t < 13; t++) {
      let leadSuit = 0;
      let winSeat = leadSeat;
      let winSuit = 0;
      let winRank = -1;

      for (let pos = 0; pos < 4; pos++) {
        const seat = (leadSeat + pos) & 3;
        const seeking = seat === 0 ? seekSelf : true;
        const move = pickSimCard(
          hands,
          seat,
          pos,
          leadSuit,
          winSuit,
          winRank,
          trumpIdx,
          seeking,
        );
        hands[seat * 4 + move.s] ^= 1 << move.r;
        if (pos === 0) {
          leadSuit = move.s;
          winSeat = seat;
          winSuit = move.s;
          winRank = move.r;
        } else if (
          cardBeatsSim(move.s, move.r, winSuit, winRank, leadSuit, trumpIdx)
        ) {
          winSeat = seat;
          winSuit = move.s;
          winRank = move.r;
        }
      }

      if (winSeat === 0) myTricks++;
      leadSeat = winSeat;
    }

    sumTricks += myTricks;
    if (myTricks === 0) zeroCount++;
  }

  const rolloutMu = sumTricks / patterns.length;
  const rolloutPZero = zeroCount / patterns.length;

  const mu = clamp(0.65 * baseDist.mu + 0.35 * rolloutMu, 0, 13);
  const pZero = clamp(0.75 * baseDist.pZero + 0.25 * rolloutPZero, 0.01, 0.95);
  const twoSigmaSq = 2 * baseDist.variance;

  const probs = new Array<number>(14).fill(0);
  let sumW = 0;
  for (let k = 0; k <= 13; k++) {
    const diff = k - mu;
    const w = Math.exp(-(diff * diff) / twoSigmaSq);
    probs[k] = w;
    sumW += w;
  }
  if (sumW > 0) {
    const inv = 1.0 / sumW;
    for (let k = 0; k <= 13; k++) probs[k] *= inv;
  } else {
    probs[Math.round(mu)] = 1.0;
  }

  return {
    mu,
    variance: baseDist.variance,
    zeroDanger: baseDist.zeroDanger,
    pZero,
    probs,
  };
}

function estimateQuickHandBid(hands: Int32Array, seat: number, trumpIdx: number): number {
  const base = seat * 4;
  let est = 0;
  let trumpLen = 0;
  let shortSuits = 0;

  for (let s = 0; s < 4; s++) {
    const m = hands[base + s];
    const len = popcount13(m);
    if (s === trumpIdx) {
      trumpLen = len;
      if (m & (1 << 12)) est += 0.95; // A
      if (m & (1 << 11)) est += 0.72; // K
      if (m & (1 << 10)) est += 0.48; // Q
      if (m & (1 << 9)) est += 0.28;  // J
      if (len >= 4) est += (len - 3) * 0.62;
    } else {
      if (len <= 1) shortSuits += len === 0 ? 1.0 : 0.5;
      if (m & (1 << 12)) est += 0.88; // A
      if (m & (1 << 11)) est += 0.55; // K
      if (m & (1 << 10)) est += 0.26; // Q
      if (m & (1 << 9)) est += 0.10;  // J
      if (trumpIdx < 0 && len >= 5) est += (len - 4) * 0.45;
    }
  }

  if (trumpIdx >= 0 && trumpLen >= 2) {
    est += Math.min(2.0, shortSuits * 0.65);
  }

  if (est < 0.72) return 0;
  return clamp(Math.round(est), 1, 13);
}

/**
 * v11: Table-aware Up/Down pressure adjustment blended with 8 deterministic
 * bid-conditioned smart rollouts from Trick 1 to Trick 13.
 */
export function blendWithBidConditionedRollout(
  hand: readonly Card[],
  trump: Trump,
  mySeat: Seat,
  declarer: Seat | null,
  knownBids: readonly (number | null)[],
  isDeclarer: boolean,
  predictedMode: GameMode | 'unknown',
  baseDist: TrickDistribution,
): TrickDistribution {
  if (hand.length !== 13) {
    return baseDist;
  }

  const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];
  const myMasks = new Int32Array(4);
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    myMasks[SUIT_RANK[c.suit]] |= 1 << (c.rank - 2);
  }

  const unseenS: number[] = [];
  const unseenR: number[] = [];
  for (let s = 0; s < 4; s++) {
    for (let r = 0; r < 13; r++) {
      if ((myMasks[s] & (1 << r)) === 0) {
        unseenS.push(s);
        unseenR.push(r);
      }
    }
  }
  const n = unseenS.length;
  if (n !== 39) return baseDist;

  const opps: [Seat, Seat, Seat] = [0, 1, 2];
  let oi = 0;
  for (let s = 0; s < 4; s++) {
    if (s !== mySeat) opps[oi++] = s as Seat;
  }

  // 8 deterministic deal patterns covering balanced, trump-skew, and honor-skew splits
  const patterns: readonly {
    reverse: boolean;
    stride: number;
    offset: number;
    trumpBiasIdx: number;
    honorBiasIdx: number;
  }[] = [
    { reverse: false, stride: 1, offset: 0, trumpBiasIdx: -1, honorBiasIdx: -1 },
    { reverse: true,  stride: 1, offset: 1, trumpBiasIdx: 0,  honorBiasIdx: 0 },
    { reverse: true,  stride: 2, offset: 2, trumpBiasIdx: 1,  honorBiasIdx: 1 },
    { reverse: true,  stride: 4, offset: 0, trumpBiasIdx: 2,  honorBiasIdx: 2 },
    { reverse: false, stride: 5, offset: 1, trumpBiasIdx: 0,  honorBiasIdx: 2 },
    { reverse: false, stride: 7, offset: 2, trumpBiasIdx: 1,  honorBiasIdx: 0 },
    { reverse: true,  stride: 5, offset: 0, trumpBiasIdx: 2,  honorBiasIdx: 1 },
    { reverse: false, stride: 11, offset: 1, trumpBiasIdx: -1, honorBiasIdx: 1 },
  ];

  // Table Up/Down pressure shift
  let knownCount = 0;
  let knownSum = 0;
  for (let k = 0; k < 3; k++) {
    const b = knownBids[opps[k]];
    if (b !== null) {
      knownCount++;
      knownSum += b;
    }
  }

  let pressureShift = 0;
  if (knownCount > 0) {
    const expectedSum = knownSum + baseDist.mu + (3 - knownCount) * 2.75;
    const pressure = expectedSum - 13.0;
    if (pressure < -1.0) {
      pressureShift = Math.min(0.85, -pressure * 0.16);
    } else if (pressure > 1.0) {
      pressureShift = -Math.min(0.75, pressure * 0.13);
    }
  }

  const myTargetBid = isDeclarer
    ? clamp(Math.max(5, Math.round(baseDist.mu)), 5, 13)
    : clamp(Math.round(baseDist.mu), 0, 13);

  let sumTricks = 0;
  let zeroCount = 0;
  const zeroTricksInit: [number, number, number, number] = [0, 0, 0, 0];

  for (let d = 0; d < patterns.length; d++) {
    const pat = patterns[d];
    const hands = new Int32Array(16);
    for (let s = 0; s < 4; s++) {
      hands[mySeat * 4 + s] = myMasks[s];
    }

    const oppCount = [0, 0, 0];
    // Assign high-value / trump cards first on reverse deals for tighter conditioning
    for (let step = 0; step < n; step++) {
      const i = pat.reverse ? n - 1 - step : step;
      const s = unseenS[i];
      const r = unseenR[i];
      const rank = r + 2;
      const isTrump = s === trumpIdx;
      const isHonor = rank >= 11;

      const rotTarget = (step * pat.stride + pat.offset) % 3;
      let bestK = -1;
      let bestScore = -1e9;

      for (let k = 0; k < 3; k++) {
        if (oppCount[k] >= 13) continue;
        const seat = opps[k];
        const b = knownBids[seat];

        let sc = k === rotTarget ? 0.85 : 0;
        // Encourage balanced card counts while respecting preferences
        sc -= oppCount[k] * 0.12;

        if (b === 0) {
          if (rank === 14) sc -= 5.0;
          else if (rank === 13) sc -= 4.0;
          else if (rank >= 11) sc -= 2.8;
          else if (rank >= 9) sc -= 1.0;
          if (isTrump) sc -= rank >= 10 ? 3.5 : 2.2;
          if (rank <= 6) sc += 2.2;
        } else {
          if (seat === declarer) {
            if (isTrump) sc += 2.6 + (rank >= 10 ? 1.2 : 0);
            else if (trumpIdx < 0 && rank >= 12) sc += 2.2;
            else if (rank >= 12) sc += 0.9;
          }
          if (b !== null && b >= 4) {
            if (isHonor) sc += 1.6 + (b - 4) * 0.2;
            if (isTrump) sc += 1.5;
          } else if (b === 1) {
            if (rank === 14) sc -= 0.7;
            if (isTrump && rank >= 11) sc -= 0.6;
          }
        }

        if (pat.trumpBiasIdx === k && isTrump) sc += 1.25;
        if (pat.honorBiasIdx === k && isHonor) sc += 0.95;

        if (sc > bestScore) {
          bestScore = sc;
          bestK = k;
        }
      }

      if (bestK >= 0) {
        hands[opps[bestK] * 4 + s] |= 1 << r;
        oppCount[bestK]++;
      }
    }

    // Estimate unbid opponents' contracts from their dealt hands
    const simBids: [number, number, number, number] = [0, 0, 0, 0];
    simBids[mySeat] = myTargetBid;
    for (let k = 0; k < 3; k++) {
      const seat = opps[k];
      const kb = knownBids[seat];
      simBids[seat] =
        kb !== null ? kb : estimateQuickHandBid(hands, seat, trumpIdx);
    }

    const leadSeat: Seat =
      declarer !== null ? declarer : (((mySeat + d) & 3) as Seat);

    const won = rolloutTricksWon(
      hands,
      zeroTricksInit,
      13,
      leadSeat,
      0,
      0,
      leadSeat,
      0,
      -1,
      trumpIdx,
      simBids,
      declarer,
    );
    sumTricks += won[mySeat];

    if (baseDist.mu <= 2.3 && !isDeclarer) {
      if (myTargetBid === 0) {
        if (won[mySeat] === 0) zeroCount++;
      } else {
        const zeroBids: [number, number, number, number] = [
          simBids[0],
          simBids[1],
          simBids[2],
          simBids[3],
        ];
        zeroBids[mySeat] = 0;
        const wonZ = rolloutTricksWon(
          hands,
          zeroTricksInit,
          13,
          leadSeat,
          0,
          0,
          leadSeat,
          0,
          -1,
          trumpIdx,
          zeroBids,
          declarer,
        );
        if (wonZ[mySeat] === 0) zeroCount++;
      }
    } else if (won[mySeat] === 0) {
      zeroCount++;
    }
  }

  // Note: predictedMode influences only edge cases in caller's EV calculation; keep signature ready
  void predictedMode;

  const rolloutMu = sumTricks / patterns.length;
  const rolloutPZero = zeroCount / patterns.length;

  const mu = clamp(0.55 * (baseDist.mu + pressureShift) + 0.45 * rolloutMu, 0, 13);
  const pZero = clamp(0.60 * baseDist.pZero + 0.40 * rolloutPZero, 0.01, 0.95);
  const twoSigmaSq = 2 * baseDist.variance;

  const probs = new Array<number>(14).fill(0);
  let sumW = 0;
  for (let k = 0; k <= 13; k++) {
    const diff = k - mu;
    const w = Math.exp(-(diff * diff) / twoSigmaSq);
    probs[k] = w;
    sumW += w;
  }
  if (sumW > 0) {
    const inv = 1.0 / sumW;
    for (let k = 0; k <= 13; k++) probs[k] *= inv;
  } else {
    probs[Math.round(mu)] = 1.0;
  }

  return {
    mu,
    variance: baseDist.variance,
    zeroDanger: baseDist.zeroDanger,
    pZero,
    probs,
  };
}

/**
 * v15: Strictly calibrated bid-conditioned rollout bidding (default 16 deals, up to 24)
 * with empirical trick histogram blending, gentle Up/Down pressure shift, and
 * conservative zero-bid safety against disruption-aware opponents.
 */
export function blendWithCalibratedRollout(
  hand: readonly Card[],
  trump: Trump,
  mySeat: Seat,
  declarer: Seat | null,
  knownBids: readonly (number | null)[],
  isDeclarer: boolean,
  predictedMode: GameMode | 'unknown',
  baseDist: TrickDistribution,
  dealCount: number = 16,
  disruptionAware: boolean = false,
): TrickDistribution {
  if (hand.length !== 13 || dealCount <= 0) {
    return baseDist;
  }

  const effectiveDeals = clamp(Math.floor(dealCount), 1, 24);
  const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];
  const myMasks = new Int32Array(4);
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    myMasks[SUIT_RANK[c.suit]] |= 1 << (c.rank - 2);
  }

  const unseenS: number[] = [];
  const unseenR: number[] = [];
  for (let s = 0; s < 4; s++) {
    for (let r = 0; r < 13; r++) {
      if ((myMasks[s] & (1 << r)) === 0) {
        unseenS.push(s);
        unseenR.push(r);
      }
    }
  }
  const n = unseenS.length;
  if (n !== 39) return baseDist;

  const opps: [Seat, Seat, Seat] = [0, 1, 2];
  let oi = 0;
  for (let s = 0; s < 4; s++) {
    if (s !== mySeat) opps[oi++] = s as Seat;
  }

  // 24 deterministic canonical deal patterns
  const patterns: readonly {
    reverse: boolean;
    stride: number;
    offset: number;
    trumpBiasIdx: number;
    honorBiasIdx: number;
  }[] = [
    { reverse: false, stride: 1,  offset: 0, trumpBiasIdx: -1, honorBiasIdx: -1 },
    { reverse: true,  stride: 1,  offset: 1, trumpBiasIdx: 0,  honorBiasIdx: 0 },
    { reverse: true,  stride: 2,  offset: 2, trumpBiasIdx: 1,  honorBiasIdx: 1 },
    { reverse: true,  stride: 4,  offset: 0, trumpBiasIdx: 2,  honorBiasIdx: 2 },
    { reverse: false, stride: 5,  offset: 1, trumpBiasIdx: 0,  honorBiasIdx: 2 },
    { reverse: false, stride: 7,  offset: 2, trumpBiasIdx: 1,  honorBiasIdx: 0 },
    { reverse: true,  stride: 5,  offset: 0, trumpBiasIdx: 2,  honorBiasIdx: 1 },
    { reverse: false, stride: 11, offset: 1, trumpBiasIdx: -1, honorBiasIdx: 1 },
    { reverse: true,  stride: 7,  offset: 2, trumpBiasIdx: 0,  honorBiasIdx: 1 },
    { reverse: false, stride: 2,  offset: 0, trumpBiasIdx: 1,  honorBiasIdx: 2 },
    { reverse: true,  stride: 8,  offset: 1, trumpBiasIdx: 2,  honorBiasIdx: 0 },
    { reverse: false, stride: 4,  offset: 2, trumpBiasIdx: -1, honorBiasIdx: 2 },
    { reverse: true,  stride: 11, offset: 0, trumpBiasIdx: 0,  honorBiasIdx: -1 },
    { reverse: false, stride: 8,  offset: 1, trumpBiasIdx: 1,  honorBiasIdx: -1 },
    { reverse: true,  stride: 13, offset: 2, trumpBiasIdx: 2,  honorBiasIdx: -1 },
    { reverse: false, stride: 13, offset: 0, trumpBiasIdx: -1, honorBiasIdx: 0 },
    { reverse: true,  stride: 1,  offset: 2, trumpBiasIdx: 1,  honorBiasIdx: 0 },
    { reverse: false, stride: 5,  offset: 0, trumpBiasIdx: 2,  honorBiasIdx: 1 },
    { reverse: true,  stride: 4,  offset: 1, trumpBiasIdx: 0,  honorBiasIdx: 2 },
    { reverse: false, stride: 7,  offset: 0, trumpBiasIdx: 2,  honorBiasIdx: 2 },
    { reverse: true,  stride: 10, offset: 2, trumpBiasIdx: 1,  honorBiasIdx: 1 },
    { reverse: false, stride: 10, offset: 1, trumpBiasIdx: 0,  honorBiasIdx: 0 },
    { reverse: true,  stride: 2,  offset: 0, trumpBiasIdx: -1, honorBiasIdx: 1 },
    { reverse: false, stride: 1,  offset: 2, trumpBiasIdx: -1, honorBiasIdx: 2 },
  ];

  // Gentle Up/Down table pressure shift (half of v11, capped at ±0.40)
  let knownCount = 0;
  let knownSum = 0;
  for (let k = 0; k < 3; k++) {
    const b = knownBids[opps[k]];
    if (b !== null) {
      knownCount++;
      knownSum += b;
    }
  }
  let pressureShift = 0;
  if (knownCount > 0) {
    const expectedSum = knownSum + baseDist.mu + (3 - knownCount) * 2.75;
    const pressure = expectedSum - 13.0;
    if (pressure < -0.5) {
      pressureShift = Math.min(0.4, -pressure * 0.08);
    } else if (pressure > 0.5) {
      pressureShift = -Math.min(0.4, pressure * 0.08);
    }
  }

  const myTargetBid = isDeclarer
    ? clamp(Math.max(5, Math.round(baseDist.mu)), 5, 13)
    : clamp(Math.round(baseDist.mu), 0, 13);

  const hist = new Float64Array(14);
  let sumTricks = 0;
  let zeroCount = 0;
  const zeroTricksInit: [number, number, number, number] = [0, 0, 0, 0];

  for (let d = 0; d < effectiveDeals; d++) {
    const pat = patterns[d];
    const hands = new Int32Array(16);
    for (let s = 0; s < 4; s++) {
      hands[mySeat * 4 + s] = myMasks[s];
    }

    const oppCount = [0, 0, 0];
    for (let step = 0; step < n; step++) {
      const i = pat.reverse ? n - 1 - step : step;
      const s = unseenS[i];
      const r = unseenR[i];
      const rank = r + 2;
      const isTrump = s === trumpIdx;
      const isHonor = rank >= 11;

      const rotTarget = (step * pat.stride + pat.offset) % 3;
      let bestK = -1;
      let bestScore = -1e9;

      for (let k = 0; k < 3; k++) {
        if (oppCount[k] >= 13) continue;
        const seat = opps[k];
        const b = knownBids[seat];

        let sc = k === rotTarget ? 0.9 : 0;
        sc -= oppCount[k] * 0.12;

        if (b === 0) {
          if (rank === 14) sc -= 4.8;
          else if (rank === 13) sc -= 3.8;
          else if (rank >= 11) sc -= 2.6;
          else if (rank >= 9) sc -= 0.9;
          if (isTrump) sc -= rank >= 10 ? 3.2 : 2.0;
          if (rank <= 6) sc += 2.0;
        } else {
          if (seat === declarer) {
            if (isTrump) sc += 2.4 + (rank >= 10 ? 1.1 : 0);
            else if (trumpIdx < 0 && rank >= 12) sc += 2.1;
            else if (rank >= 12) sc += 0.85;
          }
          if (b !== null && b >= 4) {
            if (isHonor) sc += 1.5 + (b - 4) * 0.18;
            if (isTrump) sc += 1.35;
          } else if (b === 1) {
            if (rank === 14) sc -= 0.65;
            if (isTrump && rank >= 11) sc -= 0.55;
          }
        }

        if (pat.trumpBiasIdx === k && isTrump) sc += 1.15;
        if (pat.honorBiasIdx === k && isHonor) sc += 0.9;

        if (sc > bestScore) {
          bestScore = sc;
          bestK = k;
        }
      }

      if (bestK >= 0) {
        hands[opps[bestK] * 4 + s] |= 1 << r;
        oppCount[bestK]++;
      }
    }

    const simBids: [number, number, number, number] = [0, 0, 0, 0];
    simBids[mySeat] = myTargetBid;
    for (let k = 0; k < 3; k++) {
      const seat = opps[k];
      const kb = knownBids[seat];
      simBids[seat] =
        kb !== null ? kb : estimateQuickHandBid(hands, seat, trumpIdx);
    }

    const leadSeat: Seat =
      declarer !== null ? declarer : (((mySeat + d) & 3) as Seat);

    const won = rolloutTricksWon(
      hands,
      zeroTricksInit,
      13,
      leadSeat,
      0,
      0,
      leadSeat,
      0,
      -1,
      trumpIdx,
      simBids,
      declarer,
      disruptionAware,
    );
    const myTricks = won[mySeat];
    sumTricks += myTricks;
    hist[myTricks] += 1;

    // Conservative zero-bid safety: always test 0-bid against disruption-aware opponents!
    if (baseDist.mu <= 2.3 && !isDeclarer) {
      const zeroBids: [number, number, number, number] = [
        simBids[0],
        simBids[1],
        simBids[2],
        simBids[3],
      ];
      zeroBids[mySeat] = 0;
      const wonZ = rolloutTricksWon(
        hands,
        zeroTricksInit,
        13,
        leadSeat,
        0,
        0,
        leadSeat,
        0,
        -1,
        trumpIdx,
        zeroBids,
        declarer,
        true,
      );
      if (wonZ[mySeat] === 0) zeroCount++;
    } else if (myTricks === 0) {
      zeroCount++;
    }
  }

  void predictedMode;

  const rolloutMu = sumTricks / effectiveDeals;
  const rolloutPZero = zeroCount / effectiveDeals;

  const mu = clamp(0.7 * (baseDist.mu + pressureShift) + 0.3 * rolloutMu, 0, 13);
  const pZero =
    rolloutPZero < baseDist.pZero
      ? clamp(0.65 * baseDist.pZero + 0.35 * rolloutPZero, 0.01, 0.95)
      : clamp(
          Math.min(baseDist.pZero + 0.03, 0.8 * baseDist.pZero + 0.2 * rolloutPZero),
          0.01,
          0.95,
        );

  const twoSigmaSq = 2 * baseDist.variance;
  const gaussProbs = new Float64Array(14);
  let gaussSum = 0;
  for (let k = 0; k <= 13; k++) {
    const diff = k - mu;
    const w = Math.exp(-(diff * diff) / twoSigmaSq);
    gaussProbs[k] = w;
    gaussSum += w;
  }

  const probs = new Array<number>(14).fill(0);
  let totalSum = 0;
  const invGauss = gaussSum > 0 ? 1.0 / gaussSum : 0;
  const invDeals = 1.0 / effectiveDeals;
  for (let k = 0; k <= 13; k++) {
    const gp = gaussSum > 0 ? gaussProbs[k] * invGauss : k === Math.round(mu) ? 1.0 : 0;
    const ep = hist[k] * invDeals;
    const p = 0.72 * gp + 0.28 * ep;
    probs[k] = p;
    totalSum += p;
  }
  if (totalSum > 0) {
    const inv = 1.0 / totalSum;
    for (let k = 0; k <= 13; k++) probs[k] *= inv;
  } else {
    probs[Math.round(mu)] = 1.0;
  }

  return {
    mu,
    variance: baseDist.variance,
    zeroDanger: baseDist.zeroDanger,
    pZero,
    probs,
  };
}
