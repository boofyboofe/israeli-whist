/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  getPlayerView,
  type GameAction,
  type GameSettings,
  type GameState,
  type Seat,
} from '../../src/engine';
import {
  chooseBid,
  chooseCard,
  chooseFrischPass,
  computeAiAction,
} from '../../src/ai';

const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /Math\.random/g,
  /Date\.now/g,
  /performance\.now/g,
  /crypto\.getRandomValues/g,
];

const AI_SOURCE_FILES = import.meta.glob('../../src/ai/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function playFullRoundWithTrace(
  seed: number,
  settings?: Partial<GameSettings>,
): GameAction[] {
  let state: GameState = createGame(
    { gameEndMode: 'rounds', targetRounds: 1, ...settings },
    seed,
  );
  const trace: GameAction[] = [];
  let steps = 0;

  while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
    steps++;
    if (steps > 400) {
      throw new Error(`Exceeded max steps in round for seed ${seed}`);
    }

    if (state.phase === 'frisch_passing') {
      for (let s = 0; s < 4; s++) {
        const seat = s as Seat;
        const view = getPlayerView(state, seat);
        if (!view.hasCommittedFrisch[seat]) {
          const action = computeAiAction(view);
          trace.push(action);
          state = applyAction(state, action);
        }
      }
    } else {
      const seat = state.currentTurn;
      const view = getPlayerView(state, seat);
      const action = computeAiAction(view);
      trace.push(action);
      state = applyAction(state, action);
    }
  }

  return trace;
}

describe('AI Determinism & Zero-RNG Static Audit', () => {
  it('contains zero calls or references to Math.random, Date.now, performance.now, or crypto.getRandomValues in src/ai/**', () => {
    const entries = Object.entries(AI_SOURCE_FILES);
    expect(entries.length).toBeGreaterThanOrEqual(9);

    const violations: string[] = [];
    for (const [filePath, content] of entries) {
      for (const pattern of FORBIDDEN_PATTERNS) {
        const matches = content.match(pattern);
        if (matches && matches.length > 0) {
          violations.push(
            `${filePath}: matched ${pattern.source} (${matches.length}x)`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('produces bit-for-bit identical action traces across 16 repeated full 4-AI rounds (all 4 settings combos)', () => {
    const combos: readonly Partial<GameSettings>[] = [
      { suitHierarchyEnabled: false, frischEscalatingMin: true },
      { suitHierarchyEnabled: true, frischEscalatingMin: true },
      { suitHierarchyEnabled: false, frischEscalatingMin: false },
      { suitHierarchyEnabled: true, frischEscalatingMin: false },
    ];

    for (let c = 0; c < combos.length; c++) {
      for (let i = 0; i < 4; i++) {
        const seed = 1000 + c * 100 + i * 17;
        const runA = playFullRoundWithTrace(seed, combos[c]);
        const runB = playFullRoundWithTrace(seed, combos[c]);
        expect(runA.length).toBeGreaterThan(50);
        expect(JSON.stringify(runA)).toBe(JSON.stringify(runB));
      }
    }
  }, 180_000);

  it('returns identical decisions on repeated direct invocations of chooseFrischPass, chooseBid, and chooseCard', () => {
    let state = createGame({ gameEndMode: 'rounds', targetRounds: 2 }, 4242);

    // Force a Frisch pass state to test chooseFrischPass determinism directly
    let frischState = createGame({ gameEndMode: 'rounds', targetRounds: 1 }, 777);
    for (let i = 0; i < 4; i++) {
      frischState = applyAction(frischState, {
        type: 'pass',
        seat: frischState.currentTurn,
      });
    }
    expect(frischState.phase).toBe('frisch_passing');
    const frischView = getPlayerView(frischState, 0);
    const passA = chooseFrischPass(frischView);
    const passB = chooseFrischPass(frischView);
    expect(passA.map((c) => c.id)).toEqual(passB.map((c) => c.id));

    // Check bidding & trick play (including endgame MaxN) determinism on identical views
    let checkedBid = false;
    let checkedMidgame = false;
    let checkedEndgame = false;

    while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
      if (state.phase === 'frisch_passing') {
        for (let s = 0; s < 4; s++) {
          const seat = s as Seat;
          const view = getPlayerView(state, seat);
          if (!view.hasCommittedFrisch[seat]) {
            state = applyAction(state, computeAiAction(view));
          }
        }
        continue;
      }

      const view = getPlayerView(state, state.currentTurn);
      if (
        !checkedBid &&
        (view.phase === 'bidding_opening' || view.phase === 'bidding_contract')
      ) {
        const b1 = chooseBid(view);
        const b2 = chooseBid(view);
        expect(b1).toEqual(b2);
        checkedBid = true;
      } else if (view.phase === 'trick_play') {
        const rem = 13 - view.completedTricks.length;
        if (!checkedMidgame && rem >= 8) {
          const c1 = chooseCard(view);
          const c2 = chooseCard(view);
          expect(c1.id).toBe(c2.id);
          checkedMidgame = true;
        }
        if (!checkedEndgame && rem === 4) {
          const c1 = chooseCard(view);
          const c2 = chooseCard(view);
          expect(c1.id).toBe(c2.id);
          checkedEndgame = true;
        }
      }

      state = applyAction(state, computeAiAction(view));
    }

    expect(checkedBid).toBe(true);
    expect(checkedMidgame).toBe(true);
    expect(checkedEndgame).toBe(true);
  });
});
