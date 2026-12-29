import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  SUIT_RANK,
  applyAction,
  createCard,
  createGame,
  getLegalBidActions,
  getLegalCards,
  getPlayerView,
  sortHand,
  type Card,
  type GameAction,
  type GameState,
  type PlayerView,
  type Seat,
} from '../../src/engine';
import { computeAiAction, type AiConfig } from '../../src/ai';
import { buildCanonicalWorlds, buildCardBeliefs } from '../../src/ai/beliefs';
import {
  FULL_SUIT_MASK,
  buildExactKnowledge,
  popcount13,
  suitRankToNumericId,
} from '../../src/ai/knowledge';
import { getAiModel } from '../../src/ai/registry';
import type { CanonicalWorld, CardBeliefMatrix, ExactKnowledge } from '../../src/ai/types';
import { sampleGibbsMcmcWorlds } from '../../src/ai/worldSampler';

function assertWorldsValid(
  worlds: readonly CanonicalWorld[],
  view: PlayerView,
  knowledge: ExactKnowledge,
): void {
  expect(worlds.length).toBeGreaterThanOrEqual(1);

  let weightSum = 0;
  for (const w of worlds) {
    expect(w.weight).toBeGreaterThan(0);
    expect(Number.isFinite(w.weight)).toBe(true);
    weightSum += w.weight;

    // 0. My seat matches myHand exactly
    for (const c of view.myHand) {
      const sIdx = SUIT_RANK[c.suit];
      expect((w.hands[view.mySeat * 4 + sIdx] & (1 << (c.rank - 2))) !== 0).toBe(true);
    }

    // 1. Exact hand counts and preservation of knownCardsHeld
    for (let p = 0; p < 4; p++) {
      let count = 0;
      for (let s = 0; s < 4; s++) {
        const mask = w.hands[p * 4 + s];
        expect(mask & knowledge.knownCardsHeld[p][s]).toBe(
          knowledge.knownCardsHeld[p][s],
        );
        // Zero known-void violations (excluding already-known impossible synthetic cases)
        if (knowledge.knownVoids[p][s]) {
          expect(mask).toBe(0);
        }
        count += popcount13(mask);
      }
      expect(count).toBe(knowledge.cardsRemaining[p]);
    }

    // 2. Disjointness and exact 52-card partition with playedMask
    for (let s = 0; s < 4; s++) {
      let union = knowledge.playedMask[s];
      let bitTotal = popcount13(knowledge.playedMask[s]);
      for (let p = 0; p < 4; p++) {
        const mask = w.hands[p * 4 + s];
        expect(union & mask).toBe(0);
        union |= mask;
        bitTotal += popcount13(mask);
      }
      expect(union).toBe(FULL_SUIT_MASK);
      expect(bitTotal).toBe(13);
    }
  }

  expect(weightSum).toBeCloseTo(1.0, 9);
}

function collectSampleTrickViews(seed: number, targetTrickIndices: readonly number[]): PlayerView[] {
  const baseModel = getAiModel('v20-v23-combo');
  let state: GameState = createGame(
    { gameEndMode: 'rounds', targetRounds: 1, frischEscalatingMin: true },
    seed,
  );
  const collected: PlayerView[] = [];
  const seen = new Set<number>();

  while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
    if (state.phase === 'frisch_passing') {
      for (let s = 0; s < 4; s++) {
        const seat = s as Seat;
        const view = getPlayerView(state, seat);
        if (!view.hasCommittedFrisch[seat]) {
          state = applyAction(state, baseModel.computeAction(view));
        }
      }
      continue;
    }

    const view = getPlayerView(state, state.currentTurn);
    if (
      view.phase === 'trick_play' &&
      targetTrickIndices.includes(view.completedTricks.length) &&
      !seen.has(view.completedTricks.length)
    ) {
      seen.add(view.completedTricks.length);
      collected.push(view);
    }
    state = applyAction(state, baseModel.computeAction(view));
  }

  return collected;
}

function playRoundAndVerify(seed: number, config: AiConfig): GameAction[] {
  let state: GameState = createGame(
    { gameEndMode: 'rounds', targetRounds: 1, frischEscalatingMin: true },
    seed,
  );
  const trace: GameAction[] = [];

  while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
    if (state.phase === 'frisch_passing') {
      for (let s = 0; s < 4; s++) {
        const seat = s as Seat;
        const view = getPlayerView(state, seat);
        if (!view.hasCommittedFrisch[seat]) {
          const action = computeAiAction(view, config);
          expect(action.type).toBe('commitFrischPass');
          trace.push(action);
          state = applyAction(state, action);
        }
      }
      continue;
    }

    const seat = state.currentTurn;
    const view = getPlayerView(state, seat);
    const action = computeAiAction(view, config);
    if (view.phase === 'bidding_opening' || view.phase === 'bidding_contract') {
      expect(getLegalBidActions(view, seat)).toContainEqual(action);
    } else if (view.phase === 'trick_play') {
      expect(action.type).toBe('playCard');
      if (action.type === 'playCard') {
        const leadSuit = view.currentTrick[0]?.card.suit ?? null;
        const legalCards = getLegalCards(view.myHand, leadSuit);
        expect(legalCards.some((c) => c.id === action.card.id)).toBe(true);
      }
    }
    trace.push(action);
    state = applyAction(state, action);
  }

  return trace;
}

describe('Probabilistic World Samplers (v25 QMC-SIS & v26 Gibbs MCMC)', () => {
  const det24 = getAiModel('v25-det-sampling-24w').config;
  const det12 = getAiModel('v25-det-sampling-12w').config;
  const mcmc24 = getAiModel('v26-gibbs-mcmc-24w').config;
  const mcmc12 = getAiModel('v26-gibbs-mcmc-12w').config;

  it('satisfies exact hand counts, disjointness, 52-card partition, void constraints, Frisch memory, and normalized weights', () => {
    // Seed 777 triggers Frisch quickly when players pass, plus normal seeds with voids in midgame/endgame
    const views = [
      ...collectSampleTrickViews(777, [0, 3, 7, 10]),
      ...collectSampleTrickViews(4242, [2, 5, 8, 11]),
    ];
    expect(views.length).toBeGreaterThanOrEqual(6);

    for (const view of views) {
      const knowledge = buildExactKnowledge(view);
      const beliefs = buildCardBeliefs(view, knowledge, det24);
      const detWorlds = buildCanonicalWorlds(view, knowledge, beliefs, det24);
      const mcmcWorlds = buildCanonicalWorlds(view, knowledge, beliefs, mcmc24);

      assertWorldsValid(detWorlds, view, knowledge);
      assertWorldsValid(mcmcWorlds, view, knowledge);
    }
  });

  it('preserves own Frisch pass cards in left neighbor hand across all sampled worlds', () => {
    let state: GameState = createGame({ gameEndMode: 'rounds', targetRounds: 1 }, 777);
    for (let i = 0; i < 4; i++) {
      state = applyAction(state, { type: 'pass', seat: state.currentTurn });
    }
    expect(state.phase).toBe('frisch_passing');
    const baseModel = getAiModel('v20-v23-combo');
    while (state.phase !== 'trick_play') {
      if (state.phase === 'frisch_passing') {
        for (let s = 0; s < 4; s++) {
          const seat = s as Seat;
          const v = getPlayerView(state, seat);
          if (!v.hasCommittedFrisch[seat]) {
            state = applyAction(state, baseModel.computeAction(v));
          }
        }
      } else {
        const v = getPlayerView(state, state.currentTurn);
        state = applyAction(state, baseModel.computeAction(v));
      }
    }

    const view = getPlayerView(state, 0);
    expect(view.frischPassedByMe).toHaveLength(3);
    const knowledge = buildExactKnowledge(view);
    const beliefs = buildCardBeliefs(view, knowledge, mcmc24);
    assertWorldsValid(
      buildCanonicalWorlds(view, knowledge, beliefs, det24),
      view,
      knowledge,
    );
    assertWorldsValid(
      buildCanonicalWorlds(view, knowledge, beliefs, mcmc24),
      view,
      knowledge,
    );
  });

  it('scales world diversity from 12W to 24W in midgame', () => {
    const [midView] = collectSampleTrickViews(4242, [0]);
    const knowledge = buildExactKnowledge(midView);
    const beliefs = buildCardBeliefs(midView, knowledge, det24);

    const det12Worlds = buildCanonicalWorlds(midView, knowledge, beliefs, det12);
    const det24Worlds = buildCanonicalWorlds(midView, knowledge, beliefs, det24);
    const mcmc12Worlds = buildCanonicalWorlds(midView, knowledge, beliefs, mcmc12);
    const mcmc24Worlds = buildCanonicalWorlds(midView, knowledge, beliefs, mcmc24);

    expect(det24Worlds.length).toBeGreaterThan(det12Worlds.length);
    expect(mcmc24Worlds.length).toBeGreaterThan(mcmc12Worlds.length);
  });

  it('produces calibrated empirical marginals favoring declarer trumps/Aces over 0-bidder', () => {
    const myHand: Card[] = sortHand([
      createCard('clubs', 2),
      createCard('clubs', 3),
      createCard('clubs', 4),
      createCard('clubs', 5),
      createCard('diamonds', 2),
      createCard('diamonds', 3),
      createCard('diamonds', 4),
      createCard('diamonds', 5),
      createCard('hearts', 2),
      createCard('hearts', 3),
      createCard('hearts', 4),
      createCard('hearts', 5),
      createCard('spades', 2),
    ]);

    const view: PlayerView = {
      phase: 'trick_play',
      settings: { ...DEFAULT_SETTINGS },
      mySeat: 0,
      myHand,
      handCounts: [13, 13, 13, 13],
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
      currentTrump: 'spades',
      currentHighBid: 6,
      declarer: 1,
      bids: [3, 6, 0, 4],
      openingPasses: 0,
      biddingHistory: [],
      gameMode: 'up',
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

    const spadeIdx = SUIT_RANK.spades;
    const knowledge = buildExactKnowledge(view);
    const beliefs = buildCardBeliefs(view, knowledge, det24);

    for (const cfg of [
      { ...det24, worldCountOverride: 48 },
      { ...mcmc24, worldCountOverride: 48 },
    ]) {
      const worlds = buildCanonicalWorlds(view, knowledge, beliefs, cfg);
      let declTrumps = 0;
      let zeroTrumps = 0;
      let declAces = 0;
      let zeroAces = 0;

      for (const w of worlds) {
        declTrumps += w.weight * popcount13(w.hands[1 * 4 + spadeIdx]);
        zeroTrumps += w.weight * popcount13(w.hands[2 * 4 + spadeIdx]);
        for (let s = 0; s < 4; s++) {
          if (w.hands[1 * 4 + s] & (1 << 12)) declAces += w.weight;
          if (w.hands[2 * 4 + s] & (1 << 12)) zeroAces += w.weight;
        }
      }

      expect(declTrumps).toBeGreaterThan(zeroTrumps + 2.0);
      expect(declAces).toBeGreaterThan(zeroAces + 0.8);
    }
  });

  it('proves 3-cycle Gibbs MCMC ergodicity across cyclic void barriers where no 2-card swap is legal', () => {
    const id0 = suitRankToNumericId(0, 0); // clubs-2: opps {0, 1}
    const id1 = suitRankToNumericId(1, 0); // diamonds-2: opps {1, 2}
    const id2 = suitRankToNumericId(2, 0); // hearts-2: opps {2, 0}

    const probs = new Float64Array(52 * 4);
    probs[id0 * 4 + 1] = 0.5;
    probs[id0 * 4 + 2] = 0.5;
    probs[id1 * 4 + 2] = 0.5;
    probs[id1 * 4 + 3] = 0.5;
    probs[id2 * 4 + 3] = 0.5;
    probs[id2 * 4 + 1] = 0.5;

    const beliefs: CardBeliefMatrix = {
      unassignedIds: [id0, id1, id2],
      probs,
    };

    const baseHands = new Int32Array(16);
    const w1Hands = new Int32Array(16);
    // Assignment A: c0->seat1 (opp0), c1->seat2 (opp1), c2->seat3 (opp2)
    w1Hands[1 * 4 + 0] = 1;
    w1Hands[2 * 4 + 1] = 1;
    w1Hands[3 * 4 + 2] = 1;

    const mockView: PlayerView = {
      phase: 'trick_play',
      settings: { ...DEFAULT_SETTINGS },
      mySeat: 0,
      myHand: [],
      handCounts: [0, 1, 1, 1],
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
      currentTrump: 'NT',
      currentHighBid: 5,
      declarer: 1,
      bids: [null, null, null, null],
      openingPasses: 0,
      biddingHistory: [],
      gameMode: 'down',
      trickIndex: 12,
      currentTrick: [],
      completedTricks: [],
      tricksWon: [0, 0, 0, 0],
      scores: [0, 0, 0, 0],
      roundHistory: [],
      lastRoundBreakdown: null,
      lastRoundCancelled: false,
      winnerSeat: null,
    };

    const mockKnowledge: ExactKnowledge = {
      mySeat: 0,
      playedMask: [0x1ffe, 0x1ffe, 0x1ffe, 0x1fff],
      knownVoids: [
        [true, true, true, true],
        [false, true, false, true],
        [false, false, true, true],
        [true, false, false, true],
      ],
      cardsRemaining: [0, 1, 1, 1],
      knownCardsHeld: [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      unknownSlots: [0, 1, 1, 1],
      unseenMask: [1, 1, 1, 0],
      allUnseenByMeMask: [1, 1, 1, 0],
      unseenCount: [1, 1, 1, 0],
      highestUnseenRank: [2, 2, 2, 0],
      trumpExhausted: true,
    };

    const initCounts = new Int32Array(8);
    initCounts[3] = 1; // 0b011
    initCounts[6] = 1; // 0b110
    initCounts[5] = 1; // 0b101

    const worlds = sampleGibbsMcmcWorlds({
      view: mockView,
      knowledge: mockKnowledge,
      beliefs,
      baseHands,
      opps: [1, 2, 3],
      baseCap: Int32Array.from([1, 1, 1]),
      eligMasks: Int32Array.from([3, 6, 5]),
      bitCounts: Int32Array.from([2, 2, 2]),
      initCounts,
      desiredWorlds: 32,
      w1Hands,
    });

    // Only two legal deals exist (A and B), unreachable via 2-card swaps
    expect(worlds.length).toBe(2);
    const hasA = worlds.some(
      (w) =>
        w.hands[1 * 4 + 0] === 1 &&
        w.hands[2 * 4 + 1] === 1 &&
        w.hands[3 * 4 + 2] === 1,
    );
    const hasB = worlds.some(
      (w) =>
        w.hands[2 * 4 + 0] === 1 &&
        w.hands[3 * 4 + 1] === 1 &&
        w.hands[1 * 4 + 2] === 1,
    );
    expect(hasA).toBe(true);
    expect(hasB).toBe(true);
  });

  it('produces bit-for-bit identical traces and zero illegal actions across full 4-AI rounds', () => {
    for (const cfg of [det24, mcmc24]) {
      for (const seed of [1337, 2025]) {
        const runA = playRoundAndVerify(seed, cfg);
        const runB = playRoundAndVerify(seed, cfg);
        expect(runA.length).toBeGreaterThan(50);
        expect(JSON.stringify(runA)).toBe(JSON.stringify(runB));
      }
    }
  }, 30_000);

  it('falls back gracefully on synthetic views where Hall feasibility fails', () => {
    const myHand = sortHand([
      createCard('spades', 14),
      createCard('spades', 13),
      createCard('hearts', 14),
      createCard('hearts', 13),
      createCard('diamonds', 14),
      createCard('diamonds', 13),
      createCard('clubs', 14),
      createCard('clubs', 13),
    ]);
    // Synthetic impossible void table: all opponents claim void in spades while spades remain unseen
    const knowledge: ExactKnowledge = {
      mySeat: 0,
      playedMask: [0, 0, 0, 0],
      knownVoids: [
        [false, false, false, false],
        [true, false, false, true],
        [true, false, false, true],
        [true, false, false, true],
      ],
      cardsRemaining: [8, 15, 15, 14],
      knownCardsHeld: [
        [0x1800, 0x1800, 0x1800, 0x1800],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      unknownSlots: [0, 15, 15, 14],
      unseenMask: [0x07ff, 0x07ff, 0x07ff, 0x07ff],
      allUnseenByMeMask: [0x07ff, 0x07ff, 0x07ff, 0x07ff],
      unseenCount: [11, 11, 11, 11],
      highestUnseenRank: [12, 12, 12, 12],
      trumpExhausted: false,
    };
    const view: PlayerView = {
      phase: 'trick_play',
      settings: { ...DEFAULT_SETTINGS },
      mySeat: 0,
      myHand,
      handCounts: [8, 15, 15, 14],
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
      currentTrump: 'spades',
      currentHighBid: 5,
      declarer: 1,
      bids: [2, 5, 3, 3],
      openingPasses: 0,
      biddingHistory: [],
      gameMode: 'down',
      trickIndex: 5,
      currentTrick: [],
      completedTricks: [],
      tricksWon: [0, 0, 0, 0],
      scores: [0, 0, 0, 0],
      roundHistory: [],
      lastRoundBreakdown: null,
      lastRoundCancelled: false,
      winnerSeat: null,
    };
    const beliefs = buildCardBeliefs(view, knowledge, det24);
    for (const cfg of [det24, mcmc24]) {
      const worlds = buildCanonicalWorlds(view, knowledge, beliefs, cfg);
      expect(worlds.length).toBeGreaterThanOrEqual(1);
      const sumW = worlds.reduce((acc, w) => acc + w.weight, 0);
      expect(sumW).toBeCloseTo(1.0, 9);
    }
  });
});
