import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  applyAction,
  createGame,
  createGameFromCheckpoint,
  extractCheckpoint,
  getLegalBidActions,
  getLegalCards,
  type GameState,
} from '../../src/engine';

function playThroughOneRound(initial: GameState): GameState {
  let state = initial;
  while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
    if (state.phase === 'frisch_passing') {
      const seat = ([0, 1, 2, 3] as const).find(
        (s) => state.pendingFrischPasses[s] === null,
      )!;
      const hand = state.hands[seat];
      state = applyAction(state, {
        type: 'commitFrischPass',
        seat,
        cards: [hand[0], hand[1], hand[2]],
      });
    } else if (state.phase === 'bidding_opening') {
      // First player opens 5 spades so we skip Frisch and test fast
      state = applyAction(state, {
        type: 'openBid',
        seat: state.currentTurn,
        tricks: 5,
        trump: 'spades',
      });
    } else if (state.phase === 'bidding_contract') {
      const legal = getLegalBidActions(state, state.currentTurn);
      const keep = legal.find((a) => a.type === 'keepTrump') ?? legal[0];
      state = applyAction(state, keep);
    } else if (state.phase === 'trick_play') {
      const lead =
        state.currentTrick.length > 0 ? state.currentTrick[0].card.suit : null;
      const legal = getLegalCards(state.hands[state.currentTurn], lead);
      state = applyAction(state, {
        type: 'playCard',
        seat: state.currentTurn,
        card: legal[0],
      });
    }
  }
  return state;
}

describe('MatchCheckpoint (Option 1B Host Migration)', () => {
  it('maps mid-round state to bidding_opening and redeals fresh valid hands with preserved scores/history', () => {
    const r1 = playThroughOneRound(createGame({ ...DEFAULT_SETTINGS, targetRounds: 5 }, 42));
    expect(r1.phase).toBe('round_scoring');
    const r2Start = applyAction(r1, { type: 'advanceRound' });
    expect(r2Start.roundNumber).toBe(2);

    // Advance partway into round 2
    const r2Mid = applyAction(r2Start, {
      type: 'openBid',
      seat: r2Start.currentTurn,
      tricks: 5,
      trump: 'hearts',
    });
    expect(r2Mid.phase).toBe('bidding_contract');

    const cp = extractCheckpoint(r2Mid, 7);
    expect(cp.phase).toBe('bidding_opening');
    expect(cp.version).toBe(7);
    expect(cp.dealer).toBe(r2Mid.dealer);
    expect(cp.roundNumber).toBe(2);
    expect(cp.completedRounds).toBe(1);
    expect(cp.scores).toEqual(r2Mid.scores);
    expect(cp.roundHistory).toEqual(r2Mid.roundHistory);
    // Must not leak hidden engine fields
    expect('hands' in cp).toBe(false);
    expect('seed' in cp).toBe(false);
    expect('rngState' in cp).toBe(false);

    const redealt = createGameFromCheckpoint(cp, 999);
    expect(redealt.phase).toBe('bidding_opening');
    expect(redealt.dealer).toBe(cp.dealer);
    expect(redealt.roundNumber).toBe(2);
    expect(redealt.completedRounds).toBe(1);
    expect(redealt.scores).toEqual(cp.scores);
    expect(redealt.roundHistory).toEqual(cp.roundHistory);
    expect(redealt.hasTrump).toBe(false);
    expect(redealt.bids).toEqual([null, null, null, null]);

    // Verify 4 unique 13-card hands (52 distinct cards)
    const allIds = redealt.hands.flat().map((c) => c.id);
    expect(allIds).toHaveLength(52);
    expect(new Set(allIds).size).toBe(52);
    expect(redealt.hands[0]).not.toEqual(r2Mid.hands[0]);
  });

  it('preserves round_scoring checkpoint without dealing new hands', () => {
    const r1 = playThroughOneRound(createGame({ ...DEFAULT_SETTINGS, targetRounds: 5 }, 123));
    expect(r1.phase).toBe('round_scoring');

    const cp = extractCheckpoint(r1, 3);
    expect(cp.phase).toBe('round_scoring');
    expect(cp.lastRoundBreakdown).toEqual(r1.lastRoundBreakdown);

    const resumed = createGameFromCheckpoint(cp, 555);
    expect(resumed.phase).toBe('round_scoring');
    expect(resumed.scores).toEqual(r1.scores);
    expect(resumed.lastRoundBreakdown).toEqual(r1.lastRoundBreakdown);
    expect(resumed.hands).toEqual([[], [], [], []]);

    const next = applyAction(resumed, { type: 'advanceRound' });
    expect(next.phase).toBe('bidding_opening');
    expect(next.roundNumber).toBe(2);
    expect(next.hands.flat()).toHaveLength(52);
  });

  it('preserves game_over checkpoint cleanly', () => {
    let state = createGame({ ...DEFAULT_SETTINGS, targetRounds: 1 }, 77);
    state = playThroughOneRound(state);
    state = applyAction(state, { type: 'advanceRound' });
    expect(state.phase).toBe('game_over');

    const cp = extractCheckpoint(state, 99);
    expect(cp.phase).toBe('game_over');
    expect(cp.winnerSeat).toBe(state.winnerSeat);

    const resumed = createGameFromCheckpoint(cp);
    expect(resumed.phase).toBe('game_over');
    expect(resumed.winnerSeat).toBe(state.winnerSeat);
    expect(resumed.scores).toEqual(state.scores);
  });
});
