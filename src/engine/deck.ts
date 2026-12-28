import { HAND_SIZE, RANKS, SUITS, SUIT_RANK } from './constants';
import type { Card, Rank, Seat, Suit, Trump } from './types';

export function nextSeat(seat: Seat): Seat {
  return ((seat + 1) % 4) as Seat;
}

export function prevSeat(seat: Seat): Seat {
  return ((seat + 3) % 4) as Seat;
}

export function createCard(suit: Suit, rank: Rank): Card {
  return {
    suit,
    rank,
    id: `${suit}-${rank}`,
    numericId: SUIT_RANK[suit] * 13 + (rank - 2),
  };
}

/** Creates a canonical 52-card deck ordered by numericId (0..51). */
export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push(createCard(suit, rank));
    }
  }
  return deck;
}

/** Pure functional Mulberry32 PRNG step. */
export function nextRng(state: number): { value: number; nextState: number } {
  const nextState = (state + 0x6d2b79f5) >>> 0;
  let t = nextState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState };
}

/** Pure Fisher-Yates shuffle driven by Mulberry32 PRNG state. */
export function shuffleDeck(
  deck: readonly Card[],
  rngState: number,
): { deck: Card[]; rngState: number } {
  const result = [...deck];
  let currentRng = rngState >>> 0;

  for (let i = result.length - 1; i >= 1; i--) {
    const step = nextRng(currentRng);
    currentRng = step.nextState;
    const j = Math.floor(step.value * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }

  return { deck: result, rngState: currentRng };
}

/** Returns a new hand array sorted canonically by numericId ascending. */
export function sortHand(hand: readonly Card[]): Card[] {
  return [...hand].sort((a, b) => a.numericId - b.numericId);
}

/** Deals 4 sorted 13-card hands from a freshly shuffled 52-card deck. */
export function dealHands(rngState: number): {
  hands: readonly [readonly Card[], readonly Card[], readonly Card[], readonly Card[]];
  rngState: number;
} {
  const { deck, rngState: nextRngState } = shuffleDeck(createDeck(), rngState);
  const hands: readonly [readonly Card[], readonly Card[], readonly Card[], readonly Card[]] = [
    sortHand(deck.slice(0, HAND_SIZE)),
    sortHand(deck.slice(HAND_SIZE, HAND_SIZE * 2)),
    sortHand(deck.slice(HAND_SIZE * 2, HAND_SIZE * 3)),
    sortHand(deck.slice(HAND_SIZE * 3, HAND_SIZE * 4)),
  ];
  return { hands, rngState: nextRngState };
}

/**
 * Compares two cards within a trick given the lead suit and trump.
 * Returns > 0 if `a` beats `b`, < 0 if `b` beats `a`, or 0 if neither beats the other.
 */
export function compareCards(a: Card, b: Card, leadSuit: Suit, trump: Trump): number {
  if (trump !== 'NT') {
    const aIsTrump = a.suit === trump;
    const bIsTrump = b.suit === trump;
    if (aIsTrump && !bIsTrump) return 1;
    if (!aIsTrump && bIsTrump) return -1;
    if (aIsTrump && bIsTrump) return a.rank - b.rank;
  }

  const aIsLead = a.suit === leadSuit;
  const bIsLead = b.suit === leadSuit;
  if (aIsLead && !bIsLead) return 1;
  if (!aIsLead && bIsLead) return -1;
  if (aIsLead && bIsLead) return a.rank - b.rank;

  return 0;
}
