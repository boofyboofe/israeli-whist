import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  createCard,
  sortHand,
  type Card,
  type PlayerView,
  type Rank,
  type Suit,
} from '../../src/engine';
import { DEFAULT_AI_CONFIG } from '../../src/ai/config';
import { chooseFrischPass } from '../../src/ai/frischAI';

function c(suit: Suit, rank: Rank): Card {
  return createCard(suit, rank);
}

function makeFrischView(
  hand: readonly Card[],
  minBid: number = 5,
  frischCount: number = 0,
): PlayerView {
  return {
    phase: 'frisch_passing',
    settings: { ...DEFAULT_SETTINGS, frischEscalatingMin: true },
    mySeat: 0,
    myHand: sortHand(hand),
    handCounts: [13, 13, 13, 13],
    dealer: 3,
    currentTurn: 0,
    roundNumber: 1,
    completedRounds: 0,
    isTiebreaker: false,
    frischCount,
    minBid,
    hasCommittedFrisch: [false, false, false, false],
    frischPassedByMe: [],
    hasTrump: false,
    currentTrump: null,
    currentHighBid: null,
    declarer: null,
    bids: [null, null, null, null],
    openingPasses: 4,
    biddingHistory: [],
    gameMode: null,
    trickIndex: 0,
    currentTrick: [],
    completedTricks: [],
    tricksWon: [0, 0, 0, 0],
    scores: [0, 0, 0, 0],
    roundHistory: [],
    lastRoundBreakdown: null,
    lastRoundCancelled: false,
    winnerSeat: null,
  };
}

describe('v31 Two-Stage EV-Based Frisch Passing', () => {
  const v31Cfg = {
    ...DEFAULT_AI_CONFIG,
    tableConditionedBiddingV27: true,
    enhancedGibbsPosterior: true,
    evModelFrischV31: true,
  };

  it('keeps strong trump suit and Aces on offensive hands instead of passing Aces', () => {
    const hand = [
      c('spades', 14), c('spades', 13), c('spades', 12), c('spades', 10), c('spades', 9), c('spades', 8),
      c('hearts', 14), c('hearts', 2),
      c('diamonds', 14), c('diamonds', 3),
      c('clubs', 4), c('clubs', 6), c('clubs', 7),
    ];
    const view = makeFrischView(hand, 5, 0);
    const passed = chooseFrischPass(view, v31Cfg);

    expect(passed.length).toBe(3);
    const ids = new Set(passed.map((x) => x.numericId));
    expect(ids.size).toBe(3);
    for (const card of passed) {
      expect(hand.some((h) => h.numericId === card.numericId)).toBe(true);
      // Should never pass an Ace on a monster offensive hand
      expect(card.rank).toBeLessThan(14);
    }
  });

  it('dumps high dangerous honors to pursue a 0-bid escape at high minBid=7/8', () => {
    const hand = [
      c('spades', 14), c('spades', 3), c('spades', 2),
      c('hearts', 13), c('hearts', 4), c('hearts', 2),
      c('diamonds', 12), c('diamonds', 5), c('diamonds', 3), c('diamonds', 2),
      c('clubs', 5), c('clubs', 3), c('clubs', 2),
    ];
    const view = makeFrischView(hand, 7, 2);
    const passed = chooseFrischPass(view, v31Cfg);
    const passedRanks = passed.map((x) => x.rank).sort((a, b) => b - a);
    // Must dump the top dangerous honors (A, K, Q)
    expect(passedRanks).toEqual([14, 13, 12]);
  });

  it('is strictly deterministic and executes well under 25ms per decision', () => {
    const hand = [
      c('spades', 11), c('spades', 8), c('spades', 3),
      c('hearts', 13), c('hearts', 7), c('hearts', 2),
      c('diamonds', 12), c('diamonds', 9), c('diamonds', 4),
      c('clubs', 14), c('clubs', 10), c('clubs', 6), c('clubs', 2),
    ];
    const view = makeFrischView(hand, 6, 1);

    const t0 = performance.now();
    const p1 = chooseFrischPass(view, v31Cfg);
    const elapsed = performance.now() - t0;
    const p2 = chooseFrischPass(view, v31Cfg);

    expect(p1).toEqual(p2);
    expect(elapsed).toBeLessThan(25);
  });
});
