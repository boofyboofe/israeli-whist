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
import { chooseBid } from '../../src/ai';
import { getAiModel } from '../../src/ai/registry';
import { estimateTrickDistribution } from '../../src/ai/trickEstimator';

function c(suit: Suit, rank: Rank): Card {
  return createCard(suit, rank);
}

function makeBidView(overrides: Partial<PlayerView> & { myHand: readonly Card[] }): PlayerView {
  const hand = sortHand(overrides.myHand);
  return {
    phase: 'bidding_opening',
    settings: { ...DEFAULT_SETTINGS },
    mySeat: 0,
    handCounts: [hand.length, 13, 13, 13],
    dealer: 3,
    currentTurn: 0,
    roundNumber: 1,
    completedRounds: 0,
    isTiebreaker: false,
    frischCount: 0,
    minBid: 5,
    hasCommittedFrisch: [false, false, false, false],
    frischPassedByMe: [],
    hasTrump: false,
    currentTrump: null,
    currentHighBid: null,
    declarer: null,
    bids: [null, null, null, null],
    openingPasses: 0,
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
    ...overrides,
    myHand: hand,
  };
}

describe('v27 Table-Conditioned Multivariate Bidding', () => {
  const v27Cfg = getAiModel('v27-table-bidding').config;

  it('passes core bidding rationality checks (opening, flat pass, safe 0-bid, NT override, Rule of 13)', () => {
    const strongSpades = makeBidView({
      myHand: [
        c('spades', 14), c('spades', 13), c('spades', 12), c('spades', 11),
        c('spades', 10), c('spades', 9), c('spades', 8),
        c('hearts', 14), c('hearts', 13), c('diamonds', 14),
        c('clubs', 2), c('clubs', 3), c('clubs', 4),
      ],
    });
    const openAct = chooseBid(strongSpades, v27Cfg);
    expect(openAct.type).toBe('openBid');
    if (openAct.type === 'openBid') {
      expect(openAct.trump).toBe('spades');
      expect(openAct.tricks).toBeGreaterThanOrEqual(7);
    }

    const flatWeak = makeBidView({
      myHand: [
        c('spades', 10), c('spades', 7), c('spades', 3),
        c('hearts', 9), c('hearts', 6), c('hearts', 2),
        c('diamonds', 11), c('diamonds', 8), c('diamonds', 4),
        c('clubs', 10), c('clubs', 6), c('clubs', 5), c('clubs', 2),
      ],
    });
    expect(chooseBid(flatWeak, v27Cfg)).toEqual({ type: 'pass', seat: 0 });

    const ragHand = makeBidView({
      phase: 'bidding_contract',
      myHand: [
        c('spades', 2), c('spades', 3), c('spades', 5),
        c('hearts', 2), c('hearts', 4), c('hearts', 6),
        c('diamonds', 2), c('diamonds', 3), c('diamonds', 4), c('diamonds', 5),
        c('clubs', 2), c('clubs', 3), c('clubs', 5),
      ],
      hasTrump: true,
      currentTrump: 'spades',
      currentHighBid: 5,
      declarer: 1,
      bids: [null, 5, 3, 2],
    });
    expect(chooseBid(ragHand, v27Cfg)).toEqual({ type: 'keepTrump', seat: 0, tricks: 0 });

    const ntMonster = makeBidView({
      phase: 'bidding_contract',
      myHand: [
        c('spades', 14), c('spades', 13), c('spades', 12),
        c('diamonds', 14), c('diamonds', 13), c('diamonds', 12),
        c('clubs', 14), c('clubs', 13), c('clubs', 12),
        c('hearts', 14), c('hearts', 13), c('hearts', 2), c('clubs', 2),
      ],
      settings: { ...DEFAULT_SETTINGS, suitHierarchyEnabled: false },
      hasTrump: true,
      currentTrump: 'hearts',
      currentHighBid: 7,
      declarer: 1,
      bids: [null, 7, null, null],
    });
    const ntAct = chooseBid(ntMonster, v27Cfg);
    expect(ntAct.type).toBe('changeTrump');
    if (ntAct.type === 'changeTrump') {
      expect(ntAct.trump).toBe('NT');
      expect(ntAct.tricks).toBeGreaterThanOrEqual(7);
    }

    const rule13Hand = makeBidView({
      phase: 'bidding_contract',
      myHand: [
        c('hearts', 14), c('hearts', 13), c('hearts', 4),
        c('spades', 14), c('spades', 5), c('spades', 3),
        c('diamonds', 9), c('diamonds', 6), c('diamonds', 2),
        c('clubs', 8), c('clubs', 6), c('clubs', 4), c('clubs', 2),
      ],
      hasTrump: true,
      currentTrump: 'hearts',
      currentHighBid: 5,
      declarer: 1,
      bids: [null, 5, 3, 2], // sum = 10 -> 3 is forbidden
    });
    const r13Act = chooseBid(rule13Hand, v27Cfg);
    expect(r13Act.type).toBe('keepTrump');
    if (r13Act.type === 'keepTrump') {
      expect(r13Act.tricks).not.toBe(3);
    }
  });

  it('lowers defender expected mu monotonically when table otherBidSum and declarerBid are high', () => {
    const defHand = sortHand([
      c('spades', 13), c('spades', 7), c('spades', 3),
      c('hearts', 14), c('hearts', 9), c('hearts', 4),
      c('diamonds', 12), c('diamonds', 8), c('diamonds', 5), c('diamonds', 2),
      c('clubs', 10), c('clubs', 6), c('clubs', 3),
    ]);

    const lowPressure = estimateTrickDistribution(
      defHand,
      'spades',
      {
        isDeclarer: false,
        declarerBid: 5,
        predictedMode: 'down',
        otherBidSum: 6,
        unbidOthers: 1,
        relativeToDeclarer: 2,
        isOpeningLeader: false,
        frischCount: 0,
      },
      v27Cfg,
    );

    const highPressure = estimateTrickDistribution(
      defHand,
      'spades',
      {
        isDeclarer: false,
        declarerBid: 8,
        predictedMode: 'down',
        otherBidSum: 12,
        unbidOthers: 1,
        relativeToDeclarer: 2,
        isOpeningLeader: false,
        frischCount: 0,
      },
      v27Cfg,
    );

    expect(highPressure.mu).toBeLessThan(lowPressure.mu);
  });

  it('is strictly deterministic on repeated calls', () => {
    const hand = makeBidView({
      phase: 'bidding_contract',
      myHand: [
        c('clubs', 14), c('clubs', 8), c('clubs', 3),
        c('diamonds', 11), c('diamonds', 5), c('diamonds', 2),
        c('hearts', 9), c('hearts', 6), c('hearts', 4),
        c('spades', 13), c('spades', 7), c('spades', 4), c('spades', 2),
      ],
      hasTrump: true,
      currentTrump: 'spades',
      currentHighBid: 5,
      declarer: 1,
      bids: [null, 5, 2, null],
    });
    expect(chooseBid(hand, v27Cfg)).toEqual(chooseBid(hand, v27Cfg));
  });
});
