import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  getForbiddenKeepBid,
  getLegalBidActions,
  getLegalCards,
  getPlayerView,
  type GameSettings,
  type GameState,
  type Seat,
} from '../../src/engine';
import { computeAiAction } from '../../src/ai';

function runAndVerifyGame(
  seed: number,
  settings: Partial<GameSettings>,
): { roundsCompleted: number; frischRoundsSeen: number; totalActions: number } {
  let state: GameState = createGame(settings, seed);
  let totalActions = 0;
  let frischRoundsSeen = 0;
  let lastFrischMarker = -1;

  while (state.phase !== 'game_over') {
    if (totalActions > 4000) {
      throw new Error(`Exceeded action limit for seed ${seed}`);
    }

    if (state.phase === 'round_scoring') {
      state = applyAction(state, { type: 'advanceRound' });
      continue;
    }

    if (state.phase === 'frisch_passing') {
      if (state.roundNumber * 10 + state.frischCount !== lastFrischMarker) {
        frischRoundsSeen++;
        lastFrischMarker = state.roundNumber * 10 + state.frischCount;
      }
      for (let s = 0; s < 4; s++) {
        const seat = s as Seat;
        const view = getPlayerView(state, seat);
        if (!view.hasCommittedFrisch[seat]) {
          const action = computeAiAction(view);
          expect(action.type).toBe('commitFrischPass');
          if (action.type === 'commitFrischPass') {
            expect(action.seat).toBe(seat);
            expect(action.cards).toHaveLength(3);
            const ids = new Set(action.cards.map((c) => c.id));
            expect(ids.size).toBe(3);
            const handIds = new Set(view.myHand.map((c) => c.id));
            for (const card of action.cards) {
              expect(handIds.has(card.id)).toBe(true);
            }
          }
          state = applyAction(state, action);
          totalActions++;
        }
      }
      continue;
    }

    const seat = state.currentTurn;
    const view = getPlayerView(state, seat);
    const action = computeAiAction(view);

    if (view.phase === 'bidding_opening' || view.phase === 'bidding_contract') {
      const legal = getLegalBidActions(view, seat);
      expect(legal).toContainEqual(action);

      // Explicit Rule of 13 check on 4th seat keepTrump
      if (action.type === 'keepTrump') {
        const forbidden = getForbiddenKeepBid(view, seat);
        if (forbidden !== null) {
          expect(action.tricks).not.toBe(forbidden);
        }
      }

      // Explicit NT min check
      if (
        (action.type === 'openBid' || action.type === 'changeTrump') &&
        action.trump === 'NT'
      ) {
        expect(action.tricks).toBeGreaterThanOrEqual(Math.max(7, view.minBid));
      }

      // Explicit suitHierarchyEnabled === false check
      if (
        action.type === 'changeTrump' &&
        !view.settings.suitHierarchyEnabled &&
        view.currentTrump !== null &&
        view.currentTrump !== 'NT' &&
        action.trump !== 'NT' &&
        view.currentHighBid !== null
      ) {
        expect(action.tricks).toBeGreaterThan(view.currentHighBid);
      }
    } else if (view.phase === 'trick_play') {
      expect(action.type).toBe('playCard');
      if (action.type === 'playCard') {
        const leadSuit = view.currentTrick[0]?.card.suit ?? null;
        const legalCards = getLegalCards(view.myHand, leadSuit);
        expect(legalCards.some((c) => c.id === action.card.id)).toBe(true);
      }
    }

    state = applyAction(state, action);
    totalActions++;
  }

  return {
    roundsCompleted: state.completedRounds,
    frischRoundsSeen,
    totalActions,
  };
}

describe('AI Legality & Rule-Invariant Fuzzing', () => {
  const settingsMatrix: readonly {
    label: string;
    settings: Partial<GameSettings>;
  }[] = [
    {
      label: 'hierarchy=false, escalating=true (default)',
      settings: {
        suitHierarchyEnabled: false,
        frischEscalatingMin: true,
        gameEndMode: 'rounds',
        targetRounds: 4,
      },
    },
    {
      label: 'hierarchy=true, escalating=true',
      settings: {
        suitHierarchyEnabled: true,
        frischEscalatingMin: true,
        gameEndMode: 'rounds',
        targetRounds: 4,
      },
    },
    {
      label: 'hierarchy=false, escalating=false',
      settings: {
        suitHierarchyEnabled: false,
        frischEscalatingMin: false,
        gameEndMode: 'rounds',
        targetRounds: 4,
      },
    },
    {
      label: 'hierarchy=true, escalating=false',
      settings: {
        suitHierarchyEnabled: true,
        frischEscalatingMin: false,
        gameEndMode: 'rounds',
        targetRounds: 4,
      },
    },
  ];

  for (let idx = 0; idx < settingsMatrix.length; idx++) {
    const entry = settingsMatrix[idx];
    it(`plays 3 full 4-round games cleanly with 0 illegal actions under ${entry.label}`, () => {
      for (let g = 0; g < 3; g++) {
        const seed = 5000 + idx * 1000 + g * 37;
        const res = runAndVerifyGame(seed, entry.settings);
        expect(res.roundsCompleted).toBeGreaterThanOrEqual(4);
        expect(res.totalActions).toBeGreaterThan(200);
      }
    }, 120_000);
  }

  it('completes a full target-score game (gameEndMode: score) cleanly without errors', () => {
    const res = runAndVerifyGame(9991, {
      suitHierarchyEnabled: false,
      frischEscalatingMin: true,
      gameEndMode: 'score',
      targetScore: 100,
    });
    expect(res.roundsCompleted).toBeGreaterThanOrEqual(1);
    expect(res.totalActions).toBeGreaterThan(50);
  }, 60_000);

  it('throws descriptive errors if computeAiAction is called on wrong turn, already-committed Frisch, or non-decision phase', () => {
    const state = createGame({ gameEndMode: 'rounds', targetRounds: 1 }, 123);
    const wrongTurnSeat = ((state.currentTurn + 1) % 4) as Seat;
    const wrongTurnView = getPlayerView(state, wrongTurnSeat);
    expect(() => computeAiAction(wrongTurnView)).toThrow(/Not seat/i);

    // Force Frisch and commit seat 0 once, then calling again should throw
    let fState = state;
    for (let i = 0; i < 4; i++) {
      fState = applyAction(fState, { type: 'pass', seat: fState.currentTurn });
    }
    const v0 = getPlayerView(fState, 0);
    const a0 = computeAiAction(v0);
    fState = applyAction(fState, a0);
    const v0After = getPlayerView(fState, 0);
    expect(() => computeAiAction(v0After)).toThrow(/already committed/i);

    // Advance to round_scoring and verify computeAiAction throws
    let rState = createGame({ gameEndMode: 'rounds', targetRounds: 2 }, 321);
    while (rState.phase !== 'round_scoring') {
      if (rState.phase === 'frisch_passing') {
        for (let s = 0; s < 4; s++) {
          const seat = s as Seat;
          const view = getPlayerView(rState, seat);
          if (!view.hasCommittedFrisch[seat]) {
            rState = applyAction(rState, computeAiAction(view));
          }
        }
      } else {
        rState = applyAction(
          rState,
          computeAiAction(getPlayerView(rState, rState.currentTurn)),
        );
      }
    }
    expect(() => computeAiAction(getPlayerView(rState, 0))).toThrow(
      /no decision in phase/i,
    );
  });
});
