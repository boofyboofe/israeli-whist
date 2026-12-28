import { SEATS } from './constants';
import {
  EngineError,
  type GameMode,
  type GameState,
  type RoundScoreBreakdown,
  type Seat,
} from './types';

/**
 * Calculates a single player's round score delta per RULES.md §5:
 * - bid >= 1, tricksWon === bid: bid^2 + 10
 * - bid >= 1, tricksWon !== bid: -10 * |tricksWon - bid|
 * - bid === 0, tricksWon === 0: +50 (down) or +25 (up)
 * - bid === 0, tricksWon >= 1: -50 + 10 * (tricksWon - 1)
 */
export function calculatePlayerScore(
  bid: number,
  tricksWon: number,
  gameMode: GameMode,
): number {
  if (!Number.isInteger(bid) || bid < 0 || bid > 13) {
    throw new EngineError('INVALID_STATE', `Invalid bid for scoring: ${bid}`);
  }
  if (!Number.isInteger(tricksWon) || tricksWon < 0 || tricksWon > 13) {
    throw new EngineError('INVALID_STATE', `Invalid tricksWon for scoring: ${tricksWon}`);
  }

  if (bid === 0) {
    if (tricksWon === 0) {
      return gameMode === 'down' ? 50 : 25;
    }
    return -50 + 10 * (tricksWon - 1);
  }

  if (tricksWon === bid) {
    return bid * bid + 10;
  }

  return -10 * Math.abs(tricksWon - bid);
}

/**
 * Computes round score deltas for all 4 seats.
 * Note: "All-fail" rounds are scored normally (Invariant #9 — never zeroed).
 */
export function scoreRound(
  bids: readonly [number, number, number, number],
  tricksWon: readonly [number, number, number, number],
  gameMode: GameMode,
): readonly [number, number, number, number] {
  return [
    calculatePlayerScore(bids[0], tricksWon[0], gameMode),
    calculatePlayerScore(bids[1], tricksWon[1], gameMode),
    calculatePlayerScore(bids[2], tricksWon[2], gameMode),
    calculatePlayerScore(bids[3], tricksWon[3], gameMode),
  ];
}

export function buildRoundBreakdown(
  state: GameState,
  finalTricksWon: readonly [number, number, number, number],
): RoundScoreBreakdown {
  if (
    state.currentTrump === null ||
    state.declarer === null ||
    state.gameMode === null ||
    state.bids[0] === null ||
    state.bids[1] === null ||
    state.bids[2] === null ||
    state.bids[3] === null
  ) {
    throw new EngineError(
      'INVALID_STATE',
      'Cannot build round breakdown without finalized trump, declarer, gameMode, and all 4 bids',
    );
  }

  const finalBids: readonly [number, number, number, number] = [
    state.bids[0],
    state.bids[1],
    state.bids[2],
    state.bids[3],
  ];

  const deltas = scoreRound(finalBids, finalTricksWon, state.gameMode);
  const cumulativeScores: readonly [number, number, number, number] = [
    state.scores[0] + deltas[0],
    state.scores[1] + deltas[1],
    state.scores[2] + deltas[2],
    state.scores[3] + deltas[3],
  ];

  return {
    roundNumber: state.roundNumber,
    isTiebreaker: state.isTiebreaker,
    trump: state.currentTrump,
    declarer: state.declarer,
    gameMode: state.gameMode,
    bids: finalBids,
    tricksWon: finalTricksWon,
    deltas,
    cumulativeScores,
  };
}

export interface GameEndEvaluation {
  readonly isGameOver: boolean;
  readonly winnerSeat: Seat | null;
  readonly shouldStartTiebreaker: boolean;
}

/**
 * Evaluates whether the game ends, starts/continues tiebreaker rounds, or continues normal rounds.
 */
export function evaluateGameEnd(state: GameState): GameEndEvaluation {
  const maxScore = Math.max(...state.scores);
  const endConditionMet =
    state.isTiebreaker ||
    (state.settings.gameEndMode === 'rounds'
      ? state.completedRounds >= state.settings.targetRounds
      : maxScore >= state.settings.targetScore);

  if (!endConditionMet) {
    return {
      isGameOver: false,
      winnerSeat: null,
      shouldStartTiebreaker: false,
    };
  }

  const leaders = SEATS.filter((seat) => state.scores[seat] === maxScore);
  if (leaders.length === 1) {
    return {
      isGameOver: true,
      winnerSeat: leaders[0],
      shouldStartTiebreaker: false,
    };
  }

  return {
    isGameOver: false,
    winnerSeat: null,
    shouldStartTiebreaker: true,
  };
}
