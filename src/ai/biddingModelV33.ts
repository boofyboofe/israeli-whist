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
 * Exact Ridge/Logistic weights fitted via 5-fold CV on 600 v31-ev-frisch rounds
 * (2,400 hands, disjoint training seeds 920000..980000).
 * See benchmarks/bidding-v33-fit.json.
 *
 * Compared to v27 (trained on v26-64w):
 * - suitDecl CV_MSE: 0.6018 -> 0.4973 (-17.4%)
 * - suitDef  CV_MSE: 0.5844 -> 0.5183 (-11.3%)
 * - logitZero CV_Brier(all): 0.0335 -> 0.0278 (-17.0%), CV_Brier(bid=0): 0.2537 -> 0.2300 (-9.3%)
 */
const SUIT_DECL_WEIGHTS: readonly number[] = [
  2.3462582401825554,
  0.7467516688818505,
  -0.14296265149092785,
  0.0840309781358671,
  0.16652637119272162,
  0.059368294570249266,
  0.14404346841904275,
];
const SUIT_DECL_VAR_V0 = 0.55;

const SUIT_DEF_WEIGHTS: readonly number[] = [
  0.33503965559558196,
  0.6759223592979678,
  -0.023144708747866245,
  0.3130071372930919,
  -0.005887073441543274,
  0.05063708843619046,
  0.06666635062221613,
  -0.04765045119097323,
  -0.033307077780551954,
  0.5405709260166708,
  -0.014343373412270134,
];
const SUIT_DEF_VAR_V0 = 0.55;

// NT fallback: 0 NT rounds observed in 600 v31-ev-frisch games; keep unshrunk analytical mu
// and a variance scale (0.70) comparable to fitted suit declarer variance (0.55).
const NT_WEIGHTS: readonly number[] = [0, 1, 0, 0, 0];
const NT_VAR_V0 = 0.70;

const LOGIT_ZERO_WEIGHTS: readonly number[] = [
  1.1279039719551898,
  -1.3320984241610048,
  -0.5860577764142796,
  0.22345710332954677,
  -0.6488633447208457,
  -0.3408219724711951,
  0.879287214290069,
];

/**
 * v33: Pure deterministic O(1) table-conditioned multivariate bidding calibration
 * retrained directly on v31-ev-frisch (v29+v30+v31) play.
 */
export function applyBiddingModelV33(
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

  // Evaluate P(tricks === 0 | we bid 0 and play AVOIDING_EXACT under v30 CVaR)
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
