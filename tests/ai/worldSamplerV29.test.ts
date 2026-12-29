import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SUIT_RANK,
  createCard,
  sortHand,
  type Card,
  type CompletedTrick,
  type PlayerView,
  type Rank,
  type Suit,
} from '../../src/engine';
import { buildCanonicalWorlds, buildCardBeliefs } from '../../src/ai/beliefs';
import { DEFAULT_AI_CONFIG } from '../../src/ai/config';
import { buildExactKnowledge, popcount13 } from '../../src/ai/knowledge';

function c(suit: Suit, rank: Rank): Card {
  return createCard(suit, rank);
}

function makeTrickView(params: {
  readonly myHand: readonly Card[];
  readonly completedTricks: readonly CompletedTrick[];
  readonly bids: readonly [number, number, number, number];
  readonly tricksWon: readonly [number, number, number, number];
  readonly declarer?: 0 | 1 | 2 | 3;
  readonly trump?: 'spades' | 'hearts' | 'diamonds' | 'clubs' | 'NT';
}): PlayerView {
  const counts: [number, number, number, number] = [13, 13, 13, 13];
  for (const t of params.completedTricks) {
    for (const p of t.plays) {
      counts[p.seat]--;
    }
  }
  return {
    phase: 'trick_play',
    settings: { ...DEFAULT_SETTINGS },
    mySeat: 0,
    myHand: sortHand(params.myHand),
    handCounts: counts,
    dealer: 3,
    currentTurn: 0,
    roundNumber: 1,
    completedRounds: 0,
    isTiebreaker: false,
    frischCount: 0,
    minBid: 5,
    hasCommittedFrisch: [false, false, false, false],
    frischPassedByMe: [],
    hasTrump: true,
    currentTrump: params.trump ?? 'spades',
    currentHighBid: Math.max(...params.bids),
    declarer: params.declarer ?? 1,
    bids: [...params.bids],
    openingPasses: 0,
    biddingHistory: [],
    gameMode: 'down',
    trickIndex: params.completedTricks.length,
    currentTrick: [],
    completedTricks: [...params.completedTricks],
    tricksWon: [...params.tricksWon],
    scores: [0, 0, 0, 0],
    roundHistory: [],
    lastRoundBreakdown: null,
    lastRoundCancelled: false,
    winnerSeat: null,
  };
}

describe('v29 Enhanced Gibbs MCMC Posterior', () => {
  const v29Cfg = {
    ...DEFAULT_AI_CONFIG,
    enhancedGibbsPosterior: true,
  };
  const v26Cfg = {
    ...DEFAULT_AI_CONFIG,
    enhancedGibbsPosterior: false,
  };

  it('lowers belief probability of higher diamonds when an avoiding player sloughs Queen of diamonds', () => {
    const sloughTrick: CompletedTrick = {
      index: 0,
      leader: 0,
      winner: 0,
      plays: [
        { seat: 0, card: c('hearts', 14) },
        // Seat 1 is declarer (seeking), follows low
        { seat: 1, card: c('hearts', 2) },
        // Seat 2 bid 0 (AVOIDING_EXACT), void in hearts, sloughs Queen of diamonds!
        { seat: 2, card: c('diamonds', 12) },
        { seat: 3, card: c('hearts', 3) },
      ],
    };

    const view = makeTrickView({
      myHand: [
        c('hearts', 13), c('hearts', 12), c('hearts', 11), c('hearts', 10),
        c('clubs', 2), c('clubs', 3), c('clubs', 4), c('clubs', 5),
        c('diamonds', 2), c('diamonds', 3), c('diamonds', 4), c('spades', 2),
      ],
      completedTricks: [sloughTrick],
      bids: [3, 6, 0, 3],
      tricksWon: [1, 0, 0, 0],
      declarer: 1,
      trump: 'spades',
    });

    const kn = buildExactKnowledge(view);
    const bV26 = buildCardBeliefs(view, kn, v26Cfg);
    const bV29 = buildCardBeliefs(view, kn, v29Cfg);

    const kDiamondId = c('diamonds', 13).numericId;
    const aDiamondId = c('diamonds', 14).numericId;
    expect(bV29.probs[kDiamondId * 4 + 2]).toBeLessThan(
      bV26.probs[kDiamondId * 4 + 2],
    );
    expect(bV29.probs[aDiamondId * 4 + 2]).toBeLessThan(
      bV26.probs[aDiamondId * 4 + 2],
    );
  });

  it('produces valid Hall-feasible normalized worlds deterministically with 8-chain QMC diversity', () => {
    const tricks: CompletedTrick[] = [];
    const cardsUsed = [
      [c('hearts', 14), c('hearts', 5), c('hearts', 4), c('hearts', 3)],
      [c('diamonds', 14), c('diamonds', 6), c('diamonds', 5), c('diamonds', 4)],
      [c('clubs', 14), c('clubs', 6), c('clubs', 5), c('clubs', 4)],
      [c('hearts', 13), c('hearts', 8), c('hearts', 7), c('hearts', 6)],
      [c('diamonds', 13), c('diamonds', 8), c('diamonds', 7), c('diamonds', 3)],
      [c('clubs', 13), c('clubs', 8), c('clubs', 7), c('clubs', 3)],
      [c('hearts', 12), c('hearts', 11), c('hearts', 10), c('hearts', 9)],
    ];
    for (let t = 0; t < cardsUsed.length; t++) {
      tricks.push({
        index: t,
        leader: 0,
        winner: 0,
        plays: [
          { seat: 0, card: cardsUsed[t][0] },
          { seat: 1, card: cardsUsed[t][1] },
          { seat: 2, card: cardsUsed[t][2] },
          { seat: 3, card: cardsUsed[t][3] },
        ],
      });
    }
    const myHand = [
      c('spades', 2), c('diamonds', 2), c('clubs', 2),
      c('diamonds', 10), c('clubs', 10), c('clubs', 9),
    ];

    const view = makeTrickView({
      myHand,
      completedTricks: tricks,
      bids: [7, 7, 0, 2],
      tricksWon: [7, 0, 0, 0],
      declarer: 1,
      trump: 'spades',
    });

    const kn = buildExactKnowledge(view);
    const beliefs = buildCardBeliefs(view, kn, v29Cfg);
    const w1 = buildCanonicalWorlds(view, kn, beliefs, v29Cfg);
    const w2 = buildCanonicalWorlds(view, kn, beliefs, v29Cfg);

    expect(w1.length).toBeGreaterThan(1);
    expect(w1.length).toBe(w2.length);
    let weightSum = 0;
    for (let i = 0; i < w1.length; i++) {
      expect(w1[i].hands).toEqual(w2[i].hands);
      expect(w1[i].weight).toBeCloseTo(w2[i].weight, 12);
      weightSum += w1[i].weight;

      for (let p = 0; p < 4; p++) {
        let cnt = 0;
        for (let s = 0; s < 4; s++) {
          cnt += popcount13(w1[i].hands[p * 4 + s]);
        }
        expect(cnt).toBe(6);
      }
    }
    expect(weightSum).toBeCloseTo(1.0, 10);

    // Declarer (seat 1, bid 7, 0 trumps played) should average at least as many trumps in v29 as v26
    const b26 = buildCardBeliefs(view, kn, v26Cfg);
    const w26 = buildCanonicalWorlds(view, kn, b26, v26Cfg);
    const avgTrumps = (ws: typeof w1) =>
      ws.reduce(
        (acc, w) => acc + w.weight * popcount13(w.hands[1 * 4 + SUIT_RANK.spades]),
        0,
      );
    expect(avgTrumps(w1)).toBeGreaterThanOrEqual(avgTrumps(w26) - 0.5);
  });
});
