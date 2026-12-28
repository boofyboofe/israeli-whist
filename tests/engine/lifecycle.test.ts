import { describe, expect, it } from 'vitest';
import {
  EngineError,
  applyAction,
  createGame,
  getLegalBidActions,
  getLegalCards,
  getPlayerView,
  type GameAction,
  type GameState,
} from '../../src/engine';

function playOneFullRound(state: GameState): GameState {
  let s = state;
  // Open bid 5 spades by first bidder
  s = applyAction(s, { type: 'openBid', seat: s.currentTurn, tricks: 5, trump: 'spades' });
  // Remaining 3 seats pick their first legal keepTrump
  while (s.phase === 'bidding_contract') {
    const legal = getLegalBidActions(s, s.currentTurn).filter((a) => a.type === 'keepTrump');
    s = applyAction(s, legal[0]);
  }
  expect(s.phase).toBe('trick_play');

  while (s.phase === 'trick_play') {
    const seat = s.currentTurn;
    const leadSuit = s.currentTrick.length > 0 ? s.currentTrick[0].card.suit : null;
    const legal = getLegalCards(s.hands[seat], leadSuit);
    s = applyAction(s, { type: 'playCard', seat, card: legal[0] });
  }
  expect(s.phase).toBe('round_scoring');
  return s;
}

describe('Full Game Lifecycle, Tiebreakers & PlayerView Isolation', () => {
  it('completes a multi-round game in "rounds" mode with clockwise dealer rotation and reaches game_over', () => {
    let s = createGame({ gameEndMode: 'rounds', targetRounds: 4 }, 2026);
    const dealersSeen: number[] = [];

    for (let r = 0; r < 4; r++) {
      dealersSeen.push(s.dealer);
      expect(s.roundNumber).toBe(r + 1);
      s = playOneFullRound(s);
      expect(s.completedRounds).toBe(r + 1);
      s = applyAction(s, { type: 'advanceRound' });
    }

    expect(dealersSeen).toEqual([0, 1, 2, 3]);

    // If tied after round 4, play tiebreaker(s) until unique winner
    while (s.phase !== 'game_over') {
      expect(s.isTiebreaker).toBe(true);
      s = playOneFullRound(s);
      s = applyAction(s, { type: 'advanceRound' });
    }

    expect(s.phase).toBe('game_over');
    expect(s.winnerSeat).not.toBeNull();
    const maxScore = Math.max(...s.scores);
    expect(s.scores[s.winnerSeat!]).toBe(maxScore);
    expect(s.scores.filter((sc) => sc === maxScore)).toHaveLength(1);

    // Reject further actions in game_over
    let caught: unknown;
    try {
      applyAction(s, { type: 'advanceRound' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EngineError);
    expect((caught as EngineError).code).toBe('WRONG_PHASE');
  });

  it('Edge Case #19: triggers tiebreaker on 2-way and 4-way ties and resolves once a single leader emerges (even if score drops below targetScore)', () => {
    const base = createGame({ gameEndMode: 'score', targetScore: 50 }, 3030);
    const scored = playOneFullRound(base);

    // Force a 2-way tie at >= targetScore in round_scoring
    const twoWayTieState: GameState = {
      ...scored,
      scores: [60, 60, 20, 10],
    };
    const afterTieAdvance = applyAction(twoWayTieState, { type: 'advanceRound' });
    expect(afterTieAdvance.phase).toBe('bidding_opening');
    expect(afterTieAdvance.isTiebreaker).toBe(true);
    expect(afterTieAdvance.dealer).toBe(1);

    // Force a 4-way tie at targetRounds in rounds mode
    const fourWayBase = createGame({ gameEndMode: 'rounds', targetRounds: 1 }, 3031);
    const fourWayScored = playOneFullRound(fourWayBase);
    const fourWayTieState: GameState = {
      ...fourWayScored,
      scores: [15, 15, 15, 15],
    };
    const afterFourWay = applyAction(fourWayTieState, { type: 'advanceRound' });
    expect(afterFourWay.phase).toBe('bidding_opening');
    expect(afterFourWay.isTiebreaker).toBe(true);

    // During tiebreaker in score mode, even if everyone's score drops below targetScore (50),
    // once a strictly unique leader exists, game_over is reached immediately!
    const tiebreakerFinished = playOneFullRound(afterTieAdvance);
    const uniqueLeaderBelowTarget: GameState = {
      ...tiebreakerFinished,
      isTiebreaker: true,
      scores: [40, 30, 10, 0], // all < targetScore(50), but seat 0 is strictly unique leader
    };
    const gameOver = applyAction(uniqueLeaderBelowTarget, { type: 'advanceRound' });
    expect(gameOver.phase).toBe('game_over');
    expect(gameOver.winnerSeat).toBe(0);
  });

  it('completes a game in "score" mode as soon as a unique leader reaches targetScore', () => {
    const base = createGame({ gameEndMode: 'score', targetScore: 30 }, 4040);
    const scored = playOneFullRound(base);
    const readyToWin: GameState = {
      ...scored,
      scores: [10, 45, 20, 5],
    };
    const ended = applyAction(readyToWin, { type: 'advanceRound' });
    expect(ended.phase).toBe('game_over');
    expect(ended.winnerSeat).toBe(1);
  });

  it('strictly isolates PlayerView (never exposes opponent hands, pendingFrischPasses, seed, or rngState)', () => {
    const state = createGame(undefined, 5050);
    const view0 = getPlayerView(state, 0);

    expect(view0.mySeat).toBe(0);
    expect(view0.myHand).toEqual(state.hands[0]);
    expect(view0.handCounts).toEqual([13, 13, 13, 13]);

    const rawKeys = Object.keys(view0);
    expect(rawKeys).not.toContain('hands');
    expect(rawKeys).not.toContain('pendingFrischPasses');
    expect(rawKeys).not.toContain('lastFrischPassed');
    expect(rawKeys).not.toContain('seed');
    expect(rawKeys).not.toContain('rngState');

    // Mutating returned PlayerView arrays must not mutate internal GameState
    (view0.myHand as unknown[]).pop();
    expect(state.hands[0]).toHaveLength(13);
  });

  it('keeps state transitions 100% immutable (previous state unchanged after applyAction)', () => {
    const s0 = createGame(undefined, 6060);
    const s0Snapshot = JSON.stringify(s0);

    const s1 = applyAction(s0, { type: 'openBid', seat: 1, tricks: 5, trump: 'hearts' });
    expect(JSON.stringify(s0)).toBe(s0Snapshot);
    expect(s1).not.toBe(s0);
  });

  it('rejects unknown action types and null/non-object actions with EngineError(INVALID_STATE)', () => {
    const s = createGame(undefined, 7070);
    const badActions: unknown[] = [
      { type: 'unknownAction' },
      { type: '' },
      {},
      null,
      undefined,
      'pass',
      42,
    ];

    for (const bad of badActions) {
      let caught: unknown;
      try {
        applyAction(s, bad as GameAction);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(EngineError);
      expect((caught as EngineError).code).toBe('INVALID_STATE');
    }
  });
});
