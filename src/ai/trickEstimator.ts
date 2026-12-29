import { SUIT_RANK, type Card, type Trump } from '../engine';
import { applyBiddingModelV27 } from './biddingModelV27';
import { applyBiddingModelV33 } from './biddingModelV33';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import { popcount13 } from './knowledge';
import type { TrickDistribution, TrickEstimatorContext } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Build 4x13-bit suit masks from a hand array. */
function handToSuitMasks(hand: readonly Card[]): [number, number, number, number] {
  const masks: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    masks[SUIT_RANK[c.suit]] |= 1 << (c.rank - 2);
  }
  return masks;
}

function hasRank(mask: number, rank: number): boolean {
  return (mask & (1 << (rank - 2))) !== 0;
}

/**
 * Compute dedicated Zero-Bid Danger score D_0 for a hand under a given trump.
 * Lower D_0 => safer to take 0 tricks.
 */
export function computeZeroDanger(
  suitMasks: readonly [number, number, number, number],
  trump: Trump,
  ctx: TrickEstimatorContext,
  positionalAware: boolean = false,
): number {
  const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];
  let danger = 0;

  for (let s = 0; s < 4; s++) {
    const m = suitMasks[s];
    const len = popcount13(m);
    if (len === 0) {
      // Non-trump void is great for ducking/sloughing
      if (s !== trumpIdx) {
        danger -= 0.12;
      }
      continue;
    }

    const isTrump = s === trumpIdx;
    const hasA = hasRank(m, 14);
    const hasK = hasRank(m, 13);
    const hasQ = hasRank(m, 12);
    const hasJ = hasRank(m, 11);
    const has10 = hasRank(m, 10);

    // Count low ducking cards (2..6)
    const lowMask = m & 0x1f; // ranks 2,3,4,5,6 -> bits 0..4
    const lowCount = popcount13(lowMask);
    const veryLowCount = popcount13(m & 0x0f); // ranks 2,3,4,5

    if (isTrump) {
      // Trumps are extra dangerous because you can be forced to over-ruff or win late
      if (hasA) danger += len <= 2 ? 1.85 : 1.4;
      if (hasK) danger += len <= 2 ? 1.35 : 1.0;
      if (hasQ) danger += len <= 2 ? 0.9 : 0.65;
      if (hasJ) danger += 0.45;
      if (has10 && lowCount === 0) danger += 0.3;
      if (len >= 4) {
        danger += (len - 3) * 0.7;
      } else if (len === 3 && (m & ~0x1f) !== 0) {
        // 3 trumps with at least one card >= 7 carries real winning risk
        danger += 0.3;
      }
      if (len >= 2 && lowCount === 0) {
        danger += 0.55;
      }
    } else {
      // Side suit (or NT suit)
      if (hasA) {
        if (len === 1) danger += 1.75;
        else if (len === 2) danger += 1.3;
        else if (len === 3) danger += 0.9;
        else danger += 0.6;
      }
      if (hasK) {
        if (len === 1) danger += 0.85;
        else if (len === 2) danger += 0.72;
        else if (len === 3) danger += 0.5;
        else danger += 0.32;
      }
      if (hasQ) {
        if (len <= 2) danger += 0.45;
        else if (lowCount === 0) danger += 0.42;
        else danger += 0.22;
      }
      if (hasJ) {
        if (lowCount === 0) danger += 0.32;
        else if (len <= 2) danger += 0.16;
      }
      if (has10 && lowCount === 0 && len >= 2) {
        danger += 0.22;
      }
      // Long suit with no low cards can trap you into winning late
      if (len >= 5 && lowCount <= 1) {
        danger += 0.5;
      }
      // Only a completely honor-free low suit slightly reduces overall danger
      if (!hasA && !hasK && !hasQ && !hasJ && !has10 && veryLowCount >= 2) {
        danger -= 0.04;
      }
    }

    // Mid-game adjustment if knowledge is present
    if (ctx.knowledge) {
      const oppMax = ctx.knowledge.highestUnseenRank[s];
      const oppCount = ctx.knowledge.unseenCount[s];
      if (oppCount === 0 && len > 0) {
        // Only we hold this suit
        danger += isTrump ? len * 0.8 : len * 0.35;
      } else if (oppMax > 0) {
        // Count cards in our hand strictly above highest unseen opponent card
        let bosses = 0;
        for (let r = oppMax + 1; r <= 14; r++) {
          if (hasRank(m, r)) bosses++;
        }
        if (bosses > 0) {
          danger += bosses * (isTrump ? 0.75 : 0.45);
        }
      }
    }
  }

  if (ctx.leadingNow || (positionalAware && ctx.isOpeningLeader)) {
    danger += 0.35;
  }

  // Clamp base danger non-negative before mode scaling
  danger = Math.max(0.02, danger);

  // v19: Seating relative to declarer shifts 0-bid safety (behind declarer sees their play first)
  if (positionalAware && ctx.relativeToDeclarer !== undefined) {
    if (ctx.relativeToDeclarer === 1) {
      danger *= 0.94;
    } else if (ctx.relativeToDeclarer === 3) {
      danger *= 1.06;
    }
  }

  // Up vs Down asymmetry: in Down games opponents try to dump tricks onto us!
  if (ctx.predictedMode === 'up') {
    danger *= 0.85;
  } else if (ctx.predictedMode === 'down') {
    danger *= 1.25;
  }

  return danger;
}

/**
 * Deterministic Suit & NT trick distribution estimator P(K=k) for k = 0..13.
 * Works both for full 13-card hands (bidding) and reduced hands (mid-game lookahead).
 */
export function estimateTrickDistribution(
  hand: readonly Card[],
  trump: Trump,
  ctx: TrickEstimatorContext,
  config: AiConfig = BASELINE_AI_CONFIG,
): TrickDistribution {
  const masks = handToSuitMasks(hand);
  return estimateTrickDistributionFromMasks(masks, hand.length, trump, ctx, config);
}

/**
 * Fast bitmask-native trick distribution estimator.
 */
export function estimateTrickDistributionFromMasks(
  masks: readonly [number, number, number, number],
  handSize: number,
  trump: Trump,
  ctx: TrickEstimatorContext,
  config: AiConfig = BASELINE_AI_CONFIG,
): TrickDistribution {
  const maxTricks = Math.min(13, ctx.remainingTricks ?? handSize);
  const probs = new Array<number>(14).fill(0);
  const calibrated = config.calibratedBidding;
  const positionalAware = config.positionalAndLastBidderBidding;

  if (maxTricks <= 0 || handSize === 0) {
    probs[0] = 1.0;
    return { mu: 0, variance: 0.01, zeroDanger: 0, pZero: 1.0, probs };
  }

  const zeroDanger = computeZeroDanger(masks, trump, ctx, positionalAware);
  let pZero = clamp(Math.exp(-1.45 * zeroDanger), 0.01, 0.95);
  // v23: Logistic pZero calibration fitted on 300 v18-ultra-search Self-Play rounds (seed=200000..)
  if (config.dataCalibratedBidding && handSize === 13) {
    const z =
      ctx.predictedMode === 'up'
        ? 0.1852 + -1.4196 * zeroDanger
        : 0.8645 + -2.3596 * zeroDanger;
    pZero = clamp(1.0 / (1.0 + Math.exp(-clamp(z, -20, 20))), 0.01, 0.95);
  }

  let mu = 0;
  let variance = 0.25;

  if (trump !== 'NT') {
    const tIdx = SUIT_RANK[trump];
    const tMask = masks[tIdx];
    const tLen = popcount13(tMask);

    // 1. Trump winners
    let trumpHonors = 0;
    const hasTA = hasRank(tMask, 14);
    const hasTK = hasRank(tMask, 13);
    const hasTQ = hasRank(tMask, 12);
    const hasTJ = hasRank(tMask, 11);
    const hasT10 = hasRank(tMask, 10);

    if (hasTA) trumpHonors += 1.0;
    if (hasTK) {
      if (tLen >= 2) trumpHonors += calibrated ? 0.85 : 0.88;
      else trumpHonors += calibrated ? 0.28 : 0.35;
      if (!hasTA) variance += 0.12;
    }
    if (hasTQ) {
      if (hasTA && hasTK) trumpHonors += calibrated ? 0.82 : 0.85;
      else if (tLen >= 3) trumpHonors += calibrated ? 0.56 : 0.62;
      else if (tLen === 2) trumpHonors += calibrated ? 0.22 : 0.28;
      else trumpHonors += calibrated ? 0.02 : 0.05;
      variance += 0.14;
    }
    if (hasTJ) {
      if (hasTA && hasTK && hasTQ) trumpHonors += calibrated ? 0.68 : 0.72;
      else if (tLen >= 4) trumpHonors += calibrated ? 0.38 : 0.45;
      else if (tLen === 3) trumpHonors += calibrated ? 0.14 : 0.2;
      variance += 0.1;
    }
    if (hasT10) {
      if (tLen >= 5 || (hasTJ && hasTQ)) trumpHonors += calibrated ? 0.32 : 0.4;
      else if (tLen >= 4) trumpHonors += calibrated ? 0.12 : 0.18;
    }

    // Trump length winners (scaled by handSize / 13 for mid-game)
    const scale = handSize / 13;
    const effTLen = tLen / Math.max(0.25, scale);
    let trumpLenWinners = 0;
    if (effTLen >= 4) {
      const hasTopTwo = hasTA || hasTK;
      if (effTLen < 5) {
        trumpLenWinners = (hasTopTwo ? (calibrated ? 0.45 : 0.55) : (calibrated ? 0.26 : 0.35)) * scale;
      } else if (effTLen < 6) {
        trumpLenWinners = (hasTopTwo ? (calibrated ? 1.25 : 1.4) : (calibrated ? 0.98 : 1.15)) * scale;
      } else if (effTLen < 7) {
        trumpLenWinners = (hasTopTwo ? (calibrated ? 2.18 : 2.35) : (calibrated ? 1.82 : 2.0)) * scale;
      } else {
        const base = calibrated ? 2.18 : 2.35;
        trumpLenWinners = (base + (effTLen - 6) * (calibrated ? 0.88 : 0.92)) * scale;
      }
    }

    // Mid-game exact knowledge boost for trumps
    if (ctx.knowledge) {
      const oppTrumps = ctx.knowledge.unseenCount[tIdx];
      if (oppTrumps === 0) {
        trumpHonors = tLen;
        trumpLenWinners = 0;
      }
    }

    const totalTrumpTricks = Math.min(tLen, trumpHonors + trumpLenWinners);
    mu += totalTrumpTricks;

    // 2. Side-suit winners & ruffing value
    let ruffValue = 0;
    for (let s = 0; s < 4; s++) {
      if (s === tIdx) continue;
      const m = masks[s];
      const len = popcount13(m);

      if (len === 0) {
        ruffValue += 0.65;
        continue;
      }
      if (len === 1) {
        ruffValue += 0.42;
      } else if (len === 2) {
        ruffValue += 0.12;
      }

      const hasA = hasRank(m, 14);
      const hasK = hasRank(m, 13);
      const hasQ = hasRank(m, 12);
      const hasJ = hasRank(m, 11);

      let suitTricks = 0;
      if (ctx.knowledge && ctx.knowledge.unseenCount[s] === 0) {
        // Opponents are void in this suit -> might get ruffed unless trumps exhausted
        suitTricks = ctx.knowledge.trumpExhausted ? len : Math.min(len, 0.35);
      } else {
        if (hasA) {
          suitTricks += len <= 4 ? 0.92 : len === 5 ? 0.8 : 0.65;
        }
        if (hasK) {
          if (hasA && len <= 4) suitTricks += calibrated ? 0.76 : 0.8;
          else if (len >= 2 && len <= 4) suitTricks += calibrated ? 0.52 : 0.58;
          else if (len === 1) suitTricks += calibrated ? 0.14 : 0.2;
          else suitTricks += calibrated ? 0.3 : 0.35;
          if (positionalAware && len >= 2 && ctx.relativeToDeclarer !== undefined) {
            if (ctx.relativeToDeclarer === 1) suitTricks += 0.08;
            else if (ctx.relativeToDeclarer === 3) suitTricks -= 0.08;
          }
          variance += 0.14;
        }
        if (hasQ) {
          if (hasA && hasK && len <= 4) suitTricks += calibrated ? 0.46 : 0.52;
          else if ((hasA || hasK) && len >= 3 && len <= 4) suitTricks += calibrated ? 0.24 : 0.3;
          else if (len >= 3 && len <= 4) suitTricks += calibrated ? 0.08 : 0.12;
          if (positionalAware && len >= 3 && ctx.relativeToDeclarer !== undefined) {
            if (ctx.relativeToDeclarer === 1) suitTricks += 0.06;
            else if (ctx.relativeToDeclarer === 3) suitTricks -= 0.06;
          }
          variance += 0.1;
        }
        if (hasJ && hasQ && (hasA || hasK) && len >= 4) {
          suitTricks += calibrated ? 0.16 : 0.22;
        }
        // Mid-game boss cards check
        if (ctx.knowledge) {
          const oppMax = ctx.knowledge.highestUnseenRank[s];
          if (oppMax > 0 && oppMax < 14) {
            let bosses = 0;
            for (let r = oppMax + 1; r <= 14; r++) {
              if (hasRank(m, r)) bosses++;
            }
            const bossVal = bosses * (ctx.knowledge.trumpExhausted ? 0.98 : 0.78);
            if (bossVal > suitTricks) {
              suitTricks = bossVal;
            }
          }
        }
      }

      mu += Math.min(len, suitTricks);
    }

    // Apply ruffing value capped by spare trumps
    const spareTrumps = Math.max(0, tLen - trumpLenWinners);
    let cappedRuff = Math.min(ruffValue, spareTrumps * (calibrated ? 0.6 : 0.68));
    if (!ctx.isDeclarer && ctx.declarerBid !== null && ctx.declarerBid >= 5) {
      cappedRuff *= ctx.declarerBid >= 6 ? 0.62 : 0.78;
    }
    if (ctx.knowledge && ctx.knowledge.trumpExhausted) {
      cappedRuff = Math.min(tLen, ruffValue);
    }
    mu += cappedRuff;
    variance += cappedRuff * 0.25;

    if (ctx.isDeclarer && handSize === 13) {
      mu += calibrated ? 0.18 : 0.25;
    } else if (ctx.leadingNow) {
      mu += 0.15;
    }
  } else {
    // No Trump (NT) estimation
    let unstoppedSuits = 0;
    for (let s = 0; s < 4; s++) {
      const m = masks[s];
      const len = popcount13(m);
      if (len === 0) {
        unstoppedSuits++;
        continue;
      }

      const hasA = hasRank(m, 14);
      const hasK = hasRank(m, 13);
      const hasQ = hasRank(m, 12);
      const hasJ = hasRank(m, 11);
      const has10 = hasRank(m, 10);

      const stopped =
        hasA || (hasK && len >= 2) || (hasQ && len >= 3) || (hasJ && len >= 4);
      if (!stopped) unstoppedSuits++;

      let suitTricks = 0;
      let topHonors = 0;
      if (hasA) {
        suitTricks += 0.98;
        topHonors++;
      }
      if (hasK) {
        suitTricks += hasA ? 0.92 : len >= 2 ? 0.68 : 0.2;
        topHonors++;
        variance += 0.12;
      }
      if (hasQ) {
        if (hasA && hasK) suitTricks += 0.85;
        else if ((hasA || hasK) && len >= 3) suitTricks += 0.48;
        else if (len >= 3) suitTricks += 0.2;
        topHonors++;
        variance += 0.12;
      }
      if (hasJ) {
        if (hasA && hasK && hasQ) suitTricks += 0.75;
        else if (topHonors >= 2 && len >= 4) suitTricks += 0.35;
        else if (hasQ && has10 && len >= 3) suitTricks += 0.25;
      }
      if (has10 && hasJ && topHonors >= 2 && len >= 4) {
        suitTricks += 0.25;
      }

      // Running long-suit tricks in NT
      if (len >= 5 && topHonors >= 2) {
        suitTricks += (len - 4) * 0.72;
        variance += 0.15;
      } else if (len >= 6 && topHonors >= 1) {
        suitTricks += (len - 5) * 0.55;
        variance += 0.18;
      }

      // Mid-game exact boss check
      if (ctx.knowledge) {
        const oppMax = ctx.knowledge.highestUnseenRank[s];
        const oppCnt = ctx.knowledge.unseenCount[s];
        if (oppCnt === 0) {
          suitTricks = len;
        } else if (oppMax < 14) {
          let bosses = 0;
          for (let r = oppMax + 1; r <= 14; r++) {
            if (hasRank(m, r)) bosses++;
          }
          if (bosses > suitTricks) suitTricks = bosses;
        }
      }

      mu += Math.min(len, suitTricks);
    }

    if (unstoppedSuits > 1 && handSize >= 8) {
      mu -= (unstoppedSuits - 1) * 0.55;
    }

    if (ctx.isDeclarer && handSize === 13) {
      mu += 0.4;
    } else if (ctx.leadingNow) {
      mu += 0.25;
    }
  }

  if (positionalAware && handSize === 13) {
    // Mild shrinkage toward typical contract range to curb extreme overbidding under v18 play
    mu = mu * 0.94 + 3.1 * 0.06;
  }

  let effectiveVar: number;
  if (config.tableConditionedBiddingV33 && handSize === 13) {
    // v33: Table-conditioned multivariate Ridge/Logistic model retrained on 600 v31-ev-frisch rounds
    const cal = applyBiddingModelV33(masks, trump, mu, zeroDanger, ctx);
    mu = clamp(cal.mu, 0, maxTricks);
    effectiveVar = cal.variance;
    pZero = cal.pZero;
  } else if (config.tableConditionedBiddingV27 && handSize === 13) {
    // v27: Table-conditioned multivariate Ridge/Logistic model fitted on 600 v26-64w rounds
    const cal = applyBiddingModelV27(masks, trump, mu, zeroDanger, ctx);
    mu = clamp(cal.mu, 0, maxTricks);
    effectiveVar = cal.variance;
    pZero = cal.pZero;
  } else if (config.dataCalibratedBidding && handSize === 13) {
    // v23: OLS linear calibration & empirical residual variance fitted on 300 v18 rounds (1292 hands)
    if (trump === 'NT') {
      // NT: MSE 7.2094 -> 5.1475
      mu = 0.6164 * mu + 1.5785;
      effectiveVar = 5.3382;
    } else if (ctx.isDeclarer) {
      // suit-declarer: MSE 1.7944 -> 1.7239
      mu = 0.7975 * mu + 1.4404;
      effectiveVar = 1.7351;
    } else {
      // suit-defender: MSE 1.4648 -> 1.1147
      mu = 0.8627 * mu + 0.7754;
      effectiveVar = 1.1171;
    }
    mu = clamp(mu, 0, maxTricks);
  } else {
    mu = clamp(mu, 0, maxTricks);
    effectiveVar = clamp(variance * (maxTricks / 13) + 0.35, 0.3, 3.2);
  }
  const twoSigmaSq = 2 * effectiveVar;

  // Discretize via clipped Gaussian over 0..maxTricks
  let sumW = 0;
  for (let k = 0; k <= maxTricks; k++) {
    const diff = k - mu;
    const w = Math.exp(-(diff * diff) / twoSigmaSq);
    probs[k] = w;
    sumW += w;
  }

  if (sumW > 0) {
    const inv = 1.0 / sumW;
    for (let k = 0; k <= maxTricks; k++) {
      probs[k] *= inv;
    }
  } else {
    probs[Math.round(mu)] = 1.0;
  }

  return {
    mu,
    variance: effectiveVar,
    zeroDanger,
    pZero,
    probs,
  };
}
