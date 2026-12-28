import {
  FRISCH_PASS_COUNT,
  MAX_FRISCH_ROUNDS,
  MIN_NT_BID,
  MIN_SUIT_BID,
  SEATS,
  SUIT_RANK,
  TRUMPS,
} from './constants';
import { dealHands, nextSeat, prevSeat, sortHand } from './deck';
import {
  EngineError,
  type BidAction,
  type BiddingStateLike,
  type Card,
  type GameMode,
  type GameState,
  type Seat,
  type Trump,
} from './types';

function isValidTrump(value: unknown): value is Trump {
  return typeof value === 'string' && (TRUMPS as readonly string[]).includes(value);
}

/**
 * Pure predicate determining whether (newBid, newTrump) legally overcalls
 * (currentHighBid, currentTrump) under Israeli Whist rules.
 */
export function canChangeTrump(
  currentHighBid: number,
  currentTrump: Trump,
  newBid: number,
  newTrump: Trump,
  minBid: number,
  suitHierarchyEnabled: boolean,
): boolean {
  if (!Number.isInteger(newBid) || newBid < 0 || newBid > 13) {
    return false;
  }
  if (!isValidTrump(newTrump) || !isValidTrump(currentTrump)) {
    return false;
  }
  if (newTrump === currentTrump) {
    return false;
  }

  const minForNew = newTrump === 'NT' ? Math.max(MIN_NT_BID, minBid) : minBid;
  if (newBid < minForNew) {
    return false;
  }

  if (newBid > currentHighBid) {
    return true;
  }
  if (newBid < currentHighBid) {
    return false;
  }

  // Equal trick count: newBid === currentHighBid
  if (newTrump === 'NT') {
    return true;
  }
  if (currentTrump === 'NT') {
    return false;
  }
  if (!suitHierarchyEnabled) {
    return false;
  }

  return SUIT_RANK[newTrump] > SUIT_RANK[currentTrump];
}

/**
 * Returns the forbidden keepTrump bid (Rule of 13) for `seat`, or `null` if none applies.
 * Applies ONLY when in `bidding_contract`, `seat` has not bid yet, and the other 3 seats all have bids.
 */
export function getForbiddenKeepBid(stateOrView: BiddingStateLike, seat: Seat): number | null {
  if (stateOrView.phase !== 'bidding_contract') {
    return null;
  }
  if (stateOrView.bids[seat] !== null) {
    return null;
  }

  let otherSum = 0;
  for (const s of SEATS) {
    if (s === seat) continue;
    const b = stateOrView.bids[s];
    if (b === null) {
      return null;
    }
    otherSum += b;
  }

  const forbidden = 13 - otherSum;
  return forbidden >= 0 && forbidden <= 13 ? forbidden : null;
}

/**
 * Returns all legal BidActions for `seat` in deterministic order.
 */
export function getLegalBidActions(stateOrView: BiddingStateLike, seat: Seat): BidAction[] {
  if (stateOrView.currentTurn !== seat) {
    return [];
  }

  if (stateOrView.phase === 'bidding_opening') {
    const actions: BidAction[] = [{ type: 'pass', seat }];
    for (let tricks = stateOrView.minBid; tricks <= 13; tricks++) {
      for (const trump of TRUMPS) {
        const minForTrump = trump === 'NT' ? Math.max(MIN_NT_BID, stateOrView.minBid) : stateOrView.minBid;
        if (tricks >= minForTrump) {
          actions.push({ type: 'openBid', seat, tricks, trump });
        }
      }
    }
    return actions;
  }

  if (stateOrView.phase === 'bidding_contract') {
    if (stateOrView.bids[seat] !== null) {
      return [];
    }
    if (stateOrView.currentTrump === null || stateOrView.currentHighBid === null) {
      return [];
    }

    const actions: BidAction[] = [];
    const forbidden = getForbiddenKeepBid(stateOrView, seat);

    for (let tricks = 0; tricks <= 13; tricks++) {
      if (tricks !== forbidden) {
        actions.push({ type: 'keepTrump', seat, tricks });
      }
    }

    for (let tricks = stateOrView.currentHighBid; tricks <= 13; tricks++) {
      for (const trump of TRUMPS) {
        if (
          canChangeTrump(
            stateOrView.currentHighBid,
            stateOrView.currentTrump,
            tricks,
            trump,
            stateOrView.minBid,
            stateOrView.settings.suitHierarchyEnabled,
          )
        ) {
          actions.push({ type: 'changeTrump', seat, tricks, trump });
        }
      }
    }

    return actions;
  }

  return [];
}

export function applyPass(state: GameState, seat: Seat): GameState {
  const newHistory = [
    ...state.biddingHistory,
    {
      seat,
      action: { type: 'pass' as const, seat },
      frischCount: state.frischCount,
    },
  ];
  const newOpeningPasses = state.openingPasses + 1;

  if (newOpeningPasses < 4) {
    return {
      ...state,
      openingPasses: newOpeningPasses,
      currentTurn: nextSeat(seat),
      biddingHistory: newHistory,
    };
  }

  // All 4 players passed
  if (state.frischCount < MAX_FRISCH_ROUNDS) {
    return {
      ...state,
      phase: 'frisch_passing',
      openingPasses: 0,
      currentTurn: nextSeat(state.dealer),
      biddingHistory: newHistory,
      pendingFrischPasses: [null, null, null, null],
    };
  }

  // 3rd Frisch all-pass -> void round and redeal with same dealer & unchanged completedRounds/scores
  const { hands, rngState } = dealHands(state.rngState);
  return {
    ...state,
    phase: 'bidding_opening',
    currentTurn: nextSeat(state.dealer),
    frischCount: 0,
    minBid: MIN_SUIT_BID,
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
    lastRoundCancelled: true,
    hands,
    pendingFrischPasses: [null, null, null, null],
    lastFrischPassed: [[], [], [], []],
    rngState,
  };
}

export function applyOpenBid(
  state: GameState,
  seat: Seat,
  tricks: number,
  trump: Trump,
): GameState {
  if (!isValidTrump(trump)) {
    throw new EngineError('ILLEGAL_BID', `Invalid trump: ${String(trump)}`);
  }
  const minForTrump = trump === 'NT' ? Math.max(MIN_NT_BID, state.minBid) : state.minBid;
  if (!Number.isInteger(tricks) || tricks < minForTrump || tricks > 13) {
    throw new EngineError(
      'ILLEGAL_BID',
      `Opening bid (${tricks}, ${trump}) must be an integer between ${minForTrump} and 13`,
    );
  }

  const nextBids: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  nextBids[seat] = tricks;

  return {
    ...state,
    phase: 'bidding_contract',
    hasTrump: true,
    currentTrump: trump,
    currentHighBid: tricks,
    declarer: seat,
    bids: nextBids,
    openingPasses: 0,
    lastRoundCancelled: false,
    currentTurn: nextSeat(seat),
    biddingHistory: [
      ...state.biddingHistory,
      {
        seat,
        action: { type: 'openBid', seat, tricks, trump },
        frischCount: state.frischCount,
      },
    ],
  };
}

export function applyCommitFrischPass(
  state: GameState,
  seat: Seat,
  cards: readonly [Card, Card, Card],
): GameState {
  if (!SEATS.includes(seat)) {
    throw new EngineError('INVALID_FRISCH_PASS', `Invalid seat for Frisch pass: ${String(seat)}`);
  }

  if (state.pendingFrischPasses[seat] !== null) {
    throw new EngineError(
      'FRISCH_ALREADY_COMMITTED',
      `Seat ${seat} has already committed Frisch pass cards`,
    );
  }

  if (!Array.isArray(cards) || cards.length !== FRISCH_PASS_COUNT) {
    throw new EngineError(
      'INVALID_FRISCH_PASS',
      `Frisch pass must contain exactly ${FRISCH_PASS_COUNT} cards`,
    );
  }

  const hand = state.hands[seat];
  const seenIds = new Set<string>();
  const canonicalSelected: Card[] = [];

  for (const card of cards) {
    if (!card || typeof card.id !== 'string') {
      throw new EngineError('INVALID_FRISCH_PASS', 'Invalid card object in Frisch pass');
    }
    if (seenIds.has(card.id)) {
      throw new EngineError('INVALID_FRISCH_PASS', `Duplicate card in Frisch pass: ${card.id}`);
    }
    const inHand = hand.find(
      (c) => c.id === card.id && c.suit === card.suit && c.rank === card.rank,
    );
    if (!inHand) {
      throw new EngineError(
        'INVALID_FRISCH_PASS',
        `Card ${card.id} is not in seat ${seat}'s hand`,
      );
    }
    seenIds.add(card.id);
    canonicalSelected.push(inHand);
  }

  const nextPending: [
    readonly [Card, Card, Card] | null,
    readonly [Card, Card, Card] | null,
    readonly [Card, Card, Card] | null,
    readonly [Card, Card, Card] | null,
  ] = [
    state.pendingFrischPasses[0],
    state.pendingFrischPasses[1],
    state.pendingFrischPasses[2],
    state.pendingFrischPasses[3],
  ];
  nextPending[seat] = [canonicalSelected[0], canonicalSelected[1], canonicalSelected[2]];

  const allCommitted = nextPending.every((entry) => entry !== null);
  if (!allCommitted) {
    // Strictly blind: do NOT modify state.hands until all 4 seats commit
    return {
      ...state,
      pendingFrischPasses: nextPending,
    };
  }

  // Simultaneous clockwise (left) pass: seat s passes to (s+1)%4 and receives from (s+3)%4
  const committed = nextPending as [
    readonly [Card, Card, Card],
    readonly [Card, Card, Card],
    readonly [Card, Card, Card],
    readonly [Card, Card, Card],
  ];

  const newHands = SEATS.map((s) => {
    const outgoingIds = new Set(committed[s].map((c) => c.id));
    const incoming = committed[prevSeat(s)];
    const remaining = state.hands[s].filter((c) => !outgoingIds.has(c.id));
    return sortHand([...remaining, ...incoming]);
  }) as unknown as readonly [readonly Card[], readonly Card[], readonly Card[], readonly Card[]];

  const newFrischCount = state.frischCount + 1;
  const newMinBid = state.settings.frischEscalatingMin
    ? MIN_SUIT_BID + newFrischCount
    : MIN_SUIT_BID;

  return {
    ...state,
    phase: 'bidding_opening',
    hands: newHands,
    pendingFrischPasses: [null, null, null, null],
    lastFrischPassed: [committed[0], committed[1], committed[2], committed[3]],
    frischCount: newFrischCount,
    minBid: newMinBid,
    openingPasses: 0,
    currentTurn: nextSeat(state.dealer),
  };
}

export function applyKeepTrump(state: GameState, seat: Seat, tricks: number): GameState {
  if (state.bids[seat] !== null) {
    throw new EngineError('BID_ALREADY_SET', `Seat ${seat} already has a valid contract bid`);
  }
  if (!Number.isInteger(tricks) || tricks < 0 || tricks > 13) {
    throw new EngineError('ILLEGAL_BID', `Contract bid must be an integer 0..13, got ${tricks}`);
  }
  if (state.currentHighBid === null || state.declarer === null) {
    throw new EngineError('INVALID_STATE', 'Missing currentHighBid or declarer in bidding_contract');
  }

  const forbidden = getForbiddenKeepBid(state, seat);
  if (forbidden !== null && tricks === forbidden) {
    throw new EngineError(
      'RULE_OF_13_VIOLATION',
      `Seat ${seat} cannot keep trump with bid ${tricks} because total bids would equal 13`,
    );
  }

  const nextBids: [number | null, number | null, number | null, number | null] = [
    state.bids[0],
    state.bids[1],
    state.bids[2],
    state.bids[3],
  ];
  nextBids[seat] = tricks;

  // Invariant #5: update currentHighBid to max, preserve declarer & currentTrump
  const nextHighBid = Math.max(state.currentHighBid, tricks);
  const nextHistory = [
    ...state.biddingHistory,
    {
      seat,
      action: { type: 'keepTrump' as const, seat, tricks },
      frischCount: state.frischCount,
    },
  ];

  const allBidsSet = nextBids.every((b) => b !== null);
  if (allBidsSet) {
    const sum =
      (nextBids[0] as number) +
      (nextBids[1] as number) +
      (nextBids[2] as number) +
      (nextBids[3] as number);
    const gameMode: GameMode = sum > 13 ? 'up' : 'down';

    return {
      ...state,
      phase: 'trick_play',
      bids: nextBids,
      currentHighBid: nextHighBid,
      gameMode,
      currentTurn: state.declarer,
      trickIndex: 0,
      currentTrick: [],
      completedTricks: [],
      tricksWon: [0, 0, 0, 0],
      biddingHistory: nextHistory,
    };
  }

  return {
    ...state,
    bids: nextBids,
    currentHighBid: nextHighBid,
    currentTurn: nextSeat(seat),
    biddingHistory: nextHistory,
  };
}

export function applyChangeTrump(
  state: GameState,
  seat: Seat,
  tricks: number,
  trump: Trump,
): GameState {
  if (state.bids[seat] !== null) {
    throw new EngineError('BID_ALREADY_SET', `Seat ${seat} already has a valid contract bid`);
  }
  if (state.currentHighBid === null || state.currentTrump === null) {
    throw new EngineError(
      'INVALID_STATE',
      'Missing currentHighBid or currentTrump in bidding_contract',
    );
  }
  if (
    !canChangeTrump(
      state.currentHighBid,
      state.currentTrump,
      tricks,
      trump,
      state.minBid,
      state.settings.suitHierarchyEnabled,
    )
  ) {
    throw new EngineError(
      'ILLEGAL_BID',
      `Illegal trump change (${tricks}, ${trump}) over (${state.currentHighBid}, ${state.currentTrump})`,
    );
  }

  // Invariant #4: reset all other bids to null, update declarer & trump, advance clockwise
  const nextBids: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  nextBids[seat] = tricks;

  return {
    ...state,
    currentTrump: trump,
    currentHighBid: tricks,
    declarer: seat,
    bids: nextBids,
    currentTurn: nextSeat(seat),
    biddingHistory: [
      ...state.biddingHistory,
      {
        seat,
        action: { type: 'changeTrump', seat, tricks, trump },
        frischCount: state.frischCount,
      },
    ],
  };
}
