import { describe, expect, it } from 'vitest';
import {
  EngineError,
  applyAction,
  canChangeTrump,
  createGame,
  getForbiddenKeepBid,
  getLegalBidActions,
  getPlayerView,
  type Card,
  type GameState,
  type Seat,
} from '../../src/engine';

function expectEngineError(fn: () => unknown, code: EngineError['code']) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(EngineError);
  expect((caught as EngineError).code).toBe(code);
}

function passAllFour(state: GameState): GameState {
  let s = state;
  for (let i = 0; i < 4; i++) {
    s = applyAction(s, { type: 'pass', seat: s.currentTurn });
  }
  return s;
}

function commitAllFrisch(state: GameState, order: readonly Seat[] = [0, 1, 2, 3]): GameState {
  let s = state;
  for (const seat of order) {
    const hand = s.hands[seat];
    s = applyAction(s, {
      type: 'commitFrischPass',
      seat,
      cards: [hand[0], hand[1], hand[2]],
    });
  }
  return s;
}

describe('Unified Bidding & Frisch Engine (RULES.md §3 & Invariants #1–#8)', () => {
  it('enforces opening min floors: 5 for suits, 7 for NT (Invariant #7)', () => {
    const state = createGame(undefined, 101);
    expect(state.phase).toBe('bidding_opening');
    expect(state.dealer).toBe(0);
    expect(state.currentTurn).toBe(1);

    expectEngineError(
      () => applyAction(state, { type: 'openBid', seat: 1, tricks: 4, trump: 'spades' }),
      'ILLEGAL_BID',
    );
    expectEngineError(
      () => applyAction(state, { type: 'openBid', seat: 1, tricks: 6, trump: 'NT' }),
      'ILLEGAL_BID',
    );

    const openedSuit = applyAction(state, { type: 'openBid', seat: 1, tricks: 5, trump: 'hearts' });
    expect(openedSuit.phase).toBe('bidding_contract');
    expect(openedSuit.hasTrump).toBe(true);
    expect(openedSuit.currentTrump).toBe('hearts');
    expect(openedSuit.currentHighBid).toBe(5);
    expect(openedSuit.declarer).toBe(1);
    expect(openedSuit.bids).toEqual([null, 5, null, null]);
    expect(openedSuit.currentTurn).toBe(2);

    const openedNT = applyAction(state, { type: 'openBid', seat: 1, tricks: 7, trump: 'NT' });
    expect(openedNT.currentTrump).toBe('NT');
    expect(openedNT.currentHighBid).toBe(7);
  });

  it('Edge Cases #1 & #2: Frisch escalating min (5->6->7->8, NT 7->7->7->8) vs non-escalating (5/7)', () => {
    // Escalating = true (default)
    let esc = createGame({ frischEscalatingMin: true }, 202);
    expect(esc.minBid).toBe(5);

    // Frisch 1 -> minBid 6, NT min 7
    esc = commitAllFrisch(passAllFour(esc));
    expect(esc.frischCount).toBe(1);
    expect(esc.minBid).toBe(6);
    expectEngineError(
      () => applyAction(esc, { type: 'openBid', seat: esc.currentTurn, tricks: 5, trump: 'spades' }),
      'ILLEGAL_BID',
    );
    expectEngineError(
      () => applyAction(esc, { type: 'openBid', seat: esc.currentTurn, tricks: 6, trump: 'NT' }),
      'ILLEGAL_BID',
    );
    expect(() =>
      applyAction(esc, { type: 'openBid', seat: esc.currentTurn, tricks: 6, trump: 'spades' }),
    ).not.toThrow();
    expect(() =>
      applyAction(esc, { type: 'openBid', seat: esc.currentTurn, tricks: 7, trump: 'NT' }),
    ).not.toThrow();

    // Frisch 2 -> minBid 7, NT min 7
    esc = commitAllFrisch(passAllFour(esc));
    expect(esc.frischCount).toBe(2);
    expect(esc.minBid).toBe(7);

    // Frisch 3 -> minBid 8, NT min 8 (max(7, 8) = 8!)
    esc = commitAllFrisch(passAllFour(esc));
    expect(esc.frischCount).toBe(3);
    expect(esc.minBid).toBe(8);
    expectEngineError(
      () => applyAction(esc, { type: 'openBid', seat: esc.currentTurn, tricks: 7, trump: 'NT' }),
      'ILLEGAL_BID',
    );
    expect(() =>
      applyAction(esc, { type: 'openBid', seat: esc.currentTurn, tricks: 8, trump: 'NT' }),
    ).not.toThrow();

    // Non-escalating = false
    let flat = createGame({ frischEscalatingMin: false }, 202);
    for (let f = 1; f <= 3; f++) {
      flat = commitAllFrisch(passAllFour(flat));
      expect(flat.frischCount).toBe(f);
      expect(flat.minBid).toBe(5);
      expect(() =>
        applyAction(flat, { type: 'openBid', seat: flat.currentTurn, tricks: 5, trump: 'clubs' }),
      ).not.toThrow();
      expectEngineError(
        () => applyAction(flat, { type: 'openBid', seat: flat.currentTurn, tricks: 6, trump: 'NT' }),
        'ILLEGAL_BID',
      );
      expect(() =>
        applyAction(flat, { type: 'openBid', seat: flat.currentTurn, tricks: 7, trump: 'NT' }),
      ).not.toThrow();
    }
  });

  it('Edge Case #3: 3rd Frisch all-pass cancels round, redeals fresh cards, preserves dealer/completedRounds/scores', () => {
    let s = createGame({ frischEscalatingMin: true }, 303);
    const initialDealer = s.dealer;
    const handsBeforeCancel = s.hands;

    // 3 Frisch cycles
    s = commitAllFrisch(passAllFour(s));
    s = commitAllFrisch(passAllFour(s));
    s = commitAllFrisch(passAllFour(s));
    expect(s.frischCount).toBe(3);
    expect(s.biddingHistory.length).toBe(12);

    // 4th all-pass triggers void & redeal
    s = passAllFour(s);
    expect(s.phase).toBe('bidding_opening');
    expect(s.lastRoundCancelled).toBe(true);
    expect(s.frischCount).toBe(0);
    expect(s.minBid).toBe(5);
    expect(s.dealer).toBe(initialDealer);
    expect(s.currentTurn).toBe(1);
    expect(s.completedRounds).toBe(0);
    expect(s.roundNumber).toBe(1);
    expect(s.scores).toEqual([0, 0, 0, 0]);
    expect(s.biddingHistory).toEqual([]);
    expect(s.hands).not.toEqual(handsBeforeCancel);

    // Opening a bid clears lastRoundCancelled
    const opened = applyAction(s, { type: 'openBid', seat: 1, tricks: 5, trump: 'clubs' });
    expect(opened.lastRoundCancelled).toBe(false);
  });

  it('Edge Case #4 & Invariant #8: simultaneous blind Frisch passing, validation, isolation, and 52-card conservation', () => {
    let s = passAllFour(createGame(undefined, 404));
    expect(s.phase).toBe('frisch_passing');

    const origHands = s.hands.map((h) => [...h]);
    const passedBy: Record<Seat, readonly [Card, Card, Card]> = {
      0: [origHands[0][0], origHands[0][1], origHands[0][2]],
      1: [origHands[1][0], origHands[1][1], origHands[1][2]],
      2: [origHands[2][0], origHands[2][1], origHands[2][2]],
      3: [origHands[3][0], origHands[3][1], origHands[3][2]],
    };

    // Invalid Frisch passes: duplicate card, card from another player's hand
    expectEngineError(
      () =>
        applyAction(s, {
          type: 'commitFrischPass',
          seat: 0,
          cards: [origHands[0][0], origHands[0][0], origHands[0][2]],
        }),
      'INVALID_FRISCH_PASS',
    );
    expectEngineError(
      () =>
        applyAction(s, {
          type: 'commitFrischPass',
          seat: 0,
          cards: [origHands[1][0], origHands[0][1], origHands[0][2]],
        }),
      'INVALID_FRISCH_PASS',
    );

    // Out-of-turn order commits (3, 1, 2 first — seat 0 hasn't committed yet!)
    s = applyAction(s, { type: 'commitFrischPass', seat: 3, cards: passedBy[3] });
    s = applyAction(s, { type: 'commitFrischPass', seat: 1, cards: passedBy[1] });
    s = applyAction(s, { type: 'commitFrischPass', seat: 2, cards: passedBy[2] });

    // Double commit rejected
    expectEngineError(
      () => applyAction(s, { type: 'commitFrischPass', seat: 3, cards: passedBy[3] }),
      'FRISCH_ALREADY_COMMITTED',
    );

    // Seat 0 MUST NOT see Seat 3's incoming cards before Seat 0 commits!
    const view0Before = getPlayerView(s, 0);
    expect(view0Before.phase).toBe('frisch_passing');
    expect(view0Before.hasCommittedFrisch).toEqual([false, true, true, true]);
    expect(view0Before.myHand).toEqual(origHands[0]);
    expect(view0Before.frischPassedByMe).toEqual([]);
    for (const incomingCard of passedBy[3]) {
      expect(view0Before.myHand.some((c) => c.id === incomingCard.id)).toBe(false);
    }

    // Seat 3 sees its own pending passed cards
    const view3Before = getPlayerView(s, 3);
    expect(view3Before.frischPassedByMe).toEqual(passedBy[3]);

    // Now Seat 0 commits -> atomic swap occurs!
    s = applyAction(s, { type: 'commitFrischPass', seat: 0, cards: passedBy[0] });
    expect(s.phase).toBe('bidding_opening');
    expect(s.frischCount).toBe(1);

    // Verify clockwise left pass: seat s received passedBy[(s+3)%4] and lost passedBy[s]
    const allCardIds = new Set<string>();
    for (const seat of [0, 1, 2, 3] as const) {
      const hand = s.hands[seat];
      expect(hand).toHaveLength(13);
      for (const c of hand) allCardIds.add(c.id);

      const incoming = passedBy[((seat + 3) % 4) as Seat];
      const outgoing = passedBy[seat];
      for (const c of incoming) {
        expect(hand.some((h) => h.id === c.id)).toBe(true);
      }
      for (const c of outgoing) {
        expect(hand.some((h) => h.id === c.id)).toBe(false);
      }
      expect(getPlayerView(s, seat).frischPassedByMe).toEqual(outgoing);
    }
    expect(allCardIds.size).toBe(52);
  });

  it('Edge Cases #5 & #6 & Invariant #5: keepTrump raising currentHighBid (including 13) keeps declarer & trump, allows 13NT overcall', () => {
    let s = createGame(undefined, 505);
    s = applyAction(s, { type: 'openBid', seat: 1, tricks: 5, trump: 'hearts' });
    // Seat 2 keeps hearts but bids 7 (> 5)
    s = applyAction(s, { type: 'keepTrump', seat: 2, tricks: 7 });
    expect(s.declarer).toBe(1);
    expect(s.currentTrump).toBe('hearts');
    expect(s.currentHighBid).toBe(7);
    expect(s.bids).toEqual([null, 5, 7, null]);

    // Seat 3 keeps hearts and bids 13 -> currentHighBid becomes 13, declarer still 1
    s = applyAction(s, { type: 'keepTrump', seat: 3, tricks: 13 });
    expect(s.declarer).toBe(1);
    expect(s.currentTrump).toBe('hearts');
    expect(s.currentHighBid).toBe(13);

    // Seat 0 can still changeTrump to 13 NT!
    expect(canChangeTrump(13, 'hearts', 13, 'NT', 5, false)).toBe(true);
    const overcalled = applyAction(s, { type: 'changeTrump', seat: 0, tricks: 13, trump: 'NT' });
    expect(overcalled.declarer).toBe(0);
    expect(overcalled.currentTrump).toBe('NT');
    expect(overcalled.currentHighBid).toBe(13);
    expect(overcalled.bids).toEqual([13, null, null, null]);
  });

  it('Edge Cases #7–#11 & Invariants #2, #3, #7: canChangeTrump matrix with suitHierarchyEnabled false vs true', () => {
    // Same trump is always false
    expect(canChangeTrump(5, 'spades', 6, 'spades', 5, false)).toBe(false);
    expect(canChangeTrump(5, 'spades', 6, 'spades', 5, true)).toBe(false);

    // NT floor = max(7, minBid)
    expect(canChangeTrump(5, 'spades', 6, 'NT', 5, false)).toBe(false);
    expect(canChangeTrump(5, 'spades', 7, 'NT', 5, false)).toBe(true);
    expect(canChangeTrump(7, 'spades', 7, 'NT', 8, false)).toBe(false); // Frisch 3 minBid=8

    // Invariant #2: NT beats any suit at same count even when suitHierarchyEnabled = false
    expect(canChangeTrump(7, 'spades', 7, 'NT', 5, false)).toBe(true);
    expect(canChangeTrump(7, 'clubs', 7, 'NT', 5, false)).toBe(true);

    // Regular suit NEVER beats NT at same count, even when suitHierarchyEnabled = true
    expect(canChangeTrump(7, 'NT', 7, 'spades', 5, true)).toBe(false);
    expect(canChangeTrump(7, 'NT', 8, 'clubs', 5, false)).toBe(true);

    // Invariant #3: suitHierarchyEnabled = false -> no regular suit beats another at same count
    expect(canChangeTrump(5, 'clubs', 5, 'spades', 5, false)).toBe(false);
    expect(canChangeTrump(5, 'diamonds', 5, 'hearts', 5, false)).toBe(false);
    expect(canChangeTrump(5, 'spades', 6, 'clubs', 5, false)).toBe(true);

    // suitHierarchyEnabled = true -> spades > hearts > diamonds > clubs
    expect(canChangeTrump(5, 'diamonds', 5, 'spades', 5, true)).toBe(true);
    expect(canChangeTrump(5, 'clubs', 5, 'diamonds', 5, true)).toBe(true);
    expect(canChangeTrump(5, 'diamonds', 5, 'clubs', 5, true)).toBe(false);
    expect(canChangeTrump(5, 'spades', 5, 'hearts', 5, true)).toBe(false);
  });

  it('Edge Cases #12–#14 & Invariant #6: Rule of 13 on 4th bidder keepTrump only, bypassed by changeTrump', () => {
    // Case A: sum of other 3 bids = 10 -> forbidden = 3
    let s = createGame(undefined, 606);
    s = applyAction(s, { type: 'openBid', seat: 1, tricks: 5, trump: 'clubs' });
    expect(getForbiddenKeepBid(s, 2)).toBeNull();
    s = applyAction(s, { type: 'keepTrump', seat: 2, tricks: 3 });
    expect(getForbiddenKeepBid(s, 3)).toBeNull();
    s = applyAction(s, { type: 'keepTrump', seat: 3, tricks: 2 });

    expect(getForbiddenKeepBid(s, 0)).toBe(3);
    expect(getForbiddenKeepBid(getPlayerView(s, 0), 0)).toBe(3);

    expectEngineError(
      () => applyAction(s, { type: 'keepTrump', seat: 0, tricks: 3 }),
      'RULE_OF_13_VIOLATION',
    );

    // Case B: sum of other 3 bids = 13 -> forbidden = 0
    let s13 = createGame(undefined, 607);
    s13 = applyAction(s13, { type: 'openBid', seat: 1, tricks: 5, trump: 'clubs' });
    s13 = applyAction(s13, { type: 'keepTrump', seat: 2, tricks: 4 });
    s13 = applyAction(s13, { type: 'keepTrump', seat: 3, tricks: 4 });
    expect(getForbiddenKeepBid(s13, 0)).toBe(0);
    expectEngineError(
      () => applyAction(s13, { type: 'keepTrump', seat: 0, tricks: 0 }),
      'RULE_OF_13_VIOLATION',
    );

    // Case C: sum of other 3 bids >= 14 -> no forbidden keep bid (null)
    let s14 = createGame(undefined, 608);
    s14 = applyAction(s14, { type: 'openBid', seat: 1, tricks: 6, trump: 'clubs' });
    s14 = applyAction(s14, { type: 'keepTrump', seat: 2, tricks: 5 });
    s14 = applyAction(s14, { type: 'keepTrump', seat: 3, tricks: 3 });
    expect(getForbiddenKeepBid(s14, 0)).toBeNull();
    const endedUp = applyAction(s14, { type: 'keepTrump', seat: 0, tricks: 0 });
    expect(endedUp.phase).toBe('trick_play');
    expect(endedUp.gameMode).toBe('up');
    expect(endedUp.currentTurn).toBe(1); // declarer leads trick 1

    // Case D: 4th bidder bypasses Rule of 13 via legal changeTrump
    const bypassed = applyAction(s, { type: 'changeTrump', seat: 0, tricks: 6, trump: 'spades' });
    expect(bypassed.phase).toBe('bidding_contract');
    expect(bypassed.declarer).toBe(0);
    expect(bypassed.bids).toEqual([6, null, null, null]);
    expect(bypassed.currentTurn).toBe(1);
  });

  it('Edge Case #15 & Invariants #1, #4: chain of changeTrump resets all other bids, updates declarer, and transitions to Down mode', () => {
    let s = createGame({ suitHierarchyEnabled: true }, 707);
    s = applyAction(s, { type: 'openBid', seat: 1, tricks: 5, trump: 'clubs' });
    s = applyAction(s, { type: 'keepTrump', seat: 2, tricks: 2 });
    // Seat 3 changes trump to 5 diamonds (valid because suitHierarchyEnabled = true)
    s = applyAction(s, { type: 'changeTrump', seat: 3, tricks: 5, trump: 'diamonds' });
    expect(s.declarer).toBe(3);
    expect(s.bids).toEqual([null, null, null, 5]);
    expect(s.currentTurn).toBe(0);

    // Seat 0 changes trump to 6 hearts
    s = applyAction(s, { type: 'changeTrump', seat: 0, tricks: 6, trump: 'hearts' });
    expect(s.declarer).toBe(0);
    expect(s.bids).toEqual([6, null, null, null]);
    expect(s.currentTurn).toBe(1);

    // Remaining 3 seats keep hearts with low bids -> sum = 6+2+1+1 = 10 < 13 (Down)
    s = applyAction(s, { type: 'keepTrump', seat: 1, tricks: 2 });
    s = applyAction(s, { type: 'keepTrump', seat: 2, tricks: 1 });
    s = applyAction(s, { type: 'keepTrump', seat: 3, tricks: 1 });

    expect(s.phase).toBe('trick_play');
    expect(s.gameMode).toBe('down');
    expect(s.declarer).toBe(0);
    expect(s.currentTurn).toBe(0);
    expect(s.biddingHistory).toHaveLength(7);
  });

  it('getLegalBidActions matches identically between GameState and PlayerView', () => {
    let s = createGame({ suitHierarchyEnabled: true }, 808);
    expect(getLegalBidActions(s, 1)).toEqual(getLegalBidActions(getPlayerView(s, 1), 1));
    expect(getLegalBidActions(s, 0)).toEqual([]); // not seat 0's turn

    s = applyAction(s, { type: 'openBid', seat: 1, tricks: 5, trump: 'clubs' });
    const actionsState = getLegalBidActions(s, 2);
    const actionsView = getLegalBidActions(getPlayerView(s, 2), 2);
    expect(actionsState).toEqual(actionsView);
    expect(actionsState.some((a) => a.type === 'keepTrump' && a.tricks === 0)).toBe(true);
    expect(actionsState.some((a) => a.type === 'changeTrump' && a.tricks === 5 && a.trump === 'diamonds')).toBe(true);
  });

  it('rejects out-of-range seats in commitFrischPass with EngineError(INVALID_FRISCH_PASS)', () => {
    const s = passAllFour(createGame(undefined, 909));
    expect(s.phase).toBe('frisch_passing');
    const sampleCards: readonly [Card, Card, Card] = [
      s.hands[0][0],
      s.hands[0][1],
      s.hands[0][2],
    ];

    for (const badSeat of [-1, 4, 1.5, Number.NaN]) {
      expectEngineError(
        () =>
          applyAction(s, {
            type: 'commitFrischPass',
            seat: badSeat as Seat,
            cards: sampleCards,
          }),
        'INVALID_FRISCH_PASS',
      );
    }
  });
});
