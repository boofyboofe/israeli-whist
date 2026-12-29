import {
  SUIT_RANK,
  calculatePlayerScore,
  getLegalBidActions,
  type BidAction,
  type GameMode,
  type PlayerView,
  type Trump,
} from '../engine';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import {
  blendWithBidConditionedRollout,
  blendWithCalibratedRollout,
  blendWithRolloutEstimate,
} from './rolloutBidding';
import { estimateTrickDistribution } from './trickEstimator';
import type { TrickDistribution } from './types';

const OVERCALL_MARGIN = 3.0;

function trumpTiePriority(trump: Trump): number {
  if (trump === 'NT') return 4;
  return SUIT_RANK[trump]; // spades=3, hearts=2, diamonds=1, clubs=0
}

function actionTypePriority(type: BidAction['type']): number {
  switch (type) {
    case 'keepTrump':
      return 3;
    case 'changeTrump':
      return 2;
    case 'openBid':
      return 2;
    case 'pass':
      return 1;
  }
}

/**
 * Compare two BidActions for canonical tie-breaking.
 * Returns true if `a` is preferred over `b` on an EV tie.
 */
function isPreferredTieBreak(a: BidAction, b: BidAction): boolean {
  const pa = actionTypePriority(a.type);
  const pb = actionTypePriority(b.type);
  if (pa !== pb) return pa > pb;

  if (a.type === 'pass' || b.type === 'pass') return false;

  if (a.tricks !== b.tricks) {
    return a.tricks < b.tricks; // Lower trick count preferred on tie
  }

  if (
    (a.type === 'openBid' || a.type === 'changeTrump') &&
    (b.type === 'openBid' || b.type === 'changeTrump')
  ) {
    return trumpTiePriority(a.trump) > trumpTiePriority(b.trump); // NT > S > H > D > C
  }

  return false;
}

/**
 * Exact expected score E[S(bid, K, pDown)] using RULES.md §5 scoring.
 */
export function computeBidEV(
  dist: TrickDistribution,
  bid: number,
  pDown: number,
): number {
  if (bid === 0) {
    const p0 = dist.pZero;
    const makeScore =
      pDown * calculatePlayerScore(0, 0, 'down') +
      (1 - pDown) * calculatePlayerScore(0, 0, 'up');

    let failTailSum = 0;
    for (let k = 1; k <= 13; k++) {
      failTailSum += dist.probs[k];
    }

    let failEV = 0;
    if (failTailSum > 1e-12) {
      for (let k = 1; k <= 13; k++) {
        const condP = dist.probs[k] / failTailSum;
        failEV += condP * calculatePlayerScore(0, k, 'down');
      }
    } else {
      failEV = calculatePlayerScore(0, 1, 'down');
    }

    return p0 * makeScore + (1 - p0) * failEV;
  }

  // For bid >= 1, Up and Down scoring are identical
  let ev = 0;
  for (let k = 0; k <= 13; k++) {
    const pk = dist.probs[k];
    if (pk > 0) {
      ev += pk * calculatePlayerScore(bid, k, 'down');
    }
  }
  return ev;
}

/**
 * Deterministically estimate P(Down) = P(sum of all 4 bids < 13)
 * when some seats have not yet bid under the active trump.
 */
function estimatePDown(
  knownSum: number,
  unbidCount: number,
  myCandidateBid: number,
  calibrated: boolean = false,
  myExpectedTricks?: number,
): number {
  if (unbidCount === 0) {
    return knownSum + myCandidateBid < 13 ? 1.0 : 0.0;
  }
  if (!calibrated) {
    // Average remaining bid per unbid opponent is ~2.9 tricks
    const expectedTotal = knownSum + myCandidateBid + unbidCount * 2.9;
    const diff = expectedTotal - 13.0;
    return 1.0 / (1.0 + Math.exp(diff * 0.85));
  }
  // Hand-aware remaining trick expectation blended with table prior
  const myStrength = myExpectedTricks ?? myCandidateBid;
  const remainingPool = Math.max(0, 13.0 - knownSum - myStrength);
  const perOppFromPool = remainingPool / (unbidCount + 0.35);
  const perOpp = 0.65 * perOppFromPool + 0.35 * 2.9;
  const expectedTotal = knownSum + myCandidateBid + unbidCount * perOpp;
  const diff = expectedTotal - 13.0;
  return 1.0 / (1.0 + Math.exp(diff * 0.9));
}

/**
 * Late-match risk/upside adjustment for matchAwareBidding (v9).
 * Leaders reduce variance; trailers seek high-upside shots when behind.
 */
function adjustForMatchScore(
  view: PlayerView,
  dist: TrickDistribution,
  bid: number,
  pDown: number,
  baseEV: number,
): number {
  const myScore = view.scores[view.mySeat];
  let bestOppScore = -Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === view.mySeat) continue;
    if (view.scores[s] > bestOppScore) bestOppScore = view.scores[s];
  }

  const inLateMatch =
    view.isTiebreaker ||
    (view.settings.gameEndMode === 'rounds'
      ? view.roundNumber >= Math.max(1, view.settings.targetRounds - 1)
      : Math.max(myScore, bestOppScore) >= view.settings.targetScore - 45);

  if (!inLateMatch) return baseEV;

  const leadMargin = myScore - bestOppScore;
  if (Math.abs(leadMargin) < 15) return baseEV;

  const modeForScore: GameMode = pDown >= 0.5 ? 'down' : 'up';
  const makeScore = calculatePlayerScore(bid, bid, modeForScore);

  if (leadMargin >= 15) {
    // Leader: compute score variance and penalize risky swings (especially 0-bids & stretched high bids)
    let variance = 0;
    if (bid === 0) {
      const p0 = dist.pZero;
      const failApprox = -40;
      const mean = p0 * makeScore + (1 - p0) * failApprox;
      variance =
        p0 * (makeScore - mean) * (makeScore - mean) +
        (1 - p0) * (failApprox - mean) * (failApprox - mean);
    } else {
      for (let k = 0; k <= 13; k++) {
        const pk = dist.probs[k];
        if (pk > 0) {
          const sk = calculatePlayerScore(bid, k, 'down');
          const d = sk - baseEV;
          variance += pk * d * d;
        }
      }
    }
    return baseEV - 0.1 * Math.sqrt(Math.max(0, variance));
  }

  // Trailer: reward high-payoff contracts that can close the gap
  const deficit = -leadMargin;
  const pMake = bid === 0 ? dist.pZero : dist.probs[bid];
  const upside = Math.max(0, makeScore - deficit * 0.45);
  return baseEV + 0.12 * upside * pMake;
}

/**
 * Unified deterministic EV bidding engine.
 * Scores strictly over candidates returned by getLegalBidActions(view, view.mySeat).
 */
export function chooseBid(
  view: PlayerView,
  config: AiConfig = BASELINE_AI_CONFIG,
): BidAction {
  const calibrated = config.calibratedBidding;
  const useMatch = config.matchAwareBidding;
  const useRollout = config.rolloutBidding;
  const useTableAware = config.tableAwareBidding;
  const useCalibratedRollout = config.calibratedRolloutBidding;
  const usePositional = config.positionalAndLastBidderBidding;
  const useTableV27 =
    config.tableConditionedBiddingV27 || config.tableConditionedBiddingV33;
  const useHandAwarePDown = calibrated || useTableV27;
  const dealsOverride = config.biddingDealsOverride;
  const legalActions = getLegalBidActions(view, view.mySeat);
  if (legalActions.length === 0) {
    throw new Error(
      `No legal bid actions available for seat ${view.mySeat} in phase ${view.phase}`,
    );
  }

  const estimateWithOptionalRollout = (
    trump: Trump,
    isDeclarer: boolean,
    declarerBid: number | null,
    predictedMode: GameMode | 'unknown',
    cache: Map<string, TrickDistribution>,
    key: string,
    auctionCtx?: {
      otherBidSum: number;
      unbidOthers: number;
      zeroBidOpponents: number;
    },
  ): TrickDistribution => {
    const hit = cache.get(key);
    if (hit) return hit;
    const declSeat = isDeclarer ? view.mySeat : view.declarer;
    const relativeToDeclarer =
      (usePositional || useTableV27) && declSeat !== null
        ? (view.mySeat - declSeat + 4) & 3
        : undefined;
    const isOpeningLeader =
      (usePositional || useTableV27) && declSeat !== null
        ? view.mySeat === ((declSeat + 1) & 3)
        : undefined;
    const base = estimateTrickDistribution(
      view.myHand,
      trump,
      {
        isDeclarer,
        declarerBid,
        predictedMode,
        relativeToDeclarer,
        isOpeningLeader,
        otherBidSum: auctionCtx?.otherBidSum ?? 0,
        unbidOthers: auctionCtx?.unbidOthers ?? 3,
        zeroBidOpponents: auctionCtx?.zeroBidOpponents ?? 0,
        frischCount: view.frischCount,
      },
      config,
    );
    const finalDist =
      dealsOverride === 0
        ? base
        : useCalibratedRollout
          ? blendWithCalibratedRollout(
              view.myHand,
              trump,
              view.mySeat,
              isDeclarer ? view.mySeat : view.declarer,
              view.bids,
              isDeclarer,
              predictedMode,
              base,
              dealsOverride ?? 16,
              config.smartDisruptionRollout,
            )
          : useTableAware
            ? blendWithBidConditionedRollout(
                view.myHand,
                trump,
                view.mySeat,
                isDeclarer ? view.mySeat : view.declarer,
                view.bids,
                isDeclarer,
                predictedMode,
                base,
              )
            : useRollout
              ? blendWithRolloutEstimate(view.myHand, trump, isDeclarer, base)
              : base;
    cache.set(key, finalDist);
    return finalDist;
  };

  if (view.phase === 'bidding_opening') {
    const passAction = legalActions.find((a) => a.type === 'pass');
    const isFourthSeat = view.openingPasses === 3;

    const ntCache = new Map<string, TrickDistribution>();
    const ntDist = estimateWithOptionalRollout(
      'NT',
      false,
      null,
      'unknown',
      ntCache,
      'NT-false',
    );
    const zeroBidEV = computeBidEV(ntDist, 0, 0.45);

    let passThreshold = isFourthSeat ? 6.0 : 10.0;
    if (view.frischCount >= 3 && isFourthSeat) {
      // Passing on 4th seat after 3rd Frisch cancels the round (EV 0)
      passThreshold = 2.0;
    } else {
      passThreshold += 0.5 * Math.max(0, zeroBidEV - 10.0);
    }

    const distCache = new Map<string, TrickDistribution>();
    let bestOpen: BidAction | null = null;
    let bestOpenEV = -Infinity;

    for (let i = 0; i < legalActions.length; i++) {
      const act = legalActions[i];
      if (act.type !== 'openBid') continue;

      const dist = estimateWithOptionalRollout(
        act.trump,
        true,
        act.tricks,
        'unknown',
        distCache,
        act.trump,
      );

      // Filter speculative overbids
      if (act.tricks > dist.mu + 1.2) continue;

      const pDown = estimatePDown(0, 3, act.tricks, useHandAwarePDown, dist.mu);
      const rawEV = computeBidEV(dist, act.tricks, pDown);
      const ev = useMatch
        ? adjustForMatchScore(view, dist, act.tricks, pDown, rawEV)
        : rawEV;

      if (
        bestOpen === null ||
        ev > bestOpenEV + 1e-9 ||
        (Math.abs(ev - bestOpenEV) <= 1e-9 && isPreferredTieBreak(act, bestOpen))
      ) {
        bestOpen = act;
        bestOpenEV = ev;
      }
    }

    if (bestOpen !== null && bestOpenEV >= passThreshold) {
      return bestOpen;
    }

    if (passAction) {
      return passAction;
    }
    return legalActions[0];
  }

  // Post-trump: bidding_contract
  const currentTrump = view.currentTrump;
  if (currentTrump === null) {
    throw new Error('bidding_contract phase missing currentTrump');
  }

  let otherBidCount = 0;
  let otherBidSum = 0;
  let zeroBidOpponents = 0;
  for (let s = 0; s < 4; s++) {
    if (s === view.mySeat) continue;
    const b = view.bids[s];
    if (b !== null) {
      otherBidCount++;
      otherBidSum += b;
      if (b === 0) zeroBidOpponents++;
    }
  }
  const unbidOthers = 3 - otherBidCount;
  const keepAuctionCtx = { otherBidSum, unbidOthers, zeroBidOpponents };

  const keepDistCache = new Map<string, TrickDistribution>();
  const changeDistCache = new Map<string, TrickDistribution>();

  // Base estimate for dynamic pDown (when calibrated or v27)
  const baseKeepDist = useHandAwarePDown
    ? estimateWithOptionalRollout(
        currentTrump,
        false,
        view.currentHighBid,
        'unknown',
        keepDistCache,
        'unknown',
        keepAuctionCtx,
      )
    : undefined;

  let bestAction: BidAction | null = null;
  let bestEV = -Infinity;

  for (let i = 0; i < legalActions.length; i++) {
    const act = legalActions[i];
    let ev: number;

    if (act.type === 'keepTrump') {
      const pDown = estimatePDown(
        otherBidSum,
        unbidOthers,
        act.tricks,
        useHandAwarePDown,
        baseKeepDist?.mu,
      );
      const predictedMode: GameMode | 'unknown' =
        pDown >= 0.55 ? 'down' : pDown <= 0.45 ? 'up' : 'unknown';

      const dist = estimateWithOptionalRollout(
        currentTrump,
        false,
        view.currentHighBid,
        predictedMode,
        keepDistCache,
        predictedMode,
        keepAuctionCtx,
      );

      const rawEV = computeBidEV(dist, act.tricks, pDown);
      let adjusted = useMatch
        ? adjustForMatchScore(view, dist, act.tricks, pDown, rawEV)
        : rawEV;

      // v19: Last-bidder Up/Down tactical adjustment against live 0-bidders
      if (usePositional && unbidOthers === 0 && zeroBidOpponents > 0) {
        const pushesToDown = otherBidSum + act.tricks < 13;
        if (act.tricks > 0) {
          // In Down, opponent 0-bid make bonus jumps from +25 to +50; pushing to Up caps it.
          // Bounded bonus/penalty so we never throw away our own high-EV contract.
          adjusted += pushesToDown
            ? -2.8 * zeroBidOpponents
            : 2.2 * zeroBidOpponents;
        }
      }
      ev = adjusted;
    } else if (act.type === 'changeTrump') {
      const dist = estimateWithOptionalRollout(
        act.trump,
        true,
        act.tricks,
        'unknown',
        changeDistCache,
        act.trump,
      );

      // Filter speculative overbids
      if (act.tricks > dist.mu + 0.9) continue;

      const pDown = estimatePDown(0, 3, act.tricks, useHandAwarePDown, dist.mu);
      const rawEV = computeBidEV(dist, act.tricks, pDown);
      const adjEV = useMatch
        ? adjustForMatchScore(view, dist, act.tricks, pDown, rawEV)
        : rawEV;
      ev = adjEV - OVERCALL_MARGIN;
    } else {
      continue;
    }

    if (
      bestAction === null ||
      ev > bestEV + 1e-9 ||
      (Math.abs(ev - bestEV) <= 1e-9 && isPreferredTieBreak(act, bestAction))
    ) {
      bestAction = act;
      bestEV = ev;
    }
  }

  return bestAction ?? legalActions[0];
}
