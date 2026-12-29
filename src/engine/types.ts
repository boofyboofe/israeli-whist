export type Suit = 'spades' | 'hearts' | 'diamonds' | 'clubs';
export type Trump = Suit | 'NT';
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14; // 11=J, 12=Q, 13=K, 14=A
export type Seat = 0 | 1 | 2 | 3; // 0=South (Human), 1=West (AI), 2=North (AI), 3=East (AI) — clockwise
export type GameMode = 'up' | 'down';

export interface Card {
  readonly suit: Suit;
  readonly rank: Rank;
  readonly id: string; // Canonical e.g. "spades-14", "clubs-2"
  readonly numericId: number; // Canonical 0..51: suitIndex(clubs=0,diamonds=1,hearts=2,spades=3)*13 + (rank-2)
}

export interface GameSettings {
  readonly suitHierarchyEnabled: boolean; // default: false
  readonly frischEscalatingMin: boolean; // default: true
  readonly gameEndMode: 'rounds' | 'score'; // default: 'rounds'
  readonly targetRounds: number; // default: 10
  readonly targetScore: number; // default: 200
}

export type Phase =
  | 'setup'
  | 'bidding_opening'
  | 'frisch_passing'
  | 'bidding_contract'
  | 'trick_play'
  | 'round_scoring'
  | 'game_over';

export type BidAction =
  | { readonly type: 'pass'; readonly seat: Seat }
  | { readonly type: 'openBid'; readonly seat: Seat; readonly tricks: number; readonly trump: Trump }
  | { readonly type: 'keepTrump'; readonly seat: Seat; readonly tricks: number }
  | { readonly type: 'changeTrump'; readonly seat: Seat; readonly tricks: number; readonly trump: Trump };

export type GameAction =
  | BidAction
  | { readonly type: 'commitFrischPass'; readonly seat: Seat; readonly cards: readonly [Card, Card, Card] }
  | { readonly type: 'playCard'; readonly seat: Seat; readonly card: Card }
  | { readonly type: 'advanceRound' };

export interface BiddingHistoryEntry {
  readonly seat: Seat;
  readonly action: BidAction;
  readonly frischCount: number;
}

export interface TrickPlay {
  readonly seat: Seat;
  readonly card: Card;
}

export interface CompletedTrick {
  readonly index: number; // 0..12
  readonly leader: Seat;
  readonly plays: readonly TrickPlay[];
  readonly winner: Seat;
}

export interface RoundScoreBreakdown {
  readonly roundNumber: number;
  readonly isTiebreaker: boolean;
  readonly trump: Trump;
  readonly declarer: Seat;
  readonly gameMode: GameMode;
  readonly bids: readonly [number, number, number, number];
  readonly tricksWon: readonly [number, number, number, number];
  readonly deltas: readonly [number, number, number, number];
  readonly cumulativeScores: readonly [number, number, number, number];
}

/**
 * Public, non-secret match checkpoint used for P2P host migration (Option 1B).
 * Never contains hidden hands, Frisch passes, or PRNG internals.
 */
export interface MatchCheckpoint {
  readonly version: number;
  readonly phase: 'bidding_opening' | 'round_scoring' | 'game_over';
  readonly settings: GameSettings;
  readonly dealer: Seat;
  readonly roundNumber: number;
  readonly completedRounds: number;
  readonly isTiebreaker: boolean;
  readonly scores: readonly [number, number, number, number];
  readonly roundHistory: readonly RoundScoreBreakdown[];
  readonly lastRoundBreakdown: RoundScoreBreakdown | null;
  readonly winnerSeat: Seat | null;
}

/**
 * Strictly information-isolated view for a single player (Human UI or AI).
 * NEVER exposes opponents' hidden hands, unrevealed incoming Frisch cards, or PRNG internals.
 */
export interface PlayerView {
  readonly phase: Phase;
  readonly settings: GameSettings;
  readonly mySeat: Seat;
  readonly myHand: readonly Card[];
  readonly handCounts: readonly [number, number, number, number];
  readonly dealer: Seat;
  readonly currentTurn: Seat;
  readonly roundNumber: number;
  readonly completedRounds: number;
  readonly isTiebreaker: boolean;
  readonly frischCount: number; // 0..3
  readonly minBid: number; // 5..8
  readonly hasCommittedFrisch: readonly [boolean, boolean, boolean, boolean];
  readonly frischPassedByMe: readonly Card[]; // Legal memory of own 3 cards passed in latest Frisch
  readonly hasTrump: boolean;
  readonly currentTrump: Trump | null;
  readonly currentHighBid: number | null;
  readonly declarer: Seat | null;
  readonly bids: readonly [number | null, number | null, number | null, number | null];
  readonly openingPasses: number;
  readonly biddingHistory: readonly BiddingHistoryEntry[];
  readonly gameMode: GameMode | null;
  readonly trickIndex: number; // 0..12
  readonly currentTrick: readonly TrickPlay[];
  readonly completedTricks: readonly CompletedTrick[];
  readonly tricksWon: readonly [number, number, number, number];
  readonly scores: readonly [number, number, number, number];
  readonly roundHistory: readonly RoundScoreBreakdown[];
  readonly lastRoundBreakdown: RoundScoreBreakdown | null;
  readonly lastRoundCancelled: boolean;
  readonly winnerSeat: Seat | null;
}

/**
 * Full authoritative internal game state managed by the pure engine.
 */
export interface GameState {
  readonly phase: Phase;
  readonly settings: GameSettings;
  readonly dealer: Seat;
  readonly currentTurn: Seat;
  readonly roundNumber: number;
  readonly completedRounds: number;
  readonly isTiebreaker: boolean;
  readonly frischCount: number; // 0..3
  readonly minBid: number; // 5..8
  readonly hasTrump: boolean;
  readonly currentTrump: Trump | null;
  readonly currentHighBid: number | null;
  readonly declarer: Seat | null;
  readonly bids: readonly [number | null, number | null, number | null, number | null];
  readonly openingPasses: number;
  readonly biddingHistory: readonly BiddingHistoryEntry[];
  readonly gameMode: GameMode | null;
  readonly trickIndex: number; // 0..12
  readonly currentTrick: readonly TrickPlay[];
  readonly completedTricks: readonly CompletedTrick[];
  readonly tricksWon: readonly [number, number, number, number];
  readonly scores: readonly [number, number, number, number];
  readonly roundHistory: readonly RoundScoreBreakdown[];
  readonly lastRoundBreakdown: RoundScoreBreakdown | null;
  readonly lastRoundCancelled: boolean;
  readonly winnerSeat: Seat | null;

  // Strictly internal fields (never exposed in PlayerView)
  readonly hands: readonly [readonly Card[], readonly Card[], readonly Card[], readonly Card[]];
  readonly pendingFrischPasses: readonly [
    readonly [Card, Card, Card] | null,
    readonly [Card, Card, Card] | null,
    readonly [Card, Card, Card] | null,
    readonly [Card, Card, Card] | null,
  ];
  readonly lastFrischPassed: readonly [
    readonly Card[],
    readonly Card[],
    readonly Card[],
    readonly Card[],
  ];
  readonly seed: number;
  readonly rngState: number;
}

/** Shared structural slice accepted by pure bidding query helpers. */
export type BiddingStateLike = Pick<
  PlayerView,
  | 'phase'
  | 'settings'
  | 'currentTurn'
  | 'hasTrump'
  | 'minBid'
  | 'currentTrump'
  | 'currentHighBid'
  | 'bids'
>;

export type EngineErrorCode =
  | 'INVALID_SETTINGS'
  | 'WRONG_PHASE'
  | 'NOT_YOUR_TURN'
  | 'ILLEGAL_BID'
  | 'BID_ALREADY_SET'
  | 'RULE_OF_13_VIOLATION'
  | 'INVALID_FRISCH_PASS'
  | 'FRISCH_ALREADY_COMMITTED'
  | 'CARD_NOT_IN_HAND'
  | 'MUST_FOLLOW_SUIT'
  | 'INVALID_STATE';

export class EngineError extends Error {
  public readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
