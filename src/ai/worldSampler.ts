import { SUIT_RANK, type PlayerView, type Seat } from '../engine';
import { numericIdToRankIdx, numericIdToSuitIdx } from './knowledge';
import type { CanonicalWorld, CardBeliefMatrix, ExactKnowledge } from './types';

/** First 40 prime numbers used for Kronecker low-discrepancy sequences. */
const PRIMES_40 = [
  2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71,
  73, 79, 83, 89, 97, 101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151,
  157, 163, 167, 173,
] as const;

const ALPHA: Float64Array = Float64Array.from(
  PRIMES_40,
  (p) => Math.sqrt(p) % 1,
);

const LOG_FLOOR = 1e-6;
const PROPOSAL_FLOOR = 1e-12;
const IMPORTANCE_CLAMP = 3.5;

/** Exact 3-bin Hall's marriage feasibility check for opponent card assignment. */
export function checkHall3(c: Int32Array, cap: Int32Array): boolean {
  if (c[1] > cap[0]) return false;
  if (c[2] > cap[1]) return false;
  if (c[4] > cap[2]) return false;
  if (c[1] + c[2] + c[3] > cap[0] + cap[1]) return false;
  if (c[1] + c[4] + c[5] > cap[0] + cap[2]) return false;
  if (c[2] + c[4] + c[6] > cap[1] + cap[2]) return false;
  return true;
}

export interface WorldSamplingContext {
  readonly view: PlayerView;
  readonly knowledge: ExactKnowledge;
  readonly beliefs: CardBeliefMatrix;
  readonly baseHands: Int32Array;
  readonly opps: readonly [Seat, Seat, Seat];
  readonly baseCap: Int32Array;
  readonly eligMasks: Int32Array;
  readonly bitCounts: Int32Array;
  readonly initCounts: Int32Array;
  readonly desiredWorlds: number;
  /** Valid MAP assignment; must never be mutated in place. */
  readonly w1Hands: Int32Array;
  /** v29: Enable enhanced Gibbs posterior (original trump-length potential + 8-chain QMC init). */
  readonly enhancedPosterior?: boolean;
}

function fnvMix(hash: number, value: number): number {
  let h = hash ^ (value | 0);
  h = Math.imul(h, 0x01000193);
  return h >>> 0;
}

/**
 * Pure 32-bit FNV-1a / Murmur-avalanche deterministic seed derived strictly
 * from public PlayerView and ExactKnowledge fields.
 */
export function hashViewSeed(
  view: PlayerView,
  knowledge: ExactKnowledge,
  salt: number,
): number {
  let h = 0x811c9dc5;
  h = fnvMix(h, salt);
  h = fnvMix(h, view.roundNumber);
  h = fnvMix(h, view.mySeat);
  h = fnvMix(h, view.dealer);
  h = fnvMix(h, view.frischCount);
  h = fnvMix(h, view.completedTricks.length);

  const trumpIdx =
    view.currentTrump === null
      ? 5
      : view.currentTrump === 'NT'
        ? 4
        : SUIT_RANK[view.currentTrump];
  h = fnvMix(h, trumpIdx);
  h = fnvMix(h, view.declarer ?? 4);

  for (let p = 0; p < 4; p++) {
    const bid = view.bids[p];
    h = fnvMix(h, bid === null ? 255 : bid);
    h = fnvMix(h, view.tricksWon[p]);
    h = fnvMix(h, knowledge.playedMask[p]);
    h = fnvMix(h, knowledge.unknownSlots[p]);
    const held = knowledge.knownCardsHeld[p];
    for (let s = 0; s < 4; s++) {
      h = fnvMix(h, held[s]);
    }
  }

  for (let i = 0; i < view.currentTrick.length; i++) {
    const play = view.currentTrick[i];
    h = fnvMix(h, play.seat);
    h = fnvMix(h, play.card.numericId);
  }

  // Murmur3 32-bit finalizer avalanche
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Pure Mulberry32 deterministic PRNG closure yielding numbers in [0, 1). */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cardHonorValue(rank: number, isTrump: boolean): number {
  if (isTrump) {
    if (rank === 14) return 0.95;
    if (rank === 13) return 0.72;
    if (rank === 12) return 0.45;
    if (rank === 11) return 0.22;
    return 0;
  }
  if (rank === 14) return 0.82;
  if (rank === 13) return 0.48;
  if (rank === 12) return 0.2;
  return 0;
}

interface PrecomputedSamplerData {
  readonly n: number;
  readonly trumpSuitIdx: number;
  readonly cardSuit: Int32Array;
  readonly cardRankBit: Int32Array;
  readonly cardIsTrump: Int32Array;
  readonly cardHonorVal: Float64Array;
  readonly baseHonorVal: Float64Array;
  readonly baseTrumpCnt: Int32Array;
  readonly playedTrumpsByOpp: Int32Array;
  readonly seqOrder: Int32Array;
  readonly cardProb: Float64Array;
  readonly logCardProb: Float64Array;
  readonly suffixColSum: Float64Array;
}

function precomputeSamplerData(ctx: WorldSamplingContext): PrecomputedSamplerData {
  const { view, knowledge, beliefs, opps, baseCap, eligMasks, bitCounts } = ctx;
  const unassigned = beliefs.unassignedIds;
  const n = unassigned.length;
  const trumpSuitIdx =
    view.currentTrump !== null && view.currentTrump !== 'NT'
      ? SUIT_RANK[view.currentTrump]
      : -1;

  const cardSuit = new Int32Array(n);
  const cardRankBit = new Int32Array(n);
  const cardIsTrump = new Int32Array(n);
  const cardHonorVal = new Float64Array(n);
  const priority = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const id = unassigned[i];
    const sIdx = numericIdToSuitIdx(id);
    const rIdx = numericIdToRankIdx(id);
    const rank = rIdx + 2;
    const isTrump = sIdx === trumpSuitIdx;
    cardSuit[i] = sIdx;
    cardRankBit[i] = 1 << rIdx;
    cardIsTrump[i] = isTrump ? 1 : 0;
    cardHonorVal[i] = cardHonorValue(rank, isTrump);

    if (bitCounts[i] > 1) {
      const m = eligMasks[i];
      let pSum = 0;
      for (let k = 0; k < 3; k++) {
        if ((m & (1 << k)) !== 0 && baseCap[k] > 0) {
          pSum += Math.max(LOG_FLOOR, beliefs.probs[id * 4 + opps[k]]);
        }
      }
      let entropy = 0;
      if (pSum > 0) {
        const inv = 1.0 / pSum;
        for (let k = 0; k < 3; k++) {
          if ((m & (1 << k)) !== 0 && baseCap[k] > 0) {
            const pk = Math.max(LOG_FLOOR, beliefs.probs[id * 4 + opps[k]]) * inv;
            entropy -= pk * Math.log(pk);
          }
        }
      }
      priority[i] =
        (isTrump ? 30 : 0) +
        (rank >= 11 ? (rank - 9) * 5 : rank * 0.5) +
        entropy * 4;
    }
  }

  // Known-held baseline honors and trump counts for each opponent
  const baseHonorVal = new Float64Array(3);
  const baseTrumpCnt = new Int32Array(3);
  for (let k = 0; k < 3; k++) {
    const held = knowledge.knownCardsHeld[opps[k]];
    let hSum = 0;
    let tCnt = 0;
    for (let s = 0; s < 4; s++) {
      let m = held[s];
      const isT = s === trumpSuitIdx;
      while (m !== 0) {
        const lsb = m & -m;
        const rIdx = 31 - Math.clz32(lsb);
        hSum += cardHonorValue(rIdx + 2, isT);
        if (isT) tCnt++;
        m ^= lsb;
      }
    }
    baseHonorVal[k] = hSum;
    baseTrumpCnt[k] = tCnt;
  }

  // Count trumps already played by each opponent (for v29 original trump-length potential)
  const playedTrumpsByOpp = new Int32Array(3);
  if (trumpSuitIdx >= 0) {
    const trumpSuitName = view.currentTrump;
    for (let t = 0; t < view.completedTricks.length; t++) {
      const plays = view.completedTricks[t].plays;
      for (let i = 0; i < plays.length; i++) {
        const p = plays[i];
        if (p.card.suit !== trumpSuitName) continue;
        if (p.seat === opps[0]) playedTrumpsByOpp[0]++;
        else if (p.seat === opps[1]) playedTrumpsByOpp[1]++;
        else if (p.seat === opps[2]) playedTrumpsByOpp[2]++;
      }
    }
    for (let i = 0; i < view.currentTrick.length; i++) {
      const p = view.currentTrick[i];
      if (p.card.suit !== trumpSuitName) continue;
      if (p.seat === opps[0]) playedTrumpsByOpp[0]++;
      else if (p.seat === opps[1]) playedTrumpsByOpp[1]++;
      else if (p.seat === opps[2]) playedTrumpsByOpp[2]++;
    }
  }

  // Forced cards (bitCounts === 1) first, then highest strategic priority
  const orderArr: number[] = new Array(n);
  for (let i = 0; i < n; i++) orderArr[i] = i;
  orderArr.sort((a, b) => {
    const fa = bitCounts[a] === 1 ? 0 : 1;
    const fb = bitCounts[b] === 1 ? 0 : 1;
    if (fa !== fb) return fa - fb;
    if (priority[b] !== priority[a]) return priority[b] - priority[a];
    return unassigned[a] - unassigned[b];
  });
  const seqOrder = Int32Array.from(orderArr);

  // Precompute cardProb, logCardProb, and suffix column sums in seqOrder
  const cardProb = new Float64Array(n * 3);
  const logCardProb = new Float64Array(n * 3);
  for (let oi = 0; oi < n; oi++) {
    const idx = seqOrder[oi];
    const id = unassigned[idx];
    const m = eligMasks[idx];
    const off = oi * 3;
    for (let k = 0; k < 3; k++) {
      if ((m & (1 << k)) !== 0 && baseCap[k] > 0) {
        const p = Math.max(LOG_FLOOR, beliefs.probs[id * 4 + opps[k]]);
        cardProb[off + k] = p;
        logCardProb[off + k] = Math.log(p);
      }
    }
  }

  const suffixColSum = new Float64Array(n * 3);
  for (let oi = n - 1; oi >= 0; oi--) {
    const off = oi * 3;
    const nextOff = (oi + 1) * 3;
    for (let k = 0; k < 3; k++) {
      suffixColSum[off + k] =
        cardProb[off + k] + (oi + 1 < n ? suffixColSum[nextOff + k] : 0);
    }
  }

  return {
    n,
    trumpSuitIdx,
    cardSuit,
    cardRankBit,
    cardIsTrump,
    cardHonorVal,
    baseHonorVal,
    baseTrumpCnt,
    playedTrumpsByOpp,
    seqOrder,
    cardProb,
    logCardProb,
    suffixColSum,
  };
}

/** O(1) joint hand-level bid consistency potential (no double-counting of per-card history). */
function oppJointPotential(
  oppSeat: Seat,
  honorSum: number,
  trumpCnt: number,
  view: PlayerView,
  trumpSuitIdx: number,
  playedTrumps: number = 0,
  enhancedPosterior: boolean = false,
): number {
  if (view.phase !== 'trick_play') return 0;
  const bid = view.bids[oppSeat];
  if (bid === null) return 0;
  const won = view.tricksWon[oppSeat];
  const estExtra =
    honorSum + (trumpSuitIdx >= 0 && trumpCnt >= 2 ? (trumpCnt - 1) * 0.38 : 0);
  let pot = 0;
  if (bid === 0 && won === 0) {
    pot = estExtra > 0.55 ? -0.45 * Math.min(3.5, estExtra - 0.55) : 0;
  } else if (bid > 0) {
    const diff = Math.abs(won + estExtra - bid);
    pot = diff > 1.25 ? -0.22 * Math.min(4.5, diff - 1.25) : 0;
  }

  // v29: Soft original trump-length potentials for declarer and live 0-bidders
  if (enhancedPosterior && trumpSuitIdx >= 0) {
    const origTrumps = playedTrumps + trumpCnt;
    if (oppSeat === view.declarer && bid >= 5) {
      const expectedOrig = Math.min(7.0, 2.5 + 0.5 * bid);
      const shortfall = expectedOrig - 1.2 - origTrumps;
      if (shortfall > 0) {
        pot -= 0.35 * Math.min(3.5, shortfall);
      }
    } else if (bid === 0 && won === 0 && origTrumps >= 4) {
      pot -= 0.3 * Math.min(3, origTrumps - 3);
    }
  }

  return pot;
}

function handsEqual(a: Int32Array, b: Int32Array): boolean {
  for (let i = 0; i < 16; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function dedupeNormalizeSort(
  samples: readonly { hands: Int32Array; weight: number }[],
  prefix: string,
): CanonicalWorld[] {
  const deduped: {
    hands: Int32Array;
    weight: number;
    order: number;
  }[] = [];

  for (let i = 0; i < samples.length; i++) {
    const cand = samples[i];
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
        order: deduped.length,
      });
    }
  }

  let totalWeight = 0;
  for (let i = 0; i < deduped.length; i++) totalWeight += deduped[i].weight;
  const invTotal = totalWeight > 0 ? 1.0 / totalWeight : 1.0;

  deduped.sort((a, b) => {
    const diff = b.weight - a.weight;
    if (Math.abs(diff) > 1e-12) return diff;
    return a.order - b.order;
  });

  return deduped.map((w, idx) => ({
    hands: w.hands,
    weight: w.weight * invTotal,
    label: `${prefix}${idx + 1}`,
  }));
}

function activeOpponentCount(baseCap: Int32Array): number {
  let active = 0;
  for (let k = 0; k < 3; k++) {
    if (baseCap[k] > 0) active++;
  }
  return active;
}

function drawSequentialWorld(
  ctx: WorldSamplingContext,
  prep: PrecomputedSamplerData,
  cap: Int32Array,
  counts: Int32Array,
  pickUniform: (qmcDim: number) => number,
  outHands: Int32Array | null,
  outOwner: Int32Array | null,
  outHonorSums: Float64Array | null,
  outTrumpCnts: Int32Array | null,
): { logTarget: number; logProposal: number } {
  const { opps, eligMasks, baseHands, baseCap } = ctx;
  const {
    n,
    seqOrder,
    cardProb,
    logCardProb,
    suffixColSum,
    cardSuit,
    cardRankBit,
    cardIsTrump,
    cardHonorVal,
    baseHonorVal,
    baseTrumpCnt,
  } = prep;

  cap[0] = baseCap[0];
  cap[1] = baseCap[1];
  cap[2] = baseCap[2];
  for (let i = 0; i < 8; i++) counts[i] = ctx.initCounts[i];

  if (outHands !== null) {
    for (let i = 0; i < 16; i++) outHands[i] = baseHands[i];
  }
  if (outHonorSums !== null) {
    outHonorSums[0] = baseHonorVal[0];
    outHonorSums[1] = baseHonorVal[1];
    outHonorSums[2] = baseHonorVal[2];
  }
  if (outTrumpCnts !== null) {
    outTrumpCnts[0] = baseTrumpCnt[0];
    outTrumpCnts[1] = baseTrumpCnt[1];
    outTrumpCnts[2] = baseTrumpCnt[2];
  }

  let logTarget = 0;
  let logProposal = 0;
  let qmcDim = 0;
  const feasible = [false, false, false];
  const qRaw = [0, 0, 0];
  const qProb = [0, 0, 0];

  for (let oi = 0; oi < n; oi++) {
    const idx = seqOrder[oi];
    const m = eligMasks[idx];
    const off = oi * 3;
    counts[m]--;

    let fCount = 0;
    let onlyK = -1;
    let lastK = -1;
    let qSum = 0;

    for (let k = 0; k < 3; k++) {
      if ((m & (1 << k)) !== 0 && cap[k] > 0) {
        cap[k]--;
        const ok = checkHall3(counts, cap);
        cap[k]++;
        if (ok) {
          feasible[k] = true;
          fCount++;
          onlyK = k;
          lastK = k;
          const denom = suffixColSum[off + k];
          const w =
            cardProb[off + k] * (cap[k] / (denom > LOG_FLOOR ? denom : LOG_FLOOR));
          qRaw[k] = w;
          qSum += w;
        } else {
          feasible[k] = false;
          qRaw[k] = 0;
        }
      } else {
        feasible[k] = false;
        qRaw[k] = 0;
      }
    }

    let chosen = onlyK;
    let qChosen = 1.0;

    if (fCount >= 2) {
      if (qSum > 0) {
        const inv = 1.0 / qSum;
        for (let k = 0; k < 3; k++) qProb[k] = feasible[k] ? qRaw[k] * inv : 0;
      } else {
        const uProb = 1.0 / fCount;
        for (let k = 0; k < 3; k++) qProb[k] = feasible[k] ? uProb : 0;
      }

      const u = pickUniform(qmcDim);
      qmcDim++;

      let acc = 0;
      chosen = lastK;
      for (let k = 0; k < 3; k++) {
        if (!feasible[k]) continue;
        acc += qProb[k];
        if (u < acc) {
          chosen = k;
          break;
        }
      }
      qChosen = qProb[chosen];
    } else if (fCount === 0) {
      // Defensive fallback (should not trigger when hallPossible is true)
      for (let k = 0; k < 3; k++) {
        if (cap[k] > 0) {
          chosen = k;
          break;
        }
      }
    }

    if (chosen >= 0) {
      cap[chosen]--;
      if (outHands !== null) {
        outHands[opps[chosen] * 4 + cardSuit[idx]] |= cardRankBit[idx];
      }
      if (outOwner !== null) {
        outOwner[idx] = chosen;
      }
      if (outHonorSums !== null) {
        outHonorSums[chosen] += cardHonorVal[idx];
      }
      if (outTrumpCnts !== null) {
        outTrumpCnts[chosen] += cardIsTrump[idx];
      }
      logTarget += logCardProb[off + chosen];
      logProposal += Math.log(qChosen > PROPOSAL_FLOOR ? qChosen : PROPOSAL_FLOOR);
    }
  }

  return { logTarget, logProposal };
}

/**
 * v25: Deterministic QMC / Stratified Sequential Importance Sampling over
 * exact Hall-feasible opponent splits with joint bid-consistency potential.
 */
export function sampleDeterministicProbabilisticWorlds(
  ctx: WorldSamplingContext,
): CanonicalWorld[] {
  const { view, knowledge, beliefs, opps, baseCap, desiredWorlds, w1Hands } = ctx;
  const n = beliefs.unassignedIds.length;
  if (n === 0 || activeOpponentCount(baseCap) < 2 || desiredWorlds <= 1) {
    return [{ hands: new Int32Array(w1Hands), weight: 1.0, label: 'D1' }];
  }

  const prep = precomputeSamplerData(ctx);
  const rng = makeRng(hashViewSeed(view, knowledge, 0x51a7c3d1));
  const shift = new Float64Array(n);
  for (let d = 0; d < n; d++) shift[d] = rng();

  const samplesHands: Int32Array[] = new Array(desiredWorlds);
  const logW = new Float64Array(desiredWorlds);
  const cap = new Int32Array(3);
  const counts = new Int32Array(8);
  const honorSums = new Float64Array(3);
  const trumpCnts = new Int32Array(3);

  for (let w = 0; w < desiredWorlds; w++) {
    const hands = new Int32Array(16);
    const { logTarget, logProposal } = drawSequentialWorld(
      ctx,
      prep,
      cap,
      counts,
      (dim) =>
        dim === 0
          ? ((w + shift[0]) / desiredWorlds) % 1.0
          : (shift[dim] + (w + 0.5) * ALPHA[dim % ALPHA.length]) % 1.0,
      hands,
      null,
      honorSums,
      trumpCnts,
    );

    const psi =
      oppJointPotential(opps[0], honorSums[0], trumpCnts[0], view, prep.trumpSuitIdx) +
      oppJointPotential(opps[1], honorSums[1], trumpCnts[1], view, prep.trumpSuitIdx) +
      oppJointPotential(opps[2], honorSums[2], trumpCnts[2], view, prep.trumpSuitIdx);

    samplesHands[w] = hands;
    logW[w] = logTarget + psi - logProposal;
  }

  // Median-centered clamped importance weights for ESS protection
  const sortedLogW = Float64Array.from(logW);
  sortedLogW.sort();
  const mid = desiredWorlds >> 1;
  const median =
    desiredWorlds % 2 === 1
      ? sortedLogW[mid]
      : 0.5 * (sortedLogW[mid - 1] + sortedLogW[mid]);

  const rawSamples: { hands: Int32Array; weight: number }[] = new Array(desiredWorlds);
  for (let w = 0; w < desiredWorlds; w++) {
    const diff = logW[w] - median;
    const clamped =
      diff < -IMPORTANCE_CLAMP
        ? -IMPORTANCE_CLAMP
        : diff > IMPORTANCE_CLAMP
          ? IMPORTANCE_CLAMP
          : diff;
    rawSamples[w] = { hands: samplesHands[w], weight: Math.exp(clamped) };
  }

  return dedupeNormalizeSort(rawSamples, 'D');
}

function reconstructOwnerFromHands(
  hands: Int32Array,
  n: number,
  opps: readonly [Seat, Seat, Seat],
  baseCap: Int32Array,
  cardSuit: Int32Array,
  cardRankBit: Int32Array,
): Int32Array | null {
  const owner = new Int32Array(n);
  const seenCap = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const sIdx = cardSuit[i];
    const rBit = cardRankBit[i];
    let found = -1;
    for (let k = 0; k < 3; k++) {
      if ((hands[opps[k] * 4 + sIdx] & rBit) !== 0) {
        found = k;
        break;
      }
    }
    if (found < 0) return null;
    owner[i] = found;
    seenCap[found]++;
  }
  if (
    seenCap[0] !== baseCap[0] ||
    seenCap[1] !== baseCap[1] ||
    seenCap[2] !== baseCap[2]
  ) {
    return null;
  }
  return owner;
}

function snapshotHandsFromOwner(
  baseHands: Int32Array,
  owner: Int32Array,
  n: number,
  opps: readonly [Seat, Seat, Seat],
  cardSuit: Int32Array,
  cardRankBit: Int32Array,
): Int32Array {
  const hands = new Int32Array(baseHands);
  for (let i = 0; i < n; i++) {
    hands[opps[owner[i]] * 4 + cardSuit[i]] |= cardRankBit[i];
  }
  return hands;
}

/**
 * v26: Deterministic-seeded multi-chain Pairwise-Swap + 3-Cycle Gibbs MCMC
 * sampling from the exact Hall-constrained joint posterior.
 */
export function sampleGibbsMcmcWorlds(
  ctx: WorldSamplingContext,
): CanonicalWorld[] {
  const { view, knowledge, beliefs, opps, baseCap, eligMasks, desiredWorlds, w1Hands } =
    ctx;
  const unassigned = beliefs.unassignedIds;
  const n = unassigned.length;
  if (n === 0 || activeOpponentCount(baseCap) < 2 || desiredWorlds <= 1) {
    return [{ hands: new Int32Array(w1Hands), weight: 1.0, label: 'M1' }];
  }

  const prep = precomputeSamplerData(ctx);
  const {
    trumpSuitIdx,
    cardSuit,
    cardRankBit,
    cardIsTrump,
    cardHonorVal,
    baseHonorVal,
    baseTrumpCnt,
    playedTrumpsByOpp,
  } = prep;
  const enhanced = Boolean(ctx.enhancedPosterior);
  const rng = makeRng(hashViewSeed(view, knowledge, 0x9b3e74f5));

  // Unassigned-order logP matrix: logP[i * 3 + k]
  const logP = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const id = unassigned[i];
    const off = i * 3;
    for (let k = 0; k < 3; k++) {
      logP[off + k] = Math.log(
        Math.max(LOG_FLOOR, beliefs.probs[id * 4 + opps[k]]),
      );
    }
  }

  const activePairs: [number, number][] = [];
  for (let a = 0; a < 3; a++) {
    for (let b = a + 1; b < 3; b++) {
      if (baseCap[a] > 0 && baseCap[b] > 0) {
        activePairs.push([a, b]);
      }
    }
  }
  const allThreeActive = baseCap[0] > 0 && baseCap[1] > 0 && baseCap[2] > 0;

  const numChains = enhanced
    ? desiredWorlds >= 16
      ? 8
      : desiredWorlds >= 8
        ? 4
        : desiredWorlds >= 4
          ? 2
          : 1
    : desiredWorlds >= 8
      ? 4
      : desiredWorlds >= 4
        ? 2
        : 1;
  const samplesPerChain = new Int32Array(numChains);
  const basePer = Math.floor(desiredWorlds / numChains);
  const rem = desiredWorlds % numChains;
  let maxSamples = 0;
  for (let c = 0; c < numChains; c++) {
    const sc = basePer + (c < rem ? 1 : 0);
    samplesPerChain[c] = sc;
    if (sc > maxSamples) maxSamples = sc;
  }

  const burnIn = enhanced ? Math.max(20, 3 * n) : Math.max(24, 4 * n);
  const thin = enhanced
    ? Math.max(14, Math.round(1.75 * n))
    : Math.max(16, 2 * n);

  const qmcShift = enhanced ? new Float64Array(Math.max(1, n)) : null;
  if (qmcShift !== null) {
    for (let d = 0; d < qmcShift.length; d++) qmcShift[d] = rng();
  }

  const tmpCap = new Int32Array(3);
  const tmpCounts = new Int32Array(8);
  const chainSnapshots: Int32Array[][] = new Array(numChains);

  for (let c = 0; c < numChains; c++) {
    const targetCount = samplesPerChain[c];
    const snaps: Int32Array[] = new Array(targetCount);
    chainSnapshots[c] = snaps;

    let owner: Int32Array | null = null;
    if (c === 0) {
      owner = reconstructOwnerFromHands(
        w1Hands,
        n,
        opps,
        baseCap,
        cardSuit,
        cardRankBit,
      );
    }
    if (owner === null) {
      owner = new Int32Array(n);
      const qmcCount = Math.max(1, numChains - 1);
      const pickInit =
        enhanced && qmcShift !== null && c >= 1
          ? (dim: number) =>
              dim === 0
                ? ((c - 1 + qmcShift[0]) / qmcCount) % 1.0
                : (qmcShift[dim % qmcShift.length] +
                    (c - 0.5) * ALPHA[dim % ALPHA.length]) %
                  1.0
          : () => rng();
      drawSequentialWorld(
        ctx,
        prep,
        tmpCap,
        tmpCounts,
        pickInit,
        null,
        owner,
        null,
        null,
      );
    }

    const oppCards: [Int32Array, Int32Array, Int32Array] = [
      new Int32Array(baseCap[0]),
      new Int32Array(baseCap[1]),
      new Int32Array(baseCap[2]),
    ];
    const fill = [0, 0, 0];
    const honorSums = new Float64Array(baseHonorVal);
    const trumpCnts = new Int32Array(baseTrumpCnt);

    for (let i = 0; i < n; i++) {
      const k = owner[i];
      oppCards[k][fill[k]++] = i;
      honorSums[k] += cardHonorVal[i];
      trumpCnts[k] += cardIsTrump[i];
    }

    const oppPot = new Float64Array(3);
    for (let k = 0; k < 3; k++) {
      oppPot[k] = oppJointPotential(
        opps[k],
        honorSums[k],
        trumpCnts[k],
        view,
        trumpSuitIdx,
        playedTrumpsByOpp[k],
        enhanced,
      );
    }

    const doSwapStep = () => {
      const pair =
        activePairs.length === 1
          ? activePairs[0]
          : activePairs[Math.floor(rng() * activePairs.length)];
      const a = pair[0];
      const b = pair[1];
      const posA = Math.floor(rng() * baseCap[a]);
      const posB = Math.floor(rng() * baseCap[b]);
      const i = oppCards[a][posA];
      const j = oppCards[b][posB];

      if ((eligMasks[i] & (1 << b)) === 0 || (eligMasks[j] & (1 << a)) === 0) {
        return;
      }

      const deltaLogP =
        logP[i * 3 + b] + logP[j * 3 + a] - (logP[i * 3 + a] + logP[j * 3 + b]);

      const newHonorA = honorSums[a] - cardHonorVal[i] + cardHonorVal[j];
      const newTrumpA = trumpCnts[a] - cardIsTrump[i] + cardIsTrump[j];
      const newHonorB = honorSums[b] - cardHonorVal[j] + cardHonorVal[i];
      const newTrumpB = trumpCnts[b] - cardIsTrump[j] + cardIsTrump[i];

      const newPotA = oppJointPotential(
        opps[a],
        newHonorA,
        newTrumpA,
        view,
        trumpSuitIdx,
        playedTrumpsByOpp[a],
        enhanced,
      );
      const newPotB = oppJointPotential(
        opps[b],
        newHonorB,
        newTrumpB,
        view,
        trumpSuitIdx,
        playedTrumpsByOpp[b],
        enhanced,
      );

      const delta = deltaLogP + (newPotA + newPotB - (oppPot[a] + oppPot[b]));
      let pAccept: number;
      if (delta >= 0) {
        pAccept = 1.0 / (1.0 + Math.exp(-delta));
      } else {
        const e = Math.exp(delta);
        pAccept = e / (1.0 + e);
      }

      if (rng() < pAccept) {
        owner![i] = b;
        owner![j] = a;
        oppCards[a][posA] = j;
        oppCards[b][posB] = i;
        honorSums[a] = newHonorA;
        honorSums[b] = newHonorB;
        trumpCnts[a] = newTrumpA;
        trumpCnts[b] = newTrumpB;
        oppPot[a] = newPotA;
        oppPot[b] = newPotB;
      }
    };

    const doCycleStep = () => {
      const pos0 = Math.floor(rng() * baseCap[0]);
      const pos1 = Math.floor(rng() * baseCap[1]);
      const pos2 = Math.floor(rng() * baseCap[2]);
      const i0 = oppCards[0][pos0];
      const i1 = oppCards[1][pos1];
      const i2 = oppCards[2][pos2];

      // Forward: 0 -> 1 -> 2 -> 0
      const fwdOk =
        (eligMasks[i0] & 2) !== 0 &&
        (eligMasks[i1] & 4) !== 0 &&
        (eligMasks[i2] & 1) !== 0;
      // Reverse: 0 -> 2 -> 1 -> 0
      const revOk =
        (eligMasks[i0] & 4) !== 0 &&
        (eligMasks[i2] & 2) !== 0 &&
        (eligMasks[i1] & 1) !== 0;

      if (!fwdOk && !revOk) return;

      const curLogP = logP[i0 * 3] + logP[i1 * 3 + 1] + logP[i2 * 3 + 2];
      const curPot = oppPot[0] + oppPot[1] + oppPot[2];

      let dFwd = -Infinity;
      let fH0 = 0;
      let fH1 = 0;
      let fH2 = 0;
      let fT0 = 0;
      let fT1 = 0;
      let fT2 = 0;
      let fPot0 = 0;
      let fPot1 = 0;
      let fPot2 = 0;
      if (fwdOk) {
        fH0 = honorSums[0] - cardHonorVal[i0] + cardHonorVal[i2];
        fT0 = trumpCnts[0] - cardIsTrump[i0] + cardIsTrump[i2];
        fH1 = honorSums[1] - cardHonorVal[i1] + cardHonorVal[i0];
        fT1 = trumpCnts[1] - cardIsTrump[i1] + cardIsTrump[i0];
        fH2 = honorSums[2] - cardHonorVal[i2] + cardHonorVal[i1];
        fT2 = trumpCnts[2] - cardIsTrump[i2] + cardIsTrump[i1];
        fPot0 = oppJointPotential(
          opps[0],
          fH0,
          fT0,
          view,
          trumpSuitIdx,
          playedTrumpsByOpp[0],
          enhanced,
        );
        fPot1 = oppJointPotential(
          opps[1],
          fH1,
          fT1,
          view,
          trumpSuitIdx,
          playedTrumpsByOpp[1],
          enhanced,
        );
        fPot2 = oppJointPotential(
          opps[2],
          fH2,
          fT2,
          view,
          trumpSuitIdx,
          playedTrumpsByOpp[2],
          enhanced,
        );
        dFwd =
          logP[i0 * 3 + 1] +
          logP[i1 * 3 + 2] +
          logP[i2 * 3] -
          curLogP +
          (fPot0 + fPot1 + fPot2 - curPot);
      }

      let dRev = -Infinity;
      let rH0 = 0;
      let rH1 = 0;
      let rH2 = 0;
      let rT0 = 0;
      let rT1 = 0;
      let rT2 = 0;
      let rPot0 = 0;
      let rPot1 = 0;
      let rPot2 = 0;
      if (revOk) {
        rH0 = honorSums[0] - cardHonorVal[i0] + cardHonorVal[i1];
        rT0 = trumpCnts[0] - cardIsTrump[i0] + cardIsTrump[i1];
        rH1 = honorSums[1] - cardHonorVal[i1] + cardHonorVal[i2];
        rT1 = trumpCnts[1] - cardIsTrump[i1] + cardIsTrump[i2];
        rH2 = honorSums[2] - cardHonorVal[i2] + cardHonorVal[i0];
        rT2 = trumpCnts[2] - cardIsTrump[i2] + cardIsTrump[i0];
        rPot0 = oppJointPotential(
          opps[0],
          rH0,
          rT0,
          view,
          trumpSuitIdx,
          playedTrumpsByOpp[0],
          enhanced,
        );
        rPot1 = oppJointPotential(
          opps[1],
          rH1,
          rT1,
          view,
          trumpSuitIdx,
          playedTrumpsByOpp[1],
          enhanced,
        );
        rPot2 = oppJointPotential(
          opps[2],
          rH2,
          rT2,
          view,
          trumpSuitIdx,
          playedTrumpsByOpp[2],
          enhanced,
        );
        dRev =
          logP[i0 * 3 + 2] +
          logP[i1 * 3] +
          logP[i2 * 3 + 1] -
          curLogP +
          (rPot0 + rPot1 + rPot2 - curPot);
      }

      let maxD = 0;
      if (fwdOk && dFwd > maxD) maxD = dFwd;
      if (revOk && dRev > maxD) maxD = dRev;

      const wStay = Math.exp(-maxD);
      const wFwd = fwdOk ? Math.exp(dFwd - maxD) : 0;
      const wRev = revOk ? Math.exp(dRev - maxD) : 0;
      const draw = rng() * (wStay + wFwd + wRev);

      if (draw < wStay) {
        return;
      } else if (draw < wStay + wFwd) {
        owner![i0] = 1;
        owner![i1] = 2;
        owner![i2] = 0;
        oppCards[0][pos0] = i2;
        oppCards[1][pos1] = i0;
        oppCards[2][pos2] = i1;
        honorSums[0] = fH0;
        honorSums[1] = fH1;
        honorSums[2] = fH2;
        trumpCnts[0] = fT0;
        trumpCnts[1] = fT1;
        trumpCnts[2] = fT2;
        oppPot[0] = fPot0;
        oppPot[1] = fPot1;
        oppPot[2] = fPot2;
      } else {
        owner![i0] = 2;
        owner![i1] = 0;
        owner![i2] = 1;
        oppCards[0][pos0] = i1;
        oppCards[1][pos1] = i2;
        oppCards[2][pos2] = i0;
        honorSums[0] = rH0;
        honorSums[1] = rH1;
        honorSums[2] = rH2;
        trumpCnts[0] = rT0;
        trumpCnts[1] = rT1;
        trumpCnts[2] = rT2;
        oppPot[0] = rPot0;
        oppPot[1] = rPot1;
        oppPot[2] = rPot2;
      }
    };

    let stepCounter = 0;
    for (let b = 0; b < burnIn; b++) {
      doSwapStep();
      stepCounter++;
      if (allThreeActive && stepCounter % 6 === 0) {
        doCycleStep();
      }
    }

    for (let s = 0; s < targetCount; s++) {
      if (s > 0) {
        for (let t = 0; t < thin; t++) {
          doSwapStep();
          stepCounter++;
          if (allThreeActive && stepCounter % 6 === 0) {
            doCycleStep();
          }
        }
      }
      snaps[s] = snapshotHandsFromOwner(
        ctx.baseHands,
        owner,
        n,
        opps,
        cardSuit,
        cardRankBit,
      );
    }
  }

  // Chain-interleaved flattening so any prefix slice balances all chains
  const interleaved: { hands: Int32Array; weight: number }[] = [];
  for (let s = 0; s < maxSamples; s++) {
    for (let c = 0; c < numChains; c++) {
      if (s < samplesPerChain[c]) {
        interleaved.push({ hands: chainSnapshots[c][s], weight: 1.0 });
      }
    }
  }

  return dedupeNormalizeSort(interleaved, 'M');
}
