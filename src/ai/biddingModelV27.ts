import { SUIT_RANK, type Trump } from '../engine';
import { popcount13 } from './knowledge';
import type { TrickEstimatorContext } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sigmoid(z: number): number {
  const c = clamp(z, -20, 20);
  return 1.0 / (1.0 + Math.exp(-c));
}

function dot(w: readonly number[], x: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * x[i];
  return s;
}

/**
 * Exact Ridge/Logistic weights fitted via 5-fold CV on 600 v26-gibbs-mcmc-64w rounds
 * (2,400 hands, disjoint training seeds 700000..760000).
 * See benchmarks/bidding-v27-fit.json.
 */
const SUIT_DECL_WEIGHTS: readonly number[] = [
  1.8429639753476812,
  0.7362187548053967,
  -0.05506441020006985,
  0.14540470953870716,
  0.12146654170455833,
  -0.09440496242041045,
  0.037157283886898936,
];
const SUIT_DECL_VAR_V0 = 0.5800764557130287;

const SUIT_DEF_WEIGHTS: readonly number[] = [
  0.7426112438025009,
  0.6408240821206534,
  -0.055898016837008374,
  0.15299130414161344,
  0.07567130434070071,
  0.17681921662020417,
  0.04971856086920978,
  -0.023670287070278406,
  0.008426327207351992,
  0.26192013681724,
  -0.03209661427810606,
];
const SUIT_DEF_VAR_V0 = 0.55;

// NT fallback: 0 NT rounds observed in 600 v26-64w games; keep unshrunk analytical mu
// and a variance scale (0.70) comparable to fitted suit declarer variance (0.58)
// so NT is not artificially penalized by an uncalibrated sharpness gap.
const NT_WEIGHTS: readonly number[] = [0, 1, 0, 0, 0];
const NT_VAR_V0 = 0.70;

const LOGIT_ZERO_WEIGHTS: readonly number[] = [
  1.488793627820799,
  -1.3817059984727187,
  -0.15748824063725494,
  0.17259093738327186,
  -0.5022871183697303,
  -0.4744161779439447,
  0.5761541110918751,
];

/**
 * v27: Pure deterministic O(1) table-conditioned multivariate bidding calibration.
 * Evaluates pZero assuming didBidZero = 1 (accurate under rational AVOIDING_EXACT play).
 */
export function applyBiddingModelV27(
  masks: readonly [number, number, number, number],
  trump: Trump,
  rawMu: number,
  zeroDanger: number,
  ctx: TrickEstimatorContext,
): { mu: number; variance: number; pZero: number } {
  const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];

  let trumpLen = 0;
  let trumpTopHonors = 0;
  let sideAces = 0;
  let sideVoids = 0;
  let sideSingletons = 0;
  let totalAces = 0;
  let highCardCount = 0;

  for (let s = 0; s < 4; s++) {
    const m = masks[s];
    const len = popcount13(m);
    const hasA = (m & (1 << 12)) !== 0;
    const hasK = (m & (1 << 11)) !== 0;
    const hasQ = (m & (1 << 10)) !== 0;
    const hasJ = (m & (1 << 9)) !== 0;

    if (hasA) totalAces++;
    if (hasA) highCardCount++;
    if (hasK) highCardCount++;
    if (hasQ) highCardCount++;

    if (s === trumpIdx) {
      trumpLen = len;
      trumpTopHonors =
        (hasA ? 1 : 0) + (hasK ? 1 : 0) + (hasQ ? 1 : 0) + (hasJ ? 1 : 0);
    } else {
      if (hasA) sideAces++;
      if (len === 0) sideVoids++;
      else if (len === 1) sideSingletons++;
    }
  }

  const declarerBid = ctx.declarerBid ?? 5;
  const otherBidSum = ctx.otherBidSum ?? 0;
  const unbidOthers = ctx.unbidOthers ?? 3;
  const impliedRemainingPool = 13 - otherBidSum - unbidOthers * 2.4;
  const isUpPredicted =
    ctx.predictedMode === 'up' ? 1 : ctx.predictedMode === 'unknown' ? 0.5 : 0;
  const posAfterDeclarer = ctx.relativeToDeclarer === 1 ? 1 : 0;
  const posBeforeDeclarer = ctx.relativeToDeclarer === 3 ? 1 : 0;
  const isOpeningLeader = ctx.isOpeningLeader ? 1 : 0;
  const frischCount = ctx.frischCount ?? 0;

  let mu: number;
  let variance: number;

  if (trump === 'NT') {
    mu = dot(NT_WEIGHTS, [
      1,
      rawMu,
      ctx.isDeclarer ? 1 : 0,
      impliedRemainingPool,
      totalAces,
    ]);
    variance = NT_VAR_V0;
  } else if (ctx.isDeclarer) {
    mu = dot(SUIT_DECL_WEIGHTS, [
      1,
      rawMu,
      trumpLen,
      trumpTopHonors,
      sideAces,
      sideVoids + 0.5 * sideSingletons,
      frischCount,
    ]);
    variance = SUIT_DECL_VAR_V0;
  } else {
    mu = dot(SUIT_DEF_WEIGHTS, [
      1,
      rawMu,
      declarerBid,
      impliedRemainingPool,
      trumpLen,
      sideAces,
      sideVoids,
      posAfterDeclarer,
      posBeforeDeclarer,
      isUpPredicted,
      unbidOthers,
    ]);
    variance = SUIT_DEF_VAR_V0;
  }

  // Evaluate P(tricks === 0 | we bid 0 and play AVOIDING_EXACT)
  const zeroZ = dot(LOGIT_ZERO_WEIGHTS, [
    1,
    zeroDanger,
    isUpPredicted,
    isOpeningLeader,
    highCardCount,
    trumpLen,
    1,
  ]);
  const pZero = clamp(sigmoid(zeroZ), 0.01, 0.95);

  return {
    mu: clamp(mu, 0, 13),
    variance: clamp(variance, 0.55, 5.5),
    pZero,
  };
}
