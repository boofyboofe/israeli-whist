import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SUIT_RANK,
  createCard,
  sortHand,
  type Card,
  type CompletedTrick,
  type GameMode,
  type GameSettings,
  type Phase,
  type PlayerView,
  type Rank,
  type Seat,
  type Suit,
  type TrickPlay,
  type Trump,
} from '../../src/engine';
import { chooseBid, chooseCard, chooseFrischPass } from '../../src/ai';
import { buildExactKnowledge } from '../../src/ai/knowledge';

function c(suit: Suit, rank: Rank): Card {
  return createCard(suit, rank);
}

interface SyntheticViewOptions {
  phase: Phase;
  mySeat?: Seat;
  myHand: readonly Card[];
  handCounts?: readonly [number, number, number, number];
  dealer?: Seat;
  currentTurn?: Seat;
  settings?: Partial<GameSettings>;
  frischCount?: number;
  minBid?: number;
  frischPassedByMe?: readonly Card[];
  hasTrump?: boolean;
  currentTrump?: Trump | null;
  currentHighBid?: number | null;
  declarer?: Seat | null;
  bids?: readonly [number | null, number | null, number | null, number | null];
  openingPasses?: number;
  gameMode?: GameMode | null;
  trickIndex?: number;
  currentTrick?: readonly TrickPlay[];
  completedTricks?: readonly CompletedTrick[];
  tricksWon?: readonly [number, number, number, number];
  scores?: readonly [number, number, number, number];
}

function makeView(opts: SyntheticViewOptions): PlayerView {
  const mySeat = opts.mySeat ?? 0;
  const hand = sortHand(opts.myHand);
  const defaultCount = hand.length;
  const handCounts = opts.handCounts ?? [
    defaultCount,
    defaultCount,
    defaultCount,
    defaultCount,
  ];
  return {
    phase: opts.phase,
    settings: { ...DEFAULT_SETTINGS, ...opts.settings },
    mySeat,
    myHand: hand,
    handCounts,
    dealer: opts.dealer ?? 3,
    currentTurn: opts.currentTurn ?? mySeat,
    roundNumber: 1,
    completedRounds: 0,
    isTiebreaker: false,
    frischCount: opts.frischCount ?? 0,
    minBid: opts.minBid ?? 5,
    hasCommittedFrisch: [false, false, false, false],
    frischPassedByMe: opts.frischPassedByMe ?? [],
    hasTrump: opts.hasTrump ?? false,
    currentTrump: opts.currentTrump ?? null,
    currentHighBid: opts.currentHighBid ?? null,
    declarer: opts.declarer ?? null,
    bids: opts.bids ?? [null, null, null, null],
    openingPasses: opts.openingPasses ?? 0,
    biddingHistory: [],
    gameMode: opts.gameMode ?? null,
    trickIndex: opts.trickIndex ?? (opts.completedTricks?.length ?? 0),
    currentTrick: opts.currentTrick ?? [],
    completedTricks: opts.completedTricks ?? [],
    tricksWon: opts.tricksWon ?? [0, 0, 0, 0],
    scores: opts.scores ?? [0, 0, 0, 0],
    roundHistory: [],
    lastRoundBreakdown: null,
    lastRoundCancelled: false,
    winnerSeat: null,
  };
}

/** Build N dummy completed tricks consuming specific cards so knowledge & remainingTricks stay exact. */
function makeCompletedTricksFromCards(
  tricks: readonly {
    leader: Seat;
    winner: Seat;
    cards: readonly [Card, Card, Card, Card];
  }[],
): CompletedTrick[] {
  return tricks.map((t, index) => ({
    index,
    leader: t.leader,
    winner: t.winner,
    plays: [0, 1, 2, 3].map((offset) => ({
      seat: ((t.leader + offset) % 4) as Seat,
      card: t.cards[offset],
    })),
  }));
}

describe('AI Whist Rationality Puzzle Suite', () => {
  describe('Frisch 3-Card Passing (Exhaustive 286-Subset)', () => {
    it('passes the 3 dangerous high honors from a low 0-bid hand', () => {
      const hand = [
        c('spades', 14),
        c('hearts', 13),
        c('diamonds', 12),
        c('clubs', 2),
        c('clubs', 3),
        c('clubs', 4),
        c('diamonds', 2),
        c('diamonds', 3),
        c('hearts', 2),
        c('hearts', 4),
        c('spades', 2),
        c('spades', 3),
        c('spades', 5),
      ];
      const view = makeView({ phase: 'frisch_passing', myHand: hand });
      const passed = chooseFrischPass(view);
      const passedIds = new Set(passed.map((card) => card.id));

      expect(passedIds.has('spades-14')).toBe(true);
      expect(passedIds.has('hearts-13')).toBe(true);
      expect(passedIds.has('diamonds-12')).toBe(true);
    });

    it('creates a void in a weak 3-card side suit when holding a strong trump hand', () => {
      const hand = [
        // Strong 6-card spade suit
        c('spades', 14),
        c('spades', 13),
        c('spades', 12),
        c('spades', 11),
        c('spades', 10),
        c('spades', 9),
        // Strong side Aces & protected King
        c('hearts', 14),
        c('hearts', 13),
        c('diamonds', 14),
        c('diamonds', 2),
        // Weak 3-card club suit to shed for a void
        c('clubs', 2),
        c('clubs', 4),
        c('clubs', 5),
      ];
      const view = makeView({ phase: 'frisch_passing', myHand: hand });
      const passed = chooseFrischPass(view);
      // Should keep all 6 spades and all side Aces/Kings, and shed the weak clubs (or weak side cards)
      const keptSpades = hand.filter(
        (h) => h.suit === 'spades' && !passed.some((p) => p.id === h.id),
      );
      expect(keptSpades).toHaveLength(6);
      expect(passed.some((p) => p.rank === 14)).toBe(false);
      expect(passed.some((p) => p.rank === 13)).toBe(false);
      // Specifically sheds all 3 clubs to create a club void
      expect(passed.every((p) => p.suit === 'clubs')).toBe(true);
    });
  });

  describe('Unified Bidding EV Engine', () => {
    it('opens spades with a dominant 7-spade hand', () => {
      const hand = [
        c('spades', 14),
        c('spades', 13),
        c('spades', 12),
        c('spades', 11),
        c('spades', 10),
        c('spades', 9),
        c('spades', 8),
        c('hearts', 14),
        c('hearts', 13),
        c('diamonds', 14),
        c('clubs', 2),
        c('clubs', 3),
        c('clubs', 4),
      ];
      const view = makeView({ phase: 'bidding_opening', myHand: hand });
      const action = chooseBid(view);
      expect(action.type).toBe('openBid');
      if (action.type === 'openBid') {
        expect(action.trump).toBe('spades');
        expect(action.tricks).toBeGreaterThanOrEqual(7);
      }
    });

    it('passes in opening phase with a flat weak hand', () => {
      const hand = [
        c('spades', 10),
        c('spades', 7),
        c('spades', 3),
        c('hearts', 9),
        c('hearts', 6),
        c('hearts', 2),
        c('diamonds', 11),
        c('diamonds', 8),
        c('diamonds', 4),
        c('clubs', 10),
        c('clubs', 6),
        c('clubs', 5),
        c('clubs', 2),
      ];
      const view = makeView({ phase: 'bidding_opening', myHand: hand });
      const action = chooseBid(view);
      expect(action).toEqual({ type: 'pass', seat: 0 });
    });

    it('bids 0 in keepTrump with an ultra-low hand in a Down game', () => {
      const hand = [
        c('spades', 2),
        c('spades', 3),
        c('spades', 5),
        c('hearts', 2),
        c('hearts', 4),
        c('hearts', 6),
        c('diamonds', 2),
        c('diamonds', 3),
        c('diamonds', 4),
        c('diamonds', 5),
        c('clubs', 2),
        c('clubs', 3),
        c('clubs', 5),
      ];
      const view = makeView({
        phase: 'bidding_contract',
        myHand: hand,
        hasTrump: true,
        currentTrump: 'spades',
        currentHighBid: 5,
        declarer: 1,
        bids: [null, 5, 3, 2], // sum = 10 -> bid 0 makes sum 10 (Down, +50!)
      });
      const action = chooseBid(view);
      expect(action).toEqual({ type: 'keepTrump', seat: 0, tricks: 0 });
    });

    it('overrides 7♥ with NT (same level or higher) even when suitHierarchyEnabled is false', () => {
      const hand = [
        c('spades', 14),
        c('spades', 13),
        c('spades', 12),
        c('diamonds', 14),
        c('diamonds', 13),
        c('diamonds', 12),
        c('clubs', 14),
        c('clubs', 13),
        c('clubs', 12),
        c('hearts', 14),
        c('hearts', 13),
        c('hearts', 2),
        c('clubs', 2),
      ];
      const view = makeView({
        phase: 'bidding_contract',
        myHand: hand,
        settings: { suitHierarchyEnabled: false },
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 7,
        declarer: 1,
        bids: [null, 7, null, null],
      });
      const action = chooseBid(view);
      expect(action.type).toBe('changeTrump');
      if (action.type === 'changeTrump') {
        expect(action.trump).toBe('NT');
        expect(action.tricks).toBeGreaterThanOrEqual(7);
      }
    });

    it('strictly obeys Rule of 13 on 4th bidder keepTrump and picks a legal neighbor', () => {
      // Hand naturally worth ~3 tricks under hearts
      const hand = [
        c('hearts', 14),
        c('hearts', 13),
        c('hearts', 4),
        c('spades', 14),
        c('spades', 5),
        c('spades', 3),
        c('diamonds', 9),
        c('diamonds', 6),
        c('diamonds', 2),
        c('clubs', 8),
        c('clubs', 6),
        c('clubs', 4),
        c('clubs', 2),
      ];
      const view = makeView({
        phase: 'bidding_contract',
        myHand: hand,
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 5,
        declarer: 1,
        bids: [null, 5, 3, 2], // sum = 10 -> tricks = 3 is FORBIDDEN by Rule of 13
      });
      const action = chooseBid(view);
      expect(action.type).toBe('keepTrump');
      if (action.type === 'keepTrump') {
        expect(action.tricks).not.toBe(3);
        expect([2, 4]).toContain(action.tricks);
      }
    });
  });

  describe('Contract-Aware Trick Play (4 Modes + 0-Bid Bust Reversal)', () => {
    it('0-bidder ducks under led card (A♠, 4♠ vs 10♠ -> plays 4♠)', () => {
      const hand = [
        c('spades', 14),
        c('spades', 4),
        c('hearts', 3),
        c('hearts', 5),
        c('diamonds', 2),
        c('diamonds', 6),
        c('clubs', 2),
        c('clubs', 4),
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: hand,
        handCounts: [8, 7, 7, 7],
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 6,
        declarer: 1,
        bids: [0, 6, 3, 2],
        gameMode: 'down',
        tricksWon: [0, 3, 1, 1],
        completedTricks: new Array(5).fill(null).map((_, idx) => ({
          index: idx,
          leader: 1 as Seat,
          winner: 1 as Seat,
          plays: [],
        })),
        currentTrick: [
          { seat: 1, card: c('spades', 10) },
          { seat: 2, card: c('spades', 7) },
          { seat: 3, card: c('spades', 8) },
        ],
      });

      const card = chooseCard(view);
      expect(card.id).toBe('spades-4');
    });

    it('0-bidder sloughs dangerous singleton A♠ when void in led suit and NEVER ruffs', () => {
      const hand = [
        c('spades', 14), // Dangerous singleton Ace!
        c('hearts', 5), // Trump — must NOT ruff!
        c('diamonds', 3),
        c('diamonds', 4),
        c('diamonds', 6),
        c('diamonds', 7),
        c('diamonds', 8),
        c('diamonds', 9),
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: hand,
        handCounts: [8, 7, 7, 7],
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 6,
        declarer: 1,
        bids: [0, 6, 3, 2],
        gameMode: 'down',
        tricksWon: [0, 3, 1, 1],
        completedTricks: new Array(5).fill(null).map((_, idx) => ({
          index: idx,
          leader: 1 as Seat,
          winner: 1 as Seat,
          plays: [],
        })),
        currentTrick: [
          { seat: 1, card: c('clubs', 12) },
          { seat: 2, card: c('clubs', 10) },
          { seat: 3, card: c('clubs', 9) },
        ],
      });

      const card = chooseCard(view);
      expect(card.suit).not.toBe('hearts');
      expect(card.id).toBe('spades-14');
    });

    it('busted 0-bidder (tricksWon >= 1) enters SALVAGE_SEEKING and wins with A♠ over K♠ (+10 salvage)', () => {
      const hand = [
        c('spades', 14),
        c('spades', 4),
        c('hearts', 3),
        c('hearts', 5),
        c('diamonds', 2),
        c('diamonds', 6),
        c('clubs', 2),
        c('clubs', 4),
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: hand,
        handCounts: [8, 7, 7, 7],
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 6,
        declarer: 1,
        bids: [0, 6, 3, 2],
        gameMode: 'down',
        tricksWon: [1, 2, 1, 1], // Already busted 0-bid! Every extra trick = +10!
        completedTricks: new Array(5).fill(null).map((_, idx) => ({
          index: idx,
          leader: 1 as Seat,
          winner: 1 as Seat,
          plays: [],
        })),
        currentTrick: [
          { seat: 1, card: c('spades', 13) },
          { seat: 2, card: c('spades', 7) },
          { seat: 3, card: c('spades', 8) },
        ],
      });

      const card = chooseCard(view);
      expect(card.id).toBe('spades-14');
    });

    it('contract-met player (bid=3, tricksWon=3) ducks under led 10♣ instead of overtaking with A♣', () => {
      const hand = [
        c('clubs', 14),
        c('clubs', 5),
        c('spades', 3),
        c('spades', 6),
        c('diamonds', 2),
        c('diamonds', 4),
        c('hearts', 2),
        c('hearts', 3),
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: hand,
        handCounts: [8, 7, 7, 7],
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 5,
        declarer: 1,
        bids: [3, 5, 2, 2],
        gameMode: 'down',
        tricksWon: [3, 2, 0, 0], // Already met bid=3!
        completedTricks: new Array(5).fill(null).map((_, idx) => ({
          index: idx,
          leader: 1 as Seat,
          winner: 1 as Seat,
          plays: [],
        })),
        currentTrick: [
          { seat: 1, card: c('clubs', 10) },
          { seat: 2, card: c('clubs', 7) },
          { seat: 3, card: c('clubs', 8) },
        ],
      });

      const card = chooseCard(view);
      expect(card.id).toBe('clubs-5');
    });

    it('4th-seat SEEKING player wins with cheapest winning card (A♣, K♣, 8♣ vs 7♣ -> plays 8♣)', () => {
      const hand = [
        c('clubs', 14),
        c('clubs', 13),
        c('clubs', 8),
        c('spades', 14),
        c('spades', 2),
        c('diamonds', 3),
        c('diamonds', 4),
        c('hearts', 2),
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: hand,
        handCounts: [8, 7, 7, 7],
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 5,
        declarer: 0,
        bids: [5, 3, 2, 2],
        gameMode: 'down',
        tricksWon: [1, 2, 1, 1], // Needs 4 more tricks -> save A♣, K♣!
        completedTricks: new Array(5).fill(null).map((_, idx) => ({
          index: idx,
          leader: 1 as Seat,
          winner: 1 as Seat,
          plays: [],
        })),
        currentTrick: [
          { seat: 1, card: c('clubs', 7) },
          { seat: 2, card: c('clubs', 5) },
          { seat: 3, card: c('clubs', 6) },
        ],
      });

      const card = chooseCard(view);
      expect(card.id).toBe('clubs-8');
    });

    it('SEEKING player void in led suit over-ruffs instead of under-ruffing', () => {
      const hand = [
        c('hearts', 9), // Over-ruffs 5♥
        c('hearts', 3), // Under-ruffs 5♥ (bad!)
        c('diamonds', 2),
        c('diamonds', 4),
        c('spades', 14),
        c('spades', 6),
        c('spades', 7),
        c('spades', 8),
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: hand,
        handCounts: [8, 7, 7, 7],
        hasTrump: true,
        currentTrump: 'hearts',
        currentHighBid: 5,
        declarer: 0,
        bids: [5, 3, 2, 2],
        gameMode: 'down',
        tricksWon: [1, 2, 1, 1], // Needs 4 more tricks
        completedTricks: new Array(5).fill(null).map((_, idx) => ({
          index: idx,
          leader: 1 as Seat,
          winner: 1 as Seat,
          plays: [],
        })),
        currentTrick: [
          { seat: 1, card: c('clubs', 14) },
          { seat: 2, card: c('hearts', 5) }, // Ruffed with 5♥
          { seat: 3, card: c('clubs', 4) },
        ],
      });

      const card = chooseCard(view);
      expect(card.id).toBe('hearts-9');
    });
  });

  describe('Exact MaxN Endgame Solver (<= 5 tricks) & Knowledge Deduction', () => {
    it('solves an exact 2-trick endgame where busted 0-bidder maximizes salvage tricks', () => {
      // 11 completed tricks -> remainingTricks = 2 -> exact MaxN solver
      // Build 11 valid dummy tricks using cards not in the final 8 cards
      const usedCards = new Set<string>([
        'spades-14',
        'spades-2',
        'spades-13',
        'spades-3',
        'spades-12',
        'spades-4',
        'spades-11',
        'spades-5',
      ]);
      const deckRemainder: Card[] = [];
      for (const s of ['clubs', 'diamonds', 'hearts', 'spades'] as Suit[]) {
        for (let r = 2; r <= 14; r++) {
          const card = c(s, r as Rank);
          if (!usedCards.has(card.id)) deckRemainder.push(card);
        }
      }
      const completed = makeCompletedTricksFromCards(
        Array.from({ length: 11 }, (_, i) => ({
          leader: 0 as Seat,
          winner: (i % 4) as Seat,
          cards: [
            deckRemainder[i * 4],
            deckRemainder[i * 4 + 1],
            deckRemainder[i * 4 + 2],
            deckRemainder[i * 4 + 3],
          ] as [Card, Card, Card, Card],
        })),
      );

      // Seat 0 is busted 0-bidder (tricksWon=1) holding A♠ and 2♠ in 4th seat
      // Seat 1 led K♠, Seat 2 played Q♠, Seat 3 played J♠ -> Seat 0 MUST win with A♠ for +10!
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: [c('spades', 14), c('spades', 2)],
        handCounts: [2, 1, 1, 1],
        hasTrump: true,
        currentTrump: 'NT',
        currentHighBid: 7,
        declarer: 1,
        bids: [0, 7, 2, 2],
        gameMode: 'down',
        tricksWon: [1, 6, 2, 2],
        completedTricks: completed,
        currentTrick: [
          { seat: 1, card: c('spades', 13) },
          { seat: 2, card: c('spades', 12) },
          { seat: 3, card: c('spades', 11) },
        ],
      });

      const card = chooseCard(view);
      expect(card.id).toBe('spades-14');
    });

    it('tracks voids from both completedTricks and currentTrick and remembers own Frisch pass', () => {
      const completed: CompletedTrick[] = [
        {
          index: 0,
          leader: 0,
          winner: 0,
          plays: [
            { seat: 0, card: c('clubs', 14) },
            { seat: 1, card: c('diamonds', 2) }, // Seat 1 void in clubs!
            { seat: 2, card: c('clubs', 3) },
            { seat: 3, card: c('clubs', 4) },
          ],
        },
      ];
      const view = makeView({
        phase: 'trick_play',
        mySeat: 0,
        myHand: [
          c('spades', 14),
          c('spades', 13),
          c('hearts', 14),
          c('hearts', 13),
          c('diamonds', 14),
          c('diamonds', 13),
          c('clubs', 13),
          c('clubs', 12),
          c('clubs', 11),
          c('clubs', 10),
          c('clubs', 9),
          c('clubs', 8),
        ],
        handCounts: [12, 11, 11, 11],
        hasTrump: true,
        currentTrump: 'spades',
        currentHighBid: 5,
        declarer: 0,
        bids: [5, 3, 2, 2],
        gameMode: 'down',
        frischCount: 1,
        frischPassedByMe: [c('hearts', 2), c('hearts', 3), c('diamonds', 2)],
        completedTricks: completed,
        currentTrick: [
          { seat: 1, card: c('hearts', 10) },
          { seat: 2, card: c('spades', 2) }, // Seat 2 void in hearts!
        ],
      });

      const k = buildExactKnowledge(view);
      expect(k.knownVoids[1][SUIT_RANK.clubs]).toBe(true);
      expect(k.knownVoids[2][SUIT_RANK.hearts]).toBe(true);
      // hearts-2 and hearts-3 were passed to seat 1 (left neighbor) and not played -> known in seat 1
      // diamonds-2 was already played -> NOT in seat 1's knownCardsHeld
      expect(
        (k.knownCardsHeld[1][SUIT_RANK.hearts] & (1 << (2 - 2))) !== 0,
      ).toBe(true);
      expect(
        (k.knownCardsHeld[1][SUIT_RANK.hearts] & (1 << (3 - 2))) !== 0,
      ).toBe(true);
      expect(
        (k.knownCardsHeld[1][SUIT_RANK.diamonds] & (1 << (2 - 2))) !== 0,
      ).toBe(false);
    });
  });
});
