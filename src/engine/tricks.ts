import { TRICKS_PER_ROUND } from './constants';
import { compareCards, nextSeat } from './deck';
import { buildRoundBreakdown } from './scoring';
import {
  EngineError,
  type Card,
  type CompletedTrick,
  type GameState,
  type Seat,
  type Suit,
  type TrickPlay,
  type Trump,
} from './types';

/**
 * Returns all legal cards from `hand` given the trick's `leadSuit` (or `null` if leading).
 */
export function getLegalCards(hand: readonly Card[], leadSuit: Suit | null): Card[] {
  if (leadSuit === null) {
    return [...hand];
  }
  const following = hand.filter((card) => card.suit === leadSuit);
  return following.length > 0 ? following : [...hand];
}

/**
 * Determines the winning seat of a trick given its plays (first play establishes lead suit) and trump.
 */
export function resolveTrickWinner(plays: readonly TrickPlay[], trump: Trump): Seat {
  if (plays.length === 0) {
    throw new EngineError('INVALID_STATE', 'Cannot resolve winner of an empty trick');
  }

  const leadSuit = plays[0].card.suit;
  let winningPlay = plays[0];

  for (let i = 1; i < plays.length; i++) {
    if (compareCards(plays[i].card, winningPlay.card, leadSuit, trump) > 0) {
      winningPlay = plays[i];
    }
  }

  return winningPlay.seat;
}

export function applyPlayCard(state: GameState, seat: Seat, card: Card): GameState {
  if (state.currentTrump === null) {
    throw new EngineError('INVALID_STATE', 'Cannot play a card without an established trump');
  }

  if (!card || typeof card !== 'object' || typeof card.id !== 'string') {
    throw new EngineError('CARD_NOT_IN_HAND', `Invalid card object for seat ${seat}`);
  }

  const hand = state.hands[seat];
  const cardIndex = hand.findIndex(
    (c) => c.id === card.id && c.suit === card.suit && c.rank === card.rank,
  );
  if (cardIndex === -1) {
    throw new EngineError('CARD_NOT_IN_HAND', `Card ${card.id} is not in seat ${seat}'s hand`);
  }

  const canonicalCard = hand[cardIndex];
  if (state.currentTrick.length > 0) {
    const leadSuit = state.currentTrick[0].card.suit;
    if (canonicalCard.suit !== leadSuit && hand.some((c) => c.suit === leadSuit)) {
      throw new EngineError(
        'MUST_FOLLOW_SUIT',
        `Seat ${seat} must follow lead suit ${leadSuit}`,
      );
    }
  }

  const nextSeatHand = [...hand.slice(0, cardIndex), ...hand.slice(cardIndex + 1)];
  const nextHands: [readonly Card[], readonly Card[], readonly Card[], readonly Card[]] = [
    state.hands[0],
    state.hands[1],
    state.hands[2],
    state.hands[3],
  ];
  nextHands[seat] = nextSeatHand;

  const nextCurrentTrick: TrickPlay[] = [
    ...state.currentTrick,
    { seat, card: canonicalCard },
  ];

  if (nextCurrentTrick.length < 4) {
    return {
      ...state,
      hands: nextHands,
      currentTrick: nextCurrentTrick,
      currentTurn: nextSeat(seat),
    };
  }

  // Trick complete (4 cards played)
  const winner = resolveTrickWinner(nextCurrentTrick, state.currentTrump);
  const completedTrick: CompletedTrick = {
    index: state.trickIndex,
    leader: nextCurrentTrick[0].seat,
    plays: nextCurrentTrick,
    winner,
  };
  const nextCompletedTricks = [...state.completedTricks, completedTrick];

  const nextTricksWon: [number, number, number, number] = [
    state.tricksWon[0],
    state.tricksWon[1],
    state.tricksWon[2],
    state.tricksWon[3],
  ];
  nextTricksWon[winner] += 1;

  if (nextCompletedTricks.length < TRICKS_PER_ROUND) {
    return {
      ...state,
      hands: nextHands,
      currentTrick: [],
      completedTricks: nextCompletedTricks,
      tricksWon: nextTricksWon,
      trickIndex: state.trickIndex + 1,
      currentTurn: winner,
    };
  }

  // Trick 13 complete -> transition to round_scoring
  const breakdown = buildRoundBreakdown(state, nextTricksWon);
  return {
    ...state,
    phase: 'round_scoring',
    hands: nextHands,
    currentTrick: [],
    completedTricks: nextCompletedTricks,
    tricksWon: nextTricksWon,
    completedRounds: state.completedRounds + 1,
    scores: breakdown.cumulativeScores,
    roundHistory: [...state.roundHistory, breakdown],
    lastRoundBreakdown: breakdown,
    currentTurn: winner,
  };
}
