import type { GameAction, PlayerView } from '../engine';

/**
 * Feature-flagged configuration for deterministic AI model generations.
 * Every flag defaults to false in BASELINE_AI_CONFIG (v0-baseline).
 */
export interface AiConfig {
  /** v1: Hand-aware dynamic estimatePDown + tightened medium-honor/trump-length bidding weights. */
  readonly calibratedBidding: boolean;
  /** v2: Sharper bidding-history priors (declarer, 0-bid, high-bid, passed-hand cap) in Sinkhorn/IPF. */
  readonly biddingBeliefPriors: boolean;
  /** v3: Explicit zero-bid bust/anti-rescue tactics & stronger leader pressure in midgame play. */
  readonly zeroDefenseAndPressure: boolean;
  /** v4: Enter MaxN endgame solver at 6 remaining tricks + midgame lead-control evaluation. */
  readonly deeperMidgameSearch: boolean;
  /** v5: Multi-world MaxN at 5 & 6 tricks + exact MaxN upper-bound cutoff pruning. */
  readonly multiWorldEndgame: boolean;
  /** v6: Void-no-ruff negative inference, avoiding-duck inference, and 5 diverse canonical worlds. */
  readonly richPlayInferences: boolean;
  /** v7: 2-trick lookahead in midgame (tricks 1..7). */
  readonly midgameTwoPly: boolean;
  /** v8: Enter MaxN endgame solver at 7 remaining tricks with controlled node budget. */
  readonly sevenTrickEndgame: boolean;
  /** v9: Match-score & variance-aware bidding under late-match pressure. */
  readonly matchAwareBidding: boolean;
  /** v10: Deterministic 5-deal rollout bidding blended with trickEstimator. */
  readonly rolloutBidding: boolean;
  /** v11: Up/Down table-pressure bidding + 8-deal bid-conditioned smart rollout bidding. */
  readonly tableAwareBidding: boolean;
  /** v12: Up to 12 diverse canonical worlds + full-round PIMC rollouts to Trick 13 in midgame. */
  readonly pimcMidgameRollouts: boolean;
  /** v13: Smart rollout leaf in MaxN + expanded multi-world & node budgets (5 worlds @ 5, 3 worlds @ 6). */
  readonly deepEndgameRolloutLeaf: boolean;
  /** v14: Active contract disruption (stronger lambdaAvg / lambdaLead opponent penalty in full-round utilities). */
  readonly activeContractDisruption: boolean;
  /** v15: Calibrated 16-deal bid-conditioned rollout bidding with empirical histogram blend & zero-bid safety. */
  readonly calibratedRolloutBidding: boolean;
  /** v16: Up to 32 canonical worlds with Bayesian posterior reweighting from play history & bid consistency. */
  readonly bayesianWorldReweighting: boolean;
  /** v17: Disruption-aware rollout policy (lead low into live 0-bidders, never rescue live 0-bidders). */
  readonly smartDisruptionRollout: boolean;
  /** v18: Ultra-deep search (7-trick MaxN with wider worlds/node budgets + 2-ply PIMC refinement in midgame). */
  readonly ultraDeepSearch: boolean;
  /** v19: Positional bidding (relative to declarer / opening lead) + last-bidder Up/Down tactical adjustment. */
  readonly positionalAndLastBidderBidding: boolean;
  /** v20: Zobrist BigInt TT hashing + smarter move ordering + +25% MaxN node budgets in 5-7 trick endgames. */
  readonly zobristFastMaxN: boolean;
  /** v21: Exit-card aware rollout policy + match-score-aware utility weights (lambdaAvg/lambdaLead). */
  readonly exitCardRolloutAndMatchUtility: boolean;
  /** v22: EV/feasibility-aware Frisch passing accounting for nextMinBid and match score. */
  readonly evFrischPassing: boolean;
  /** v23: Data-calibrated trickEstimator (OLS mu/variance & logistic pZero fitted on 300 v18 rounds). */
  readonly dataCalibratedBidding: boolean;
  /** v24: Gentle bounded bidding priors + lead-card play inferences in Sinkhorn/IPF beliefs. */
  readonly smartBeliefModel: boolean;
  /** v25: Deterministic QMC / Stratified Sequential Importance Sampling from beliefs.probs + joint bid potential. */
  readonly deterministicWorldSampling: boolean;
  /** v26: Deterministic-seeded Pairwise-Swap & 3-Cycle Gibbs MCMC sampling from exact joint posterior. */
  readonly gibbsMcmcWorldSampling: boolean;
  /** Optional custom depth override: max canonical worlds generated/used. */
  readonly worldCountOverride?: number;
  /** Optional custom depth override: remaining tricks threshold to enter exact MaxN solver. */
  readonly endgameTricksOverride?: number;
  /** Optional custom depth override: MaxN node budget per world. */
  readonly endgameNodeBudgetOverride?: number;
  /** Optional custom depth override: number of deterministic rollout deals during bidding. */
  readonly biddingDealsOverride?: number;
}

export const BASELINE_AI_CONFIG: AiConfig = {
  calibratedBidding: false,
  biddingBeliefPriors: false,
  zeroDefenseAndPressure: false,
  deeperMidgameSearch: false,
  multiWorldEndgame: false,
  richPlayInferences: false,
  midgameTwoPly: false,
  sevenTrickEndgame: false,
  matchAwareBidding: false,
  rolloutBidding: false,
  tableAwareBidding: false,
  pimcMidgameRollouts: false,
  deepEndgameRolloutLeaf: false,
  activeContractDisruption: false,
  calibratedRolloutBidding: false,
  bayesianWorldReweighting: false,
  smartDisruptionRollout: false,
  ultraDeepSearch: false,
  positionalAndLastBidderBidding: false,
  zobristFastMaxN: false,
  exitCardRolloutAndMatchUtility: false,
  evFrischPassing: false,
  dataCalibratedBidding: false,
  smartBeliefModel: false,
  deterministicWorldSampling: false,
  gibbsMcmcWorldSampling: false,
};

/**
 * Active default AI configuration used by the game UI (`grandmaster` preset).
 * Empirically crowned champion `v26-gibbs-mcmc-64w` (v20-v23-combo + multi-chain Gibbs MCMC @ 64W):
 * - Unseen 100g 2v2 vs v20-v23-combo (seed=450000): 54.0% (54/45/1), Δ=+1.01/rd (make 54.1% vs 50.1%)
 * - Direct 100g 2v2 vs v26-gibbs-mcmc-32w (seed=450000): 52.0% (52/47/1), Δ=+0.45/rd
 * - Direct 100g 2v2 vs v25-det-sampling-48w (seed=450000): 54.0% (54/45/1), Δ=+1.35/rd (make 55.7% vs 54.8%)
 * - Self-Play latency (100rd, single-core): p50=0.93ms, p95=123.78ms, max=303.49ms
 */
export const DEFAULT_AI_CONFIG: AiConfig = {
  ...BASELINE_AI_CONFIG,
  deeperMidgameSearch: true,
  multiWorldEndgame: true,
  richPlayInferences: true,
  midgameTwoPly: true,
  pimcMidgameRollouts: true,
  deepEndgameRolloutLeaf: true,
  activeContractDisruption: true,
  ultraDeepSearch: true,
  zobristFastMaxN: true,
  dataCalibratedBidding: true,
  gibbsMcmcWorldSampling: true,
  worldCountOverride: 64,
};

export interface AiModel {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly config: AiConfig;
  computeAction(view: PlayerView): GameAction;
}
