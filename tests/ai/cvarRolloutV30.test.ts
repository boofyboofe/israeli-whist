import { describe, expect, it } from 'vitest';
import { SUIT_RANK } from '../../src/engine';
import {
  aggregateWorldUtilities,
  getCvarWeightForMode,
} from '../../src/ai/riskAggregation';
import { pickSmartRolloutCard } from '../../src/ai/rolloutEngine';

function bit(rank: number): number {
  return 1 << (rank - 2);
}

describe('v30 CVaR Risk Aggregation & Upgraded Smart Rollout', () => {
  it('assigns higher CVaR aversion to AVOIDING_EXACT (especially 0-bid) and computes exact weighted CVaR_20%', () => {
    expect(getCvarWeightForMode('AVOIDING_EXACT', 0)).toBeCloseTo(0.25, 10);
    expect(getCvarWeightForMode('AVOIDING_EXACT', 4)).toBeCloseTo(0.20, 10);
    expect(getCvarWeightForMode('SEEKING', 5)).toBeCloseTo(0.12, 10);
    expect(getCvarWeightForMode('AVOIDING_OVER', 3)).toBe(0);
    expect(getCvarWeightForMode('SALVAGE_SEEKING', 4)).toBe(0);

    // Non-uniform weights: 0.10 at -50, 0.25 at +10, 0.65 at +12
    // Mean = -5 + 2.5 + 7.8 = 5.3
    // Bottom 0.20 mass = 0.10*(-50) + 0.10*(10) = -4 -> CVaR_0.20 = -20
    // Blend (cvarWeight=0.25): 0.75 * 5.3 + 0.25 * (-20) = 3.975 - 5 = -1.025
    const volatileUtils = Float64Array.from([12, -50, 10]);
    const weights = Float64Array.from([0.65, 0.10, 0.25]);
    const aggVolatile = aggregateWorldUtilities(volatileUtils, weights, 3, 0.25, 0.20);
    expect(aggVolatile).toBeCloseTo(-1.025, 8);

    // Safe steady line (+4 everywhere) beats volatile line under CVaR even with lower mean
    const steadyUtils = Float64Array.from([4, 4, 4]);
    const aggSteady = aggregateWorldUtilities(steadyUtils, weights, 3, 0.25, 0.20);
    expect(aggSteady).toBeCloseTo(4.0, 8);
    expect(aggSteady).toBeGreaterThan(aggVolatile);

    // Deterministic across repeated calls
    expect(aggregateWorldUtilities(volatileUtils, weights, 3, 0.25, 0.20)).toBe(aggVolatile);
  });

  it('unblocks in AVOIDING 2nd seat by shedding K under A behind instead of Q', () => {
    // Spades = 0, Hearts = 1, Diamonds = 2, Clubs = 3
    // Seat 0 led hearts 5 (rankIdx 3); Seat 1 (AVOIDING) holds K-Q hearts; Seat 2 holds A hearts
    const hands = new Int32Array(16);
    hands[1 * 4 + SUIT_RANK.hearts] = bit(13) | bit(12);
    hands[2 * 4 + SUIT_RANK.hearts] = bit(14);
    hands[3 * 4 + SUIT_RANK.hearts] = bit(4);

    const oldMove = pickSmartRolloutCard(
      hands, 1, 1, SUIT_RANK.hearts, SUIT_RANK.hearts, 5 - 2, SUIT_RANK.spades,
      'AVOIDING_EXACT', false, 2, true, [2, 0, 2, 2], [0, 0, 0, 0], 0, true, false,
    );
    const v30Move = pickSmartRolloutCard(
      hands, 1, 1, SUIT_RANK.hearts, SUIT_RANK.hearts, 5 - 2, SUIT_RANK.spades,
      'AVOIDING_EXACT', false, 2, true, [2, 0, 2, 2], [0, 0, 0, 0], 0, true, true,
    );

    expect(oldMove).toEqual({ s: SUIT_RANK.hearts, r: 12 - 2 }); // Q
    expect(v30Move).toEqual({ s: SUIT_RANK.hearts, r: 13 - 2 }); // K unblocked under A
  });

  it('avoids leading a ruffable side Ace when an unruffable side Ace exists', () => {
    // Seat 0 (SEEKING) holds A-2 hearts (ruffable by Seat 1 void+trump) and A-2 diamonds (safe)
    const hands = new Int32Array(16);
    hands[0 * 4 + SUIT_RANK.hearts] = bit(14) | bit(2);
    hands[0 * 4 + SUIT_RANK.diamonds] = bit(14) | bit(2);
    // Seat 1 void in hearts, holds spade trump + diamond
    hands[1 * 4 + SUIT_RANK.spades] = bit(6);
    hands[1 * 4 + SUIT_RANK.diamonds] = bit(7);
    // Seat 2 holds heart + diamond
    hands[2 * 4 + SUIT_RANK.hearts] = bit(5) | bit(4);
    hands[3 * 4 + SUIT_RANK.diamonds] = bit(5) | bit(4);

    const v30Move = pickSmartRolloutCard(
      hands, 0, 0, 0, 0, -1, SUIT_RANK.spades,
      'SEEKING', false, 2, false, [4, 2, 2, 2], [2, 1, 1, 1], -1, false, true,
    );
    expect(v30Move).toEqual({ s: SUIT_RANK.diamonds, r: 14 - 2 });
  });

  it('restrains declarer from drawing trumps into opponent master trump when needing only 1 trick', () => {
    // Seat 0 (declarer, needs 1 trick) holds Q-5 spades, A diamonds; Seat 1 holds A spades, 4 diamonds
    const hands = new Int32Array(16);
    hands[0 * 4 + SUIT_RANK.spades] = bit(12) | bit(5);
    hands[0 * 4 + SUIT_RANK.diamonds] = bit(14);
    hands[1 * 4 + SUIT_RANK.spades] = bit(14);
    hands[1 * 4 + SUIT_RANK.diamonds] = bit(4) | bit(3);
    hands[2 * 4 + SUIT_RANK.diamonds] = bit(8) | bit(7) | bit(6);
    hands[3 * 4 + SUIT_RANK.clubs] = bit(8) | bit(7) | bit(6);

    const v30Move = pickSmartRolloutCard(
      hands, 0, 0, 0, 0, -1, SUIT_RANK.spades,
      'SEEKING', true, 3, false, [5, 2, 2, 2], [4, 1, 1, 1], -1, false, true,
    );
    // Should NOT lead Q spades into opponent's A spades
    expect(v30Move.s).not.toBe(SUIT_RANK.spades);
  });

  it('preserves a guarded King when discarding void off-suit in SEEKING mode', () => {
    // Seat 0 (SEEKING) void in hearts, no trumps; holds K-2 diamonds (guarded K) and 4-9 clubs (honor-free)
    const hands = new Int32Array(16);
    hands[0 * 4 + SUIT_RANK.diamonds] = bit(13) | bit(2);
    hands[0 * 4 + SUIT_RANK.clubs] = bit(9) | bit(4);
    hands[1 * 4 + SUIT_RANK.hearts] = bit(10);

    const oldMove = pickSmartRolloutCard(
      hands, 0, 1, SUIT_RANK.hearts, SUIT_RANK.hearts, 10 - 2, SUIT_RANK.spades,
      'SEEKING', false, 2, false, [3, 2, 2, 2], [1, 1, 1, 1], 1, false, false,
    );
    const v30Move = pickSmartRolloutCard(
      hands, 0, 1, SUIT_RANK.hearts, SUIT_RANK.hearts, 10 - 2, SUIT_RANK.spades,
      'SEEKING', false, 2, false, [3, 2, 2, 2], [1, 1, 1, 1], 1, false, true,
    );

    expect(oldMove).toEqual({ s: SUIT_RANK.diamonds, r: 2 - 2 }); // unguarded K!
    expect(v30Move).toEqual({ s: SUIT_RANK.clubs, r: 4 - 2 }); // preserves K-2!
  });
});
