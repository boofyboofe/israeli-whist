import type { Rank, Seat, Suit, Trump } from '../../engine';

export const SEAT_NAMES: Record<Seat, string> = {
  0: 'דרום (את/ה)',
  1: 'מערב',
  2: 'צפון',
  3: 'מזרח',
};

/** Maps a logical game seat to a visual table slot (0=bottom/self, 1=left, 2=top, 3=right). */
export function getVisualSlot(seat: Seat, mySeat: Seat): Seat {
  return ((seat - mySeat + 4) % 4) as Seat;
}

/** Inverse of getVisualSlot: returns the logical game seat rendered at a visual slot. */
export function getSeatAtVisualSlot(slot: Seat, mySeat: Seat): Seat {
  return ((mySeat + slot) % 4) as Seat;
}

export const SUIT_SYMBOLS: Record<Suit, string> = {
  spades: '♠',
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
};

export const TRUMP_SYMBOLS: Record<Trump, string> = {
  spades: '♠',
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
  NT: 'NT',
};

export const TRUMP_NAMES_HE: Record<Trump, string> = {
  spades: 'עלה',
  hearts: 'לב',
  diamonds: 'יהלום',
  clubs: 'תלתן',
  NT: 'ללא שליט',
};

export const TRUMP_ORDER: readonly Trump[] = [
  'clubs',
  'diamonds',
  'hearts',
  'spades',
  'NT',
];

export function formatRank(rank: Rank): string {
  switch (rank) {
    case 11:
      return 'J';
    case 12:
      return 'Q';
    case 13:
      return 'K';
    case 14:
      return 'A';
    default:
      return String(rank);
  }
}

export function getSuitColor(suit: Suit, fourColorDeck: boolean): string {
  switch (suit) {
    case 'spades':
      return '#1c222e';
    case 'hearts':
      return '#e63946';
    case 'diamonds':
      return fourColorDeck ? '#0077cc' : '#e63946';
    case 'clubs':
      return fourColorDeck ? '#15803d' : '#1c222e';
  }
}

export function getTrumpColor(trump: Trump, fourColorDeck: boolean): string {
  if (trump === 'NT') {
    return '#9b5de5';
  }
  return getSuitColor(trump, fourColorDeck);
}

export interface UrlParams {
  seed: number | undefined;
  fast: boolean;
  room: string | null;
}

export function parseUrlParams(search: string = typeof window !== 'undefined' ? window.location.search : ''): UrlParams {
  const params = new URLSearchParams(search);
  const rawSeed = params.get('seed');
  let seed: number | undefined;
  if (rawSeed !== null && rawSeed.trim() !== '') {
    const parsed = Number(rawSeed);
    if (Number.isInteger(parsed)) {
      seed = parsed;
    }
  }
  const fast = params.get('fast') === '1' || params.get('fast') === 'true';
  const rawRoom = params.get('room');
  const room = rawRoom && rawRoom.trim() !== '' ? rawRoom.trim().toUpperCase() : null;
  return { seed, fast, room };
}
