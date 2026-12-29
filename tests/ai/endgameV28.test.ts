import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SUIT_RANK,
  createCard,
  getLegalCards,
  sortHand,
  type Card,
  type PlayerView,
  type Rank,
  type Suit,
  type Trump,
} from '../../src/engine';
import { DEFAULT_AI_CONFIG } from '../../src/ai/config';
import {
  compareExactWorldUtilities,
  computeCanonicalZobristHash,
  solveEndgame,
} from '../../src/ai/endgameSolver';
import { buildExactKnowledge } from '../../src/ai/knowledge';
import type { CanonicalWorld } from '../../src/ai/types';

function c(suit: Suit, rank: Rank): Card {
  return createCard(suit, rank);
}

function handsFromArrays(cardsBySeat: readonly (readonly Card[])[]): Int32Array {
  const hands = new Int32Array(16);
  for (let p = 0; p < 4; p++) {
    for (const card of cardsBySeat[p]) {
      hands[p * 4 + SUIT_RANK[card.suit]] |= 1 << (card.rank - 2);
    }
  }
  return hands;
}

function makeEndgameView(params: {
  readonly myHand: readonly Card[];
  readonly trump: Trump;
  readonly bids: readonly [number, number, number, number];
  readonly tricksWon: readonly [number, number, number, number];
  readonly currentTrick?: readonly { seat: 0 | 1 | 2 | 3; card: Card }[];
  readonly declarer?: 0 | 1 | 2 | 3;
  readonly mySeat?: 0 | 1 | 2 | 3;
  readonly gameMode?: 'up' | 'down';
  readonly completedCount: number;
}): PlayerView {
  const mySeat = params.mySeat ?? 0;
  const currentTrick = params.currentTrick ?? [];
  const handCounts: [number, number, number, number] = [
    13 - params.completedCount,
    13 - params.completedCount,
    13 - params.completedCount,
    13 - params.completedCount,
  ];
  for (const play of currentTrick) {
    handCounts[play.seat]--;
  }
  // Build placeholder completedTricks array of exact length (unused cards outside hands)
  const completedTricks = Array.from({ length: params.completedCount }, (_, i) => ({
    index: i,
    leader: 0 as const,
    winner: 0 as const,
    plays: [],
  }));
  return {
    phase: 'trick_play',
    settings: { ...DEFAULT_SETTINGS },
    mySeat,
    myHand: sortHand(params.myHand),
    handCounts,
    dealer: 3,
    currentTurn: mySeat,
    roundNumber: 1,
    completedRounds: 0,
    isTiebreaker: false,
    frischCount: 0,
    minBid: 5,
    hasCommittedFrisch: [false, false, false, false],
    frischPassedByMe: [],
    hasTrump: true,
    currentTrump: params.trump,
    currentHighBid: Math.max(...params.bids),
    declarer: params.declarer ?? 0,
    bids: [...params.bids],
    openingPasses: 0,
    biddingHistory: [],
    gameMode: params.gameMode ?? 'down',
    trickIndex: params.completedCount,
    currentTrick: [...currentTrick],
    completedTricks,
    tricksWon: [...params.tricksWon],
    scores: [0, 0, 0, 0],
    roundHistory: [],
    lastRoundBreakdown: null,
    lastRoundCancelled: false,
    winnerSeat: null,
  };
}

describe('v28 Zero-Alloc Iterative Deepening MaxN & Canonical Zobrist TT', () => {
  it('hashes canonically identical relative suit holdings equally and distinguishes different states', () => {
    const won = new Int32Array([2, 3, 2, 2]);
    // Gap-invariant: (2, 7, A) vs (3, 9, K) in spades with same ownership
    const hA = handsFromArrays([
      [c('spades', 2), c('hearts', 10)],
      [c('spades', 7), c('hearts', 4)],
      [c('spades', 14), c('diamonds', 8)],
      [c('clubs', 5), c('diamonds', 12)],
    ]);
    const hB = handsFromArrays([
      [c('spades', 3), c('hearts', 13)],
      [c('spades', 9), c('hearts', 2)],
      [c('spades', 13), c('diamonds', 5)],
      [c('clubs', 11), c('diamonds', 14)],
    ]);
    expect(computeCanonicalZobristHash(hA, 0, won)).toBe(
      computeCanonicalZobristHash(hB, 0, won),
    );

    // Different lead seat -> different hash
    expect(computeCanonicalZobristHash(hA, 1, won)).not.toBe(
      computeCanonicalZobristHash(hA, 0, won),
    );

    // Different tricksWon -> different hash
    expect(
      computeCanonicalZobristHash(hA, 0, new Int32Array([3, 2, 2, 2])),
    ).not.toBe(computeCanonicalZobristHash(hA, 0, won));

    // Swapped ownership of two ranks in the same suit -> different hash
    const hSwapped = handsFromArrays([
      [c('spades', 7), c('hearts', 10)],
      [c('spades', 2), c('hearts', 4)],
      [c('spades', 14), c('diamonds', 8)],
      [c('clubs', 5), c('diamonds', 12)],
    ]);
    expect(computeCanonicalZobristHash(hSwapped, 0, won)).not.toBe(
      computeCanonicalZobristHash(hA, 0, won),
    );
  });

  it('matches legacy maxN utilities exactly on 2-, 3-, and 4-trick positions (suit, NT, mid-trick, 0-bid)', () => {
    const cases: Parameters<typeof compareExactWorldUtilities>[0][] = [
      // 2-trick suit lead
      {
        hands: handsFromArrays([
          [c('spades', 14), c('hearts', 3)],
          [c('spades', 10), c('hearts', 12)],
          [c('diamonds', 8), c('clubs', 4)],
          [c('spades', 5), c('hearts', 14)],
        ]),
        tricksWon: new Int32Array([4, 3, 2, 2]),
        remainingTricks: 2,
        leadSeat: 0,
        trickPos: 0,
        leadSuitIdx: 0,
        curWinSeat: 0,
        curWinSuit: 0,
        curWinRank: -1,
        initBarriers: new Int32Array(4),
        trumpIdx: SUIT_RANK.spades,
        bids: [5, 4, 2, 0],
        declarer: 0,
        gameMode: 'down',
      },
      // 3-trick NT lead with live 0-bidder
      {
        hands: handsFromArrays([
          [c('spades', 13), c('hearts', 5), c('clubs', 2)],
          [c('spades', 14), c('hearts', 9), c('clubs', 8)],
          [c('diamonds', 12), c('hearts', 14), c('clubs', 3)],
          [c('spades', 4), c('diamonds', 6), c('clubs', 11)],
        ]),
        tricksWon: new Int32Array([3, 3, 4, 0]),
        remainingTricks: 3,
        leadSeat: 1,
        trickPos: 0,
        leadSuitIdx: 0,
        curWinSeat: 1,
        curWinSuit: 0,
        curWinRank: -1,
        initBarriers: new Int32Array(4),
        trumpIdx: -1,
        bids: [5, 3, 5, 0],
        declarer: 0,
        gameMode: 'up',
      },
      // 3-trick mid-trick (trickPos = 1)
      {
        hands: handsFromArrays([
          [c('hearts', 12), c('diamonds', 4)],
          [c('hearts', 14), c('spades', 6), c('clubs', 3)],
          [c('hearts', 9), c('spades', 10), c('clubs', 11)],
          [c('hearts', 2), c('diamonds', 13), c('clubs', 7)],
        ]),
        tricksWon: new Int32Array([3, 3, 2, 2]),
        remainingTricks: 3,
        leadSeat: 0,
        trickPos: 1,
        leadSuitIdx: SUIT_RANK.hearts,
        curWinSeat: 0,
        curWinSuit: SUIT_RANK.hearts,
        curWinRank: 11 - 2,
        initBarriers: new Int32Array([0, 1 << (11 - 2), 0, 0]),
        trumpIdx: SUIT_RANK.spades,
        bids: [5, 3, 3, 3],
        declarer: 0,
        gameMode: 'down',
      },
      // 4-trick suit lead (tight node budget large enough for exact solve)
      {
        hands: handsFromArrays([
          [c('spades', 14), c('spades', 9), c('hearts', 13), c('clubs', 2)],
          [c('spades', 12), c('hearts', 14), c('hearts', 4), c('clubs', 8)],
          [c('diamonds', 14), c('diamonds', 9), c('hearts', 8), c('clubs', 5)],
          [c('spades', 3), c('diamonds', 5), c('hearts', 2), c('clubs', 14)],
        ]),
        tricksWon: new Int32Array([3, 2, 2, 2]),
        remainingTricks: 4,
        leadSeat: 0,
        trickPos: 0,
        leadSuitIdx: 0,
        curWinSeat: 0,
        curWinSuit: 0,
        curWinRank: -1,
        initBarriers: new Int32Array(4),
        trumpIdx: SUIT_RANK.spades,
        bids: [5, 3, 3, 3],
        declarer: 0,
        gameMode: 'down',
        maxNodes: 300_000,
      },
    ];

    for (const tc of cases) {
      const res = compareExactWorldUtilities(tc);
      for (let p = 0; p < 4; p++) {
        expect(res.fast[p]).toBeCloseTo(res.legacy[p], 8);
      }
    }
  });

  it('is deterministic and always returns a legal card on 5-, 6-, and 7-trick endgames', () => {
    const fastCfg = { ...DEFAULT_AI_CONFIG, fastIterativeMaxN: true };

    for (const rem of [5, 6, 7]) {
      const suits: Suit[] = ['spades', 'hearts', 'diamonds', 'clubs'];
      const hands: Card[][] = [[], [], [], []];
      for (let i = 0; i < rem * 4; i++) {
        const s = suits[i % 4];
        const r = (2 + Math.floor(i / 4)) as Rank;
        hands[i % 4].push(c(s, r));
      }
      const view = makeEndgameView({
        myHand: hands[0],
        trump: 'spades',
        bids: [5, 3, 3, 0],
        tricksWon: [
          Math.max(0, 13 - rem - 5),
          2,
          2,
          0,
        ],
        completedCount: 13 - rem,
      });
      const knowledge = buildExactKnowledge(view);
      const world: CanonicalWorld = {
        hands: handsFromArrays(hands),
        weight: 1.0,
        label: 'T1',
      };
      const legal = getLegalCards(view.myHand, null);
      const pick1 = solveEndgame(view, legal, knowledge, [world], fastCfg);
      const pick2 = solveEndgame(view, legal, knowledge, [world], fastCfg);
      expect(pick1.numericId).toBe(pick2.numericId);
      expect(legal.some((l) => l.numericId === pick1.numericId)).toBe(true);
    }
  });
});
