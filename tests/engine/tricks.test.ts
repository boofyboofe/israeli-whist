import { describe, expect, it } from 'vitest';
import {
  EngineError,
  applyAction,
  createCard,
  createGame,
  getLegalCards,
  resolveTrickWinner,
  type Card,
  type GameState,
} from '../../src/engine';

function expectEngineError(fn: () => unknown, code: EngineError['code']) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(EngineError);
  expect((caught as EngineError).code).toBe(code);
}

function advanceToTrickPlay(seed: number, trump: 'spades' | 'NT' = 'spades'): GameState {
  let s = createGame(undefined, seed);
  s = applyAction(s, { type: 'openBid', seat: 1, tricks: trump === 'NT' ? 7 : 5, trump });
  s = applyAction(s, { type: 'keepTrump', seat: 2, tricks: 2 });
  s = applyAction(s, { type: 'keepTrump', seat: 3, tricks: 2 });
  s = applyAction(s, { type: 'keepTrump', seat: 0, tricks: 1 });
  return s;
}

describe('Trick Play & Resolution (RULES.md §4 & Edge Case #20)', () => {
  it('enforces getLegalCards follow-suit rule and allows any card when void or leading', () => {
    const hand = [
      createCard('hearts', 10),
      createCard('hearts', 14),
      createCard('spades', 2),
      createCard('clubs', 7),
    ];

    expect(getLegalCards(hand, null)).toEqual(hand);
    expect(getLegalCards(hand, 'hearts')).toEqual([
      createCard('hearts', 10),
      createCard('hearts', 14),
    ]);
    expect(getLegalCards(hand, 'diamonds')).toEqual(hand);
  });

  it('resolves trick winners correctly with trump cuts, multiple trumps, and NT (Edge Case #20)', () => {
    // Lead suit wins when no trump played
    expect(
      resolveTrickWinner(
        [
          { seat: 1, card: createCard('hearts', 10) },
          { seat: 2, card: createCard('hearts', 14) },
          { seat: 3, card: createCard('clubs', 14) },
          { seat: 0, card: createCard('hearts', 13) },
        ],
        'spades',
      ),
    ).toBe(2);

    // Lowest trump beats Ace of lead suit
    expect(
      resolveTrickWinner(
        [
          { seat: 1, card: createCard('hearts', 14) },
          { seat: 2, card: createCard('spades', 2) },
          { seat: 3, card: createCard('hearts', 13) },
          { seat: 0, card: createCard('diamonds', 14) },
        ],
        'spades',
      ),
    ).toBe(2);

    // Highest trump wins when multiple trumps are played
    expect(
      resolveTrickWinner(
        [
          { seat: 1, card: createCard('hearts', 14) },
          { seat: 2, card: createCard('spades', 5) },
          { seat: 3, card: createCard('spades', 11) },
          { seat: 0, card: createCard('spades', 9) },
        ],
        'spades',
      ),
    ).toBe(3);

    // Edge Case #20: NT — no trump suit exists; highest lead-suit card wins
    expect(
      resolveTrickWinner(
        [
          { seat: 1, card: createCard('diamonds', 9) },
          { seat: 2, card: createCard('spades', 14) },
          { seat: 3, card: createCard('diamonds', 12) },
          { seat: 0, card: createCard('hearts', 14) },
        ],
        'NT',
      ),
    ).toBe(3);
  });

  it('rejects CARD_NOT_IN_HAND, MUST_FOLLOW_SUIT, NOT_YOUR_TURN, and WRONG_PHASE', () => {
    let s = advanceToTrickPlay(909);
    expect(s.phase).toBe('trick_play');
    expect(s.currentTurn).toBe(1); // declarer

    // Wrong turn
    expectEngineError(
      () => applyAction(s, { type: 'playCard', seat: 2, card: s.hands[2][0] }),
      'NOT_YOUR_TURN',
    );

    // Card not in hand (seat 2's card played by seat 1)
    expectEngineError(
      () => applyAction(s, { type: 'playCard', seat: 1, card: s.hands[2][0] }),
      'CARD_NOT_IN_HAND',
    );

    // Wrong phase action
    expectEngineError(
      () => applyAction(s, { type: 'advanceRound' }),
      'WRONG_PHASE',
    );

    // Lead a card whose suit seat 2 holds along with another suit
    const leadCard = s.hands[1].find((c) => {
      const hasSame = s.hands[2].some((c2) => c2.suit === c.suit);
      const hasOther = s.hands[2].some((c2) => c2.suit !== c.suit);
      return hasSame && hasOther;
    });
    expect(leadCard).toBeDefined();

    s = applyAction(s, { type: 'playCard', seat: 1, card: leadCard! });
    const offSuitCard = s.hands[2].find((c) => c.suit !== leadCard!.suit)!;

    expectEngineError(
      () => applyAction(s, { type: 'playCard', seat: 2, card: offSuitCard }),
      'MUST_FOLLOW_SUIT',
    );
  });

  it('plays all 13 tricks with winner leading next trick and transitions to round_scoring', () => {
    let s = advanceToTrickPlay(1010, 'NT');

    for (let t = 0; t < 13; t++) {
      const expectedLeader = s.currentTurn;
      for (let p = 0; p < 4; p++) {
        const seat = s.currentTurn;
        const leadSuit = s.currentTrick.length > 0 ? s.currentTrick[0].card.suit : null;
        const legal = getLegalCards(s.hands[seat], leadSuit);
        expect(legal.length).toBeGreaterThan(0);
        s = applyAction(s, { type: 'playCard', seat, card: legal[0] });
      }
      const lastTrick = s.completedTricks[t];
      expect(lastTrick.index).toBe(t);
      expect(lastTrick.leader).toBe(expectedLeader);
      expect(lastTrick.plays).toHaveLength(4);
      if (t < 12) {
        expect(s.phase).toBe('trick_play');
        expect(s.currentTurn).toBe(lastTrick.winner);
        expect(s.trickIndex).toBe(t + 1);
      }
    }

    expect(s.phase).toBe('round_scoring');
    expect(s.completedTricks).toHaveLength(13);
    expect(s.tricksWon.reduce((a, b) => a + b, 0)).toBe(13);
    expect(s.completedRounds).toBe(1);
    expect(s.lastRoundBreakdown).not.toBeNull();
    expect(s.roundHistory).toHaveLength(1);
  });

  it('rejects null, undefined, and malformed card objects in playCard with EngineError(CARD_NOT_IN_HAND)', () => {
    const s = advanceToTrickPlay(1111);
    const badCards: unknown[] = [null, undefined, {}, { id: 123 }, 'spades-14'];

    for (const badCard of badCards) {
      expectEngineError(
        () => applyAction(s, { type: 'playCard', seat: s.currentTurn, card: badCard as Card }),
        'CARD_NOT_IN_HAND',
      );
    }
  });
});
