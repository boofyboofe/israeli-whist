import { describe, expect, it } from 'vitest';
import {
  SUIT_RANK,
  compareCards,
  createCard,
  createDeck,
  createGame,
  dealHands,
  nextSeat,
  prevSeat,
  shuffleDeck,
} from '../../src/engine';

describe('Deck, Card Identity, and Seeded PRNG', () => {
  it('creates a canonical 52-card deck with unique id and numericId 0..51', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);

    const ids = new Set(deck.map((c) => c.id));
    const numericIds = new Set(deck.map((c) => c.numericId));
    expect(ids.size).toBe(52);
    expect(numericIds.size).toBe(52);

    // Canonical boundaries
    expect(deck[0]).toEqual({ suit: 'clubs', rank: 2, id: 'clubs-2', numericId: 0 });
    expect(deck[12]).toEqual({ suit: 'clubs', rank: 14, id: 'clubs-14', numericId: 12 });
    expect(deck[13]).toEqual({ suit: 'diamonds', rank: 2, id: 'diamonds-2', numericId: 13 });
    expect(deck[26]).toEqual({ suit: 'hearts', rank: 2, id: 'hearts-2', numericId: 26 });
    expect(deck[39]).toEqual({ suit: 'spades', rank: 2, id: 'spades-2', numericId: 39 });
    expect(deck[51]).toEqual({ suit: 'spades', rank: 14, id: 'spades-14', numericId: 51 });
  });

  it('defines SUIT_RANK in canonical ascending hierarchy clubs < diamonds < hearts < spades', () => {
    expect(SUIT_RANK).toEqual({
      clubs: 0,
      diamonds: 1,
      hearts: 2,
      spades: 3,
    });
  });

  it('navigates seats clockwise and counter-clockwise', () => {
    expect(nextSeat(0)).toBe(1);
    expect(nextSeat(1)).toBe(2);
    expect(nextSeat(2)).toBe(3);
    expect(nextSeat(3)).toBe(0);

    expect(prevSeat(0)).toBe(3);
    expect(prevSeat(1)).toBe(0);
    expect(prevSeat(2)).toBe(1);
    expect(prevSeat(3)).toBe(2);
  });

  it('deals 4 disjoint sorted 13-card hands covering all 52 cards', () => {
    const { hands } = dealHands(42);
    expect(hands).toHaveLength(4);

    const seen = new Set<string>();
    for (const hand of hands) {
      expect(hand).toHaveLength(13);
      for (let i = 0; i < hand.length; i++) {
        seen.add(hand[i].id);
        if (i > 0) {
          expect(hand[i].numericId).toBeGreaterThan(hand[i - 1].numericId);
        }
      }
    }
    expect(seen.size).toBe(52);
  });

  it('is 100% deterministic for identical seeds and distinct for different seeds', () => {
    const g1 = createGame(undefined, 123456);
    const g2 = createGame(undefined, 123456);
    const g3 = createGame(undefined, 654321);

    expect(g1.hands).toEqual(g2.hands);
    expect(g1.rngState).toBe(g2.rngState);
    expect(g1.hands).not.toEqual(g3.hands);
  });

  it('shuffleDeck does not mutate the input array', () => {
    const original = createDeck();
    const snapshot = [...original];
    const { deck: shuffled } = shuffleDeck(original, 999);
    expect(original).toEqual(snapshot);
    expect(shuffled).toHaveLength(52);
    expect(shuffled).not.toEqual(original);
  });

  it('compares cards properly with trump and NT', () => {
    const aceHearts = createCard('hearts', 14);
    const twoSpades = createCard('spades', 2);
    const kingClubs = createCard('clubs', 13);

    // Trump beats higher lead suit
    expect(compareCards(twoSpades, aceHearts, 'hearts', 'spades')).toBeGreaterThan(0);
    expect(compareCards(aceHearts, twoSpades, 'hearts', 'spades')).toBeLessThan(0);

    // In NT, lead suit beats off-suit
    expect(compareCards(aceHearts, twoSpades, 'hearts', 'NT')).toBeGreaterThan(0);
    expect(compareCards(twoSpades, kingClubs, 'hearts', 'NT')).toBe(0);
  });
});
