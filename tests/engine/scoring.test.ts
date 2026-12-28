import { describe, expect, it } from 'vitest';
import {
  EngineError,
  calculatePlayerScore,
  scoreRound,
} from '../../src/engine';

describe('Scoring Engine (RULES.md §5 & Invariant #9)', () => {
  it('scores bid >= 1 exact fulfillment as n^2 + 10', () => {
    expect(calculatePlayerScore(1, 1, 'down')).toBe(11);
    expect(calculatePlayerScore(3, 3, 'down')).toBe(19);
    expect(calculatePlayerScore(5, 5, 'up')).toBe(35);
    expect(calculatePlayerScore(8, 8, 'up')).toBe(74);
    expect(calculatePlayerScore(13, 13, 'up')).toBe(179);
  });

  it('scores bid >= 1 failure as -10 * |k - n| for both over and under', () => {
    expect(calculatePlayerScore(4, 6, 'up')).toBe(-20);
    expect(calculatePlayerScore(5, 4, 'down')).toBe(-10);
    expect(calculatePlayerScore(7, 0, 'up')).toBe(-70);
    expect(calculatePlayerScore(1, 13, 'down')).toBe(-120);
  });

  it('Edge Case #16: scores 0-bid success as +50 in Down (Under) and +25 in Up (Over)', () => {
    expect(calculatePlayerScore(0, 0, 'down')).toBe(50);
    expect(calculatePlayerScore(0, 0, 'up')).toBe(25);
  });

  it('Edge Case #17: scores 0-bid failure using exact unclamped formula -50 + 10*(k - 1)', () => {
    expect(calculatePlayerScore(0, 1, 'down')).toBe(-50);
    expect(calculatePlayerScore(0, 2, 'down')).toBe(-40);
    expect(calculatePlayerScore(0, 3, 'up')).toBe(-30);
    expect(calculatePlayerScore(0, 6, 'down')).toBe(0);
    expect(calculatePlayerScore(0, 7, 'up')).toBe(10);
    expect(calculatePlayerScore(0, 13, 'down')).toBe(70);
  });

  it('Edge Case #18 & Invariant #9: scores all-fail rounds normally without zeroing', () => {
    // Bids sum to 14 (Up), tricks sum to 13, nobody matches their bid
    const deltas = scoreRound([5, 4, 3, 2], [4, 5, 2, 2 + 0], 'up');
    expect(deltas).toEqual([-10, -10, -10, 14]);

    // Strictly all 4 players miss their contracts:
    const allFailDeltas = scoreRound([5, 4, 3, 2], [4, 5, 4, 0], 'up');
    expect(allFailDeltas).toEqual([-10, -10, -10, -20]);
  });

  it('throws INVALID_STATE on out-of-range bid or tricksWon', () => {
    expect(() => calculatePlayerScore(-1, 0, 'down')).toThrow(EngineError);
    expect(() => calculatePlayerScore(14, 0, 'down')).toThrow(EngineError);
    expect(() => calculatePlayerScore(2, -1, 'down')).toThrow(EngineError);
    expect(() => calculatePlayerScore(2, 14, 'down')).toThrow(EngineError);
  });
});
