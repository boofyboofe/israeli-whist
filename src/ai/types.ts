import type {
  BidAction,
  BiddingHistoryEntry,
  Card,
  CompletedTrick,
  GameAction,
  GameMode,
  GameSettings,
  Phase,
  PlayerView,
  Rank,
  Seat,
  Suit,
  TrickPlay,
  Trump,
} from '../engine';

export type {
  BidAction,
  BiddingHistoryEntry,
  Card,
  CompletedTrick,
  GameAction,
  GameMode,
  GameSettings,
  Phase,
  PlayerView,
  Rank,
  Seat,
  Suit,
  TrickPlay,
  Trump,
};

/** Four exact rational play modes derived from RULES.md §5 scoring. */
export type PlayerMode =
  | 'SEEKING'
  | 'AVOIDING_EXACT'
  | 'AVOIDING_OVER'
  | 'SALVAGE_SEEKING';

/** 4 x 13-bit suit masks indexed by SUIT_RANK[suit]: 0=clubs, 1=diamonds, 2=hearts, 3=spades. */
export type SuitMasks = [number, number, number, number];

export type VoidTable = [
  [boolean, boolean, boolean, boolean],
  [boolean, boolean, boolean, boolean],
  [boolean, boolean, boolean, boolean],
  [boolean, boolean, boolean, boolean],
];

export interface ExactKnowledge {
  readonly mySeat: Seat;
  readonly playedMask: SuitMasks;
  readonly knownVoids: VoidTable;
  readonly cardsRemaining: [number, number, number, number];
  readonly knownCardsHeld: [SuitMasks, SuitMasks, SuitMasks, SuitMasks];
  readonly unknownSlots: [number, number, number, number];
  /** Unassigned unseen cards (not played and not deduced to any seat). */
  readonly unseenMask: SuitMasks;
  /** All cards not played and not in myHand (held by opponents, deduced or not). */
  readonly allUnseenByMeMask: SuitMasks;
  readonly unseenCount: [number, number, number, number];
  /** Highest rank (2..14) among opponent-held cards per suit, or 0 if none remain. */
  readonly highestUnseenRank: [number, number, number, number];
  readonly trumpExhausted: boolean;
}

export interface CardBeliefMatrix {
  readonly unassignedIds: readonly number[];
  /** Flat 52 x 4 matrix: probs[numericId * 4 + seat] = P(card held by seat). */
  readonly probs: Float64Array;
}

export interface CanonicalWorld {
  /** Flat 4 x 4 Int32Array: hands[seat * 4 + suitIdx] = 13-bit rank mask. */
  readonly hands: Int32Array;
  readonly weight: number;
  readonly label: string;
}

export interface TrickDistribution {
  readonly mu: number;
  readonly variance: number;
  readonly zeroDanger: number;
  readonly pZero: number;
  /** Length 14: probs[k] = P(K = k) for k = 0..13. */
  readonly probs: readonly number[];
}

export interface TrickEstimatorContext {
  readonly isDeclarer: boolean;
  readonly declarerBid: number | null;
  readonly predictedMode: GameMode | 'unknown';
  readonly knowledge?: ExactKnowledge;
  readonly remainingTricks?: number;
  readonly leadingNow?: boolean;
  /** 0=declarer, 1=behind declarer (left of declarer), 2=across, 3=before declarer (right). */
  readonly relativeToDeclarer?: number;
  /** True if this seat is on opening lead (seat right after dealer / declarer leads in Whist). */
  readonly isOpeningLeader?: boolean;
  /** Sum of already-placed opponent bids under the active trump (v27). */
  readonly otherBidSum?: number;
  /** Number of other seats that have not yet placed a bid under the active trump (v27). */
  readonly unbidOthers?: number;
  /** Number of other seats that have already bid 0 under the active trump (v27). */
  readonly zeroBidOpponents?: number;
  /** Number of Frisch rounds played before this auction (v27). */
  readonly frischCount?: number;
}

export interface OpponentModel {
  readonly seat: Seat;
  readonly bid: number;
  readonly tricksWon: number;
  readonly mode: PlayerMode;
  readonly isLeader: boolean;
  readonly weight: number;
}

export interface UtilityWeights {
  readonly lambdaAvg: number;
  readonly lambdaLead: number;
  readonly leaderSeat: Seat | null;
}

/**
 * Determine the exact rational mode of a player given their contract,
 * tricks won so far, and remaining tricks in the round.
 */
export function getPlayerMode(
  bid: number,
  tricksWon: number,
  remainingTricks: number,
): PlayerMode {
  if (bid === 0) {
    return tricksWon === 0 ? 'AVOIDING_EXACT' : 'SALVAGE_SEEKING';
  }
  if (tricksWon === bid) {
    return 'AVOIDING_EXACT';
  }
  if (tricksWon > bid) {
    return 'AVOIDING_OVER';
  }
  if (tricksWon + remainingTricks < bid) {
    return 'SALVAGE_SEEKING';
  }
  return 'SEEKING';
}

/**
 * Compute 4-player rational utility weights (lambda_avg, lambda_lead, leaderSeat)
 * for a given player perspective, with match-pressure boost near game end.
 */
export function getUtilityWeights(
  scores: readonly [number, number, number, number],
  mySeat: Seat,
  settings: GameSettings,
  roundNumber: number,
  isTiebreaker: boolean,
  activeDisruption: boolean = false,
  matchAwareUtility: boolean = false,
): UtilityWeights {
  let leaderSeat: Seat | null = null;
  let leaderScore = -Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === mySeat) continue;
    const sc = scores[s];
    if (sc > leaderScore) {
      leaderScore = sc;
      leaderSeat = s as Seat;
    }
  }

  let matchPressure = isTiebreaker;
  if (!matchPressure) {
    if (settings.gameEndMode === 'rounds') {
      matchPressure = roundNumber >= settings.targetRounds;
    } else {
      matchPressure = leaderScore >= settings.targetScore - 50;
    }
  }

  let lambdaAvg = activeDisruption ? 0.22 : 0.12;
  let lambdaLead = activeDisruption
    ? matchPressure
      ? 0.38
      : 0.16
    : matchPressure
      ? 0.25
      : 0.08;

  if (matchAwareUtility && leaderSeat !== null) {
    const myScore = scores[mySeat];
    const inLateMatch =
      isTiebreaker ||
      (settings.gameEndMode === 'rounds'
        ? roundNumber >= Math.max(1, settings.targetRounds - 2)
        : Math.max(myScore, leaderScore) >= settings.targetScore - 60);

    if (inLateMatch) {
      const margin = myScore - leaderScore;
      if (margin >= 20) {
        // Comfortably leading: prioritize own contract safety over risky opponent disruption
        lambdaAvg *= 0.65;
        lambdaLead = Math.max(0.05, lambdaLead * 0.75);
      } else if (margin <= -20) {
        // Trailing behind the leader: pressure the leader harder
        lambdaLead = Math.min(0.55, lambdaLead * 1.35 + 0.06);
      }
    }
  }

  return {
    lambdaAvg,
    lambdaLead,
    leaderSeat,
  };
}

/**
 * Compute 4-player rational utility vector U_i = S_i - lambda_avg * avg(S_opp) - lambda_lead * S_leader(i)
 * for all 4 seats simultaneously.
 */
export function computeAllUtilities(
  roundScores: readonly [number, number, number, number],
  cumulativeScores: readonly [number, number, number, number],
  settings: GameSettings,
  roundNumber: number,
  isTiebreaker: boolean,
  out?: Float64Array,
): Float64Array {
  const result = out ?? new Float64Array(4);
  const totalRoundScore =
    roundScores[0] + roundScores[1] + roundScores[2] + roundScores[3];

  for (let i = 0; i < 4; i++) {
    const w = getUtilityWeights(
      cumulativeScores,
      i as Seat,
      settings,
      roundNumber,
      isTiebreaker,
    );
    const avgOpp = (totalRoundScore - roundScores[i]) / 3;
    const leadRoundScore = w.leaderSeat !== null ? roundScores[w.leaderSeat] : 0;
    result[i] =
      roundScores[i] - w.lambdaAvg * avgOpp - w.lambdaLead * leadRoundScore;
  }
  return result;
}
