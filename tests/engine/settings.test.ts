import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, EngineError, createGame, type GameSettings } from '../../src/engine';

describe('Game Settings & Validation', () => {
  it('matches RULES.md §1 exact DEFAULT_SETTINGS', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      suitHierarchyEnabled: false,
      frischEscalatingMin: true,
      gameEndMode: 'rounds',
      targetRounds: 10,
      targetScore: 200,
    });

    const state = createGame(undefined, 1);
    expect(state.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('accepts partial valid setting overrides', () => {
    const state = createGame(
      {
        suitHierarchyEnabled: true,
        frischEscalatingMin: false,
        gameEndMode: 'score',
        targetScore: 150,
      },
      7,
    );
    expect(state.settings).toEqual({
      suitHierarchyEnabled: true,
      frischEscalatingMin: false,
      gameEndMode: 'score',
      targetRounds: 10,
      targetScore: 150,
    });
  });

  it('rejects invalid targetRounds, targetScore, gameEndMode, boolean flags, and seed with INVALID_SETTINGS', () => {
    const invalidCases: Array<[Partial<GameSettings>, number | undefined]> = [
      [{ targetRounds: 0 }, 1],
      [{ targetRounds: -5 }, 1],
      [{ targetRounds: 3.5 }, 1],
      [{ targetRounds: Number.NaN }, 1],
      [{ targetScore: 0 }, 1],
      [{ targetScore: -100 }, 1],
      [{ targetScore: 199.5 }, 1],
      [{ targetScore: Number.POSITIVE_INFINITY }, 1],
      [{ gameEndMode: 'invalid' as GameSettings['gameEndMode'] }, 1],
      [{ suitHierarchyEnabled: 'true' as unknown as boolean }, 1],
      [{ frischEscalatingMin: 1 as unknown as boolean }, 1],
      [{}, Number.NaN],
      [{}, Number.POSITIVE_INFINITY],
    ];

    for (const [settings, seed] of invalidCases) {
      let caught: unknown;
      try {
        createGame(settings, seed);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(EngineError);
      expect((caught as EngineError).code).toBe('INVALID_SETTINGS');
    }
  });
});
