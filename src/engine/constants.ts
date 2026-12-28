import type { GameSettings, Rank, Seat, Suit, Trump } from './types';

export const DEFAULT_SETTINGS: GameSettings = {
  suitHierarchyEnabled: false,
  frischEscalatingMin: true,
  gameEndMode: 'rounds',
  targetRounds: 10,
  targetScore: 200,
};

/** Ascending suit hierarchy order: clubs(0) < diamonds(1) < hearts(2) < spades(3). */
export const SUIT_RANK: Record<Suit, number> = {
  clubs: 0,
  diamonds: 1,
  hearts: 2,
  spades: 3,
};

export const SUITS: readonly Suit[] = ['clubs', 'diamonds', 'hearts', 'spades'];
export const TRUMPS: readonly Trump[] = ['clubs', 'diamonds', 'hearts', 'spades', 'NT'];
export const RANKS: readonly Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
export const SEATS: readonly Seat[] = [0, 1, 2, 3];

export const MIN_SUIT_BID = 5;
export const MIN_NT_BID = 7;
export const MAX_FRISCH_ROUNDS = 3;
export const HAND_SIZE = 13;
export const TRICKS_PER_ROUND = 13;
export const FRISCH_PASS_COUNT = 3;
