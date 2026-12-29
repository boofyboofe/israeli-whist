import type { PlayerMode } from './types';

/**
 * Risk-aversion blend weight for CVaR_alpha tail aggregation in v30.
 * Higher weight on AVOIDING_EXACT (especially 0-bid) sharply penalizes catastrophic busts.
 */
export function getCvarWeightForMode(mode: PlayerMode, bid: number): number {
  if (mode === 'AVOIDING_EXACT') {
    return bid === 0 ? 0.25 : 0.20;
  }
  if (mode === 'SEEKING') {
    return 0.12;
  }
  return 0.0;
}

/**
 * Exact deterministic weighted (1 - cvarWeight) * Mean + cvarWeight * CVaR_alpha
 * across sampled worlds, guarding against Strategy Fusion and costly contract busts.
 */
export function aggregateWorldUtilities(
  utils: Float64Array,
  weights: Float64Array,
  count: number,
  cvarWeight: number,
  alpha: number = 0.20,
): number {
  if (count <= 0) return 0;
  if (count === 1) return utils[0];

  let wSum = 0;
  let uSum = 0;
  for (let i = 0; i < count; i++) {
    const w = weights[i];
    if (w <= 0) continue;
    wSum += w;
    uSum += w * utils[i];
  }

  if (wSum <= 0) {
    let s = 0;
    for (let i = 0; i < count; i++) s += utils[i];
    return s / count;
  }

  const mean = uSum / wSum;
  if (cvarWeight <= 0 || alpha <= 0) {
    return mean;
  }

  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  // Insertion sort (count <= 64) for deterministic ascending utility order
  for (let i = 1; i < count; i++) {
    const idx = order[i];
    const u = utils[idx];
    let j = i - 1;
    while (
      j >= 0 &&
      (utils[order[j]] > u || (utils[order[j]] === u && order[j] > idx))
    ) {
      order[j + 1] = order[j];
      j--;
    }
    order[j + 1] = idx;
  }

  const targetMass = Math.min(1.0, alpha) * wSum;
  let taken = 0;
  let tailSum = 0;
  for (let k = 0; k < count && taken < targetMass - 1e-15; k++) {
    const idx = order[k];
    const w = weights[idx];
    if (w <= 0) continue;
    const take = w < targetMass - taken ? w : targetMass - taken;
    tailSum += take * utils[idx];
    taken += take;
  }

  const cvar = taken > 0 ? tailSum / taken : mean;
  return (1 - cvarWeight) * mean + cvarWeight * cvar;
}
