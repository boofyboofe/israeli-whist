import {
  applyChangeTrump,
  applyCommitFrischPass,
  applyKeepTrump,
  applyOpenBid,
  applyPass,
} from './bidding';
import { DEFAULT_SETTINGS, MIN_SUIT_BID } from './constants';
import { dealHands, nextSeat } from './deck';
import { evaluateGameEnd } from './scoring';
import { applyPlayCard } from './tricks';
import {
  EngineError,
  type GameAction,
  type GameSettings,
  type GameState,
  type MatchCheckpoint,
  type PlayerView,
  type Seat,
} from './types';

function validateSettings(
  settings: Partial<GameSettings> | undefined,
  seed: number | undefined,
): GameSettings {
  const merged: GameSettings = {
    ...DEFAULT_SETTINGS,
    ...settings,
  };

  if (typeof merged.suitHierarchyEnabled !== 'boolean') {
    throw new EngineError('INVALID_SETTINGS', 'suitHierarchyEnabled must be a boolean');
  }
  if (typeof merged.frischEscalatingMin !== 'boolean') {
    throw new EngineError('INVALID_SETTINGS', 'frischEscalatingMin must be a boolean');
  }
  if (merged.gameEndMode !== 'rounds' && merged.gameEndMode !== 'score') {
    throw new EngineError('INVALID_SETTINGS', 'gameEndMode must be "rounds" or "score"');
  }
  if (!Number.isInteger(merged.targetRounds) || merged.targetRounds <= 0) {
    throw new EngineError('INVALID_SETTINGS', 'targetRounds must be a positive integer');
  }
  if (!Number.isInteger(merged.targetScore) || merged.targetScore <= 0) {
    throw new EngineError('INVALID_SETTINGS', 'targetScore must be a positive integer');
  }
  if (seed !== undefined && (typeof seed !== 'number' || !Number.isFinite(seed))) {
    throw new EngineError('INVALID_SETTINGS', 'seed must be a finite number');
  }

  return merged;
}

/**
 * Creates a brand-new immutable GameState and deals Round 1 immediately.
 */
export function createGame(settings?: Partial<GameSettings>, seed?: number): GameState {
  const validatedSettings = validateSettings(settings, seed);
  const normalizedSeed =
    seed !== undefined
      ? seed >>> 0
      : ((Date.now() ^ Math.floor(Math.random() * 0x100000000)) >>> 0);

  const { hands, rngState } = dealHands(normalizedSeed);
  const dealer: Seat = 0;

  return {
    phase: 'bidding_opening',
    settings: validatedSettings,
    dealer,
    currentTurn: nextSeat(dealer),
    roundNumber: 1,
    completedRounds: 0,
    isTiebreaker: false,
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
    scores: [0, 0, 0, 0],
    roundHistory: [],
    lastRoundBreakdown: null,
    lastRoundCancelled: false,
    winnerSeat: null,
    hands,
    pendingFrischPasses: [null, null, null, null],
    lastFrischPassed: [[], [], [], []],
    seed: normalizedSeed,
    rngState,
  };
}

/**
 * Extracts a strictly public, non-secret checkpoint suitable for P2P host migration.
 * Mid-round phases map to `bidding_opening` so the new host redeals the current round.
 */
export function extractCheckpoint(state: GameState, version = 0): MatchCheckpoint {
  const checkpointPhase: MatchCheckpoint['phase'] =
    state.phase === 'round_scoring' || state.phase === 'game_over'
      ? state.phase
      : 'bidding_opening';

  return {
    version,
    phase: checkpointPhase,
    settings: state.settings,
    dealer: state.dealer,
    roundNumber: state.roundNumber,
    completedRounds: state.completedRounds,
    isTiebreaker: state.isTiebreaker,
    scores: [state.scores[0], state.scores[1], state.scores[2], state.scores[3]],
    roundHistory: [...state.roundHistory],
    lastRoundBreakdown: state.lastRoundBreakdown,
    winnerSeat: state.winnerSeat,
  };
}

/**
 * Reconstructs a GameState from a public MatchCheckpoint.
 * For `bidding_opening`, deals fresh hands for the current round with a new seed.
 */
export function createGameFromCheckpoint(
  checkpoint: MatchCheckpoint,
  seed?: number,
): GameState {
  const validatedSettings = validateSettings(checkpoint.settings, seed);
  const normalizedSeed =
    seed !== undefined
      ? seed >>> 0
      : ((Date.now() ^ Math.floor(Math.random() * 0x100000000)) >>> 0);

  if (checkpoint.phase === 'game_over' || checkpoint.phase === 'round_scoring') {
    return {
      phase: checkpoint.phase,
      settings: validatedSettings,
      dealer: checkpoint.dealer,
      currentTurn: nextSeat(checkpoint.dealer),
      roundNumber: checkpoint.roundNumber,
      completedRounds: checkpoint.completedRounds,
      isTiebreaker: checkpoint.isTiebreaker,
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
      scores: [
        checkpoint.scores[0],
        checkpoint.scores[1],
        checkpoint.scores[2],
        checkpoint.scores[3],
      ],
      roundHistory: [...checkpoint.roundHistory],
      lastRoundBreakdown: checkpoint.lastRoundBreakdown,
      lastRoundCancelled: false,
      winnerSeat: checkpoint.winnerSeat,
      hands: [[], [], [], []],
      pendingFrischPasses: [null, null, null, null],
      lastFrischPassed: [[], [], [], []],
      seed: normalizedSeed,
      rngState: normalizedSeed,
    };
  }

  const { hands, rngState } = dealHands(normalizedSeed);
  return {
    phase: 'bidding_opening',
    settings: validatedSettings,
    dealer: checkpoint.dealer,
    currentTurn: nextSeat(checkpoint.dealer),
    roundNumber: checkpoint.roundNumber,
    completedRounds: checkpoint.completedRounds,
    isTiebreaker: checkpoint.isTiebreaker,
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
    scores: [
      checkpoint.scores[0],
      checkpoint.scores[1],
      checkpoint.scores[2],
      checkpoint.scores[3],
    ],
    roundHistory: [...checkpoint.roundHistory],
    lastRoundBreakdown: checkpoint.lastRoundBreakdown,
    lastRoundCancelled: false,
    winnerSeat: null,
    hands,
    pendingFrischPasses: [null, null, null, null],
    lastFrischPassed: [[], [], [], []],
    seed: normalizedSeed,
    rngState,
  };
}

function applyAdvanceRound(state: GameState): GameState {
  const evaluation = evaluateGameEnd(state);
  if (evaluation.isGameOver) {
    return {
      ...state,
      phase: 'game_over',
      winnerSeat: evaluation.winnerSeat,
    };
  }

  const nextDealer = nextSeat(state.dealer);
  const { hands, rngState } = dealHands(state.rngState);

  return {
    ...state,
    phase: 'bidding_opening',
    dealer: nextDealer,
    currentTurn: nextSeat(nextDealer),
    roundNumber: state.completedRounds + 1,
    isTiebreaker: evaluation.shouldStartTiebreaker,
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
    lastRoundCancelled: false,
    hands,
    pendingFrischPasses: [null, null, null, null],
    lastFrischPassed: [[], [], [], []],
    rngState,
  };
}

/**
 * Pure immutable state transition dispatcher. Throws typed EngineError on any illegal action.
 */
export function applyAction(state: GameState, action: GameAction): GameState {
  if (!action || typeof action !== 'object') {
    throw new EngineError('INVALID_STATE', 'Action must be a non-null object');
  }

  switch (action.type) {
    case 'pass': {
      if (state.phase !== 'bidding_opening') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "pass" is not allowed in phase "${state.phase}"`,
        );
      }
      if (action.seat !== state.currentTurn) {
        throw new EngineError(
          'NOT_YOUR_TURN',
          `Expected seat ${state.currentTurn} to act, got seat ${action.seat}`,
        );
      }
      return applyPass(state, action.seat);
    }

    case 'openBid': {
      if (state.phase !== 'bidding_opening') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "openBid" is not allowed in phase "${state.phase}"`,
        );
      }
      if (action.seat !== state.currentTurn) {
        throw new EngineError(
          'NOT_YOUR_TURN',
          `Expected seat ${state.currentTurn} to act, got seat ${action.seat}`,
        );
      }
      return applyOpenBid(state, action.seat, action.tricks, action.trump);
    }

    case 'commitFrischPass': {
      if (state.phase !== 'frisch_passing') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "commitFrischPass" is not allowed in phase "${state.phase}"`,
        );
      }
      return applyCommitFrischPass(state, action.seat, action.cards);
    }

    case 'keepTrump': {
      if (state.phase !== 'bidding_contract') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "keepTrump" is not allowed in phase "${state.phase}"`,
        );
      }
      if (action.seat !== state.currentTurn) {
        throw new EngineError(
          'NOT_YOUR_TURN',
          `Expected seat ${state.currentTurn} to act, got seat ${action.seat}`,
        );
      }
      return applyKeepTrump(state, action.seat, action.tricks);
    }

    case 'changeTrump': {
      if (state.phase !== 'bidding_contract') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "changeTrump" is not allowed in phase "${state.phase}"`,
        );
      }
      if (action.seat !== state.currentTurn) {
        throw new EngineError(
          'NOT_YOUR_TURN',
          `Expected seat ${state.currentTurn} to act, got seat ${action.seat}`,
        );
      }
      return applyChangeTrump(state, action.seat, action.tricks, action.trump);
    }

    case 'playCard': {
      if (state.phase !== 'trick_play') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "playCard" is not allowed in phase "${state.phase}"`,
        );
      }
      if (action.seat !== state.currentTurn) {
        throw new EngineError(
          'NOT_YOUR_TURN',
          `Expected seat ${state.currentTurn} to act, got seat ${action.seat}`,
        );
      }
      return applyPlayCard(state, action.seat, action.card);
    }

    case 'advanceRound': {
      if (state.phase !== 'round_scoring') {
        throw new EngineError(
          'WRONG_PHASE',
          `Action "advanceRound" is not allowed in phase "${state.phase}"`,
        );
      }
      return applyAdvanceRound(state);
    }

    default: {
      const unknownType = (action as { type?: unknown }).type;
      throw new EngineError('INVALID_STATE', `Unknown action type: ${String(unknownType)}`);
    }
  }
}

/**
 * Projects a strictly information-isolated PlayerView for `seat`.
 * Never exposes opponents' hands, unrevealed incoming Frisch cards, or PRNG internals.
 */
export function getPlayerView(state: GameState, seat: Seat): PlayerView {
  const myFrischPassed = state.pendingFrischPasses[seat] ?? state.lastFrischPassed[seat];

  return {
    phase: state.phase,
    settings: state.settings,
    mySeat: seat,
    myHand: [...state.hands[seat]],
    handCounts: [
      state.hands[0].length,
      state.hands[1].length,
      state.hands[2].length,
      state.hands[3].length,
    ],
    dealer: state.dealer,
    currentTurn: state.currentTurn,
    roundNumber: state.roundNumber,
    completedRounds: state.completedRounds,
    isTiebreaker: state.isTiebreaker,
    frischCount: state.frischCount,
    minBid: state.minBid,
    hasCommittedFrisch: [
      state.pendingFrischPasses[0] !== null,
      state.pendingFrischPasses[1] !== null,
      state.pendingFrischPasses[2] !== null,
      state.pendingFrischPasses[3] !== null,
    ],
    frischPassedByMe: [...myFrischPassed],
    hasTrump: state.hasTrump,
    currentTrump: state.currentTrump,
    currentHighBid: state.currentHighBid,
    declarer: state.declarer,
    bids: [state.bids[0], state.bids[1], state.bids[2], state.bids[3]],
    openingPasses: state.openingPasses,
    biddingHistory: [...state.biddingHistory],
    gameMode: state.gameMode,
    trickIndex: state.trickIndex,
    currentTrick: [...state.currentTrick],
    completedTricks: [...state.completedTricks],
    tricksWon: [
      state.tricksWon[0],
      state.tricksWon[1],
      state.tricksWon[2],
      state.tricksWon[3],
    ],
    scores: [state.scores[0], state.scores[1], state.scores[2], state.scores[3]],
    roundHistory: [...state.roundHistory],
    lastRoundBreakdown: state.lastRoundBreakdown,
    lastRoundCancelled: state.lastRoundCancelled,
    winnerSeat: state.winnerSeat,
  };
}
