import { describe, expect, it } from 'vitest';
import { createGame, getPlayerView } from '../../src/engine';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_CUSTOM_AI_DEPTH,
  computeAiAction,
  formatAiDifficultyBadge,
  resolveAiConfig,
} from '../../src/ai';
import {
  DEFAULT_AI_MODEL_ID,
  getAiModel,
  listAiModels,
} from '../../src/ai/registry';

describe('AI Model Registry & Default Selection', () => {
  it('registers all generations and synergy models with unique IDs', () => {
    const models = listAiModels();
    const ids = models.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('v0-baseline');
    expect(ids).toContain('v4-search');
    expect(ids).toContain('v5-multiworld');
    expect(ids).toContain('v6-rich-beliefs');
    expect(ids).toContain('v7-midgame-2ply');
    expect(ids).toContain('v8-7trick-endgame');
    expect(ids).toContain('v9-match-bidding');
    expect(ids).toContain('v10-rollout-bidding');
    expect(ids).toContain('champion-v7-stack');
    expect(ids).toContain('runnerup-v8-v10');
    expect(ids).toContain('v11-table-bidding');
    expect(ids).toContain('v12-pimc-midgame');
    expect(ids).toContain('v13-deep-endgame');
    expect(ids).toContain('v14-active-disruption');
    expect(ids).toContain('gm-v12-to-v14');
    expect(ids).toContain('combo-v11-to-v14');
    expect(ids).toContain('v15-calibrated-bidding');
    expect(ids).toContain('v16-bayesian-32w');
    expect(ids).toContain('v17-disruption-rollout');
    expect(ids).toContain('v18-ultra-search');
    expect(ids).toContain('combo-v15-to-v18');
    expect(ids).toContain('v20-zobrist-maxn');
    expect(ids).toContain('v23-data-bidding');
    expect(ids).toContain('v24-smart-beliefs');
    expect(ids).toContain('v20-v23-combo');
    expect(ids).toContain('v20-v23-v24-combo');
    expect(ids).toContain('v25-det-sampling-12w');
    expect(ids).toContain('v25-det-sampling-24w');
    expect(ids).toContain('v25-det-sampling-32w');
    expect(ids).toContain('v26-gibbs-mcmc-12w');
    expect(ids).toContain('v26-gibbs-mcmc-24w');
    expect(ids).toContain('v26-gibbs-mcmc-32w');
    expect(ids).toContain('v25-det-sampling-48w');
    expect(ids).toContain('v25-det-sampling-64w');
    expect(ids).toContain('v26-gibbs-mcmc-48w');
    expect(ids).toContain('v26-gibbs-mcmc-64w');
    expect(ids).toContain('v27-table-bidding');
    expect(ids).toContain('v28-fast-id-maxn');
    expect(ids).toContain('v28-fast-id-maxn-on-v26');
    expect(ids).toContain('v28b-fast-canon-maxn');
    expect(ids).toContain('v29-enhanced-gibbs');
    expect(ids).toContain('v30-cvar-rollout');
    expect(ids).toContain('v31-ev-frisch');
    expect(ids).toContain('v32a-exit-match');
    expect(ids).toContain('v32b-last-bidder');
    expect(ids).toContain('v32c-match-bidding');
    expect(ids).toContain('v32d-disrupt-rollout');
    expect(ids).toContain('v33-retrained-bidding');
    expect(ids).toContain('v33b-combo-tactics');
  });

  it('defaults to the empirically winning v31-ev-frisch configuration', () => {
    expect(DEFAULT_AI_MODEL_ID).toBe('v31-ev-frisch');
    expect(DEFAULT_AI_CONFIG.deeperMidgameSearch).toBe(true);
    expect(DEFAULT_AI_CONFIG.multiWorldEndgame).toBe(true);
    expect(DEFAULT_AI_CONFIG.richPlayInferences).toBe(true);
    expect(DEFAULT_AI_CONFIG.midgameTwoPly).toBe(true);
    expect(DEFAULT_AI_CONFIG.pimcMidgameRollouts).toBe(true);
    expect(DEFAULT_AI_CONFIG.deepEndgameRolloutLeaf).toBe(true);
    expect(DEFAULT_AI_CONFIG.activeContractDisruption).toBe(true);
    expect(DEFAULT_AI_CONFIG.ultraDeepSearch).toBe(true);
    expect(DEFAULT_AI_CONFIG.zobristFastMaxN).toBe(true);
    expect(DEFAULT_AI_CONFIG.dataCalibratedBidding).toBe(true);
    expect(DEFAULT_AI_CONFIG.gibbsMcmcWorldSampling).toBe(true);
    expect(DEFAULT_AI_CONFIG.worldCountOverride).toBe(64);
    expect(DEFAULT_AI_CONFIG.tableConditionedBiddingV27).toBe(true);
    expect(DEFAULT_AI_CONFIG.enhancedGibbsPosterior).toBe(true);
    expect(DEFAULT_AI_CONFIG.cvarAndSmartRolloutV30).toBe(true);
    expect(DEFAULT_AI_CONFIG.evModelFrischV31).toBe(true);
    expect(DEFAULT_AI_CONFIG.tableConditionedBiddingV33).toBe(false);
    expect(DEFAULT_AI_CONFIG.deterministicWorldSampling).toBe(false);
    expect(DEFAULT_AI_CONFIG.fastIterativeMaxN).toBe(false);
    expect(DEFAULT_AI_CONFIG.fastCanonicalMaxN).toBe(false);
    expect(DEFAULT_AI_CONFIG.smartBeliefModel).toBe(false);
    expect(DEFAULT_AI_CONFIG.calibratedRolloutBidding).toBe(false);
    expect(DEFAULT_AI_CONFIG.bayesianWorldReweighting).toBe(false);
    expect(DEFAULT_AI_CONFIG.smartDisruptionRollout).toBe(false);
    expect(DEFAULT_AI_CONFIG.tableAwareBidding).toBe(false);
    expect(DEFAULT_AI_CONFIG.calibratedBidding).toBe(false);
    expect(DEFAULT_AI_CONFIG.biddingBeliefPriors).toBe(false);
    expect(DEFAULT_AI_CONFIG.zeroDefenseAndPressure).toBe(false);
    expect(DEFAULT_AI_CONFIG.sevenTrickEndgame).toBe(false);
    expect(DEFAULT_AI_CONFIG.matchAwareBidding).toBe(false);
    expect(DEFAULT_AI_CONFIG.rolloutBidding).toBe(false);

    const v0 = getAiModel('v0-baseline');
    const state = createGame({ targetRounds: 1 }, 1234);
    const view = getPlayerView(state, state.currentTurn);
    expect(v0.computeAction(view)).toEqual(computeAiAction(view, v0.config));
  });

  it('resolves difficulty presets, custom model selection, and custom think-depth overrides cleanly', () => {
    const easy = resolveAiConfig({ preset: 'easy', custom: DEFAULT_CUSTOM_AI_DEPTH }, DEFAULT_AI_CONFIG);
    const medium = resolveAiConfig({ preset: 'medium', custom: DEFAULT_CUSTOM_AI_DEPTH }, DEFAULT_AI_CONFIG);
    const hard = resolveAiConfig({ preset: 'hard', custom: DEFAULT_CUSTOM_AI_DEPTH }, DEFAULT_AI_CONFIG);
    const gm = resolveAiConfig({ preset: 'grandmaster', custom: DEFAULT_CUSTOM_AI_DEPTH }, DEFAULT_AI_CONFIG);

    expect(easy.deeperMidgameSearch).toBe(false);
    expect(medium.midgameTwoPly).toBe(true);
    expect(medium.pimcMidgameRollouts).toBe(false);
    expect(hard.pimcMidgameRollouts).toBe(true);
    expect(hard.ultraDeepSearch).toBe(false);
    expect(gm).toEqual(DEFAULT_AI_CONFIG);

    const customModelSel = {
      preset: 'custom' as const,
      customModelId: 'v25-det-sampling-48w',
      custom: DEFAULT_CUSTOM_AI_DEPTH,
    };
    expect(resolveAiConfig(customModelSel, DEFAULT_AI_CONFIG)).toEqual(
      getAiModel('v25-det-sampling-48w').config,
    );
    expect(formatAiDifficultyBadge(customModelSel)).toBe('AI: v25-det-sampling-48w');

    const customSel = {
      preset: 'custom' as const,
      custom: {
        worlds: 20,
        endgameDepth: 6,
        searchNodes: 25_000,
        biddingRollouts: 12,
      },
    };
    const customCfg = resolveAiConfig(customSel, DEFAULT_AI_CONFIG);
    expect(customCfg.worldCountOverride).toBe(20);
    expect(customCfg.endgameTricksOverride).toBe(6);
    expect(customCfg.endgameNodeBudgetOverride).toBe(25_000);
    expect(customCfg.biddingDealsOverride).toBe(12);
    expect(customCfg.bayesianWorldReweighting).toBe(true);
    expect(customCfg.calibratedRolloutBidding).toBe(true);
    expect(formatAiDifficultyBadge(customSel)).toBe('AI: מותאם (20W · 6T)');
  });
});
