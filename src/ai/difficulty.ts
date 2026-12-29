import { BASELINE_AI_CONFIG, DEFAULT_AI_CONFIG, type AiConfig } from './config';
import { AI_MODELS } from './registry';

export type AiDifficultyPreset =
  | 'easy'
  | 'medium'
  | 'hard'
  | 'grandmaster'
  | 'custom';

export interface CustomAiDepth {
  /** Max canonical worlds generated & evaluated (1..64). */
  readonly worlds: number;
  /** Remaining tricks threshold to enter exact MaxN endgame solver (3..7). */
  readonly endgameDepth: number;
  /** MaxN node budget per world (5000..45000). */
  readonly searchNodes: number;
  /** Deterministic rollout deals during bidding (0..24). */
  readonly biddingRollouts: number;
}

export interface AiDifficultySelection {
  readonly preset: AiDifficultyPreset;
  readonly custom: CustomAiDepth;
  readonly customModelId?: string;
}

export const DEFAULT_CUSTOM_AI_DEPTH: CustomAiDepth = {
  worlds: 24,
  endgameDepth: 7,
  searchNodes: 30_000,
  biddingRollouts: 16,
};

export const DEFAULT_AI_DIFFICULTY: AiDifficultySelection = {
  preset: 'grandmaster',
  custom: DEFAULT_CUSTOM_AI_DEPTH,
};

export interface AiDifficultyMeta {
  readonly id: AiDifficultyPreset;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly badgeColor: 'emerald' | 'blue' | 'purple' | 'gold' | 'crimson';
}

export const AI_DIFFICULTY_META: readonly AiDifficultyMeta[] = [
  {
    id: 'easy',
    label: 'קל',
    shortLabel: 'קל',
    description: 'מהיר ובסיסי (דור 0, עד 3 עולמות ו-5 לקיחות לסיום)',
    badgeColor: 'emerald',
  },
  {
    id: 'medium',
    label: 'בינוני',
    shortLabel: 'בינוני',
    description: 'חיפוש 2-ply ו-5 עולמות קנוניים (דור 7)',
    badgeColor: 'blue',
  },
  {
    id: 'hard',
    label: 'קשה',
    shortLabel: 'קשה',
    description: 'PIMC מלא ב-12 עולמות ו-MaxN עמוק (v12–v14)',
    badgeColor: 'purple',
  },
  {
    id: 'grandmaster',
    label: 'אלוף',
    shortLabel: 'אלוף',
    description: 'Gibbs MCMC ב-64 עולמות + Zobrist MaxN + כיול הכרזות (v26)',
    badgeColor: 'gold',
  },
  {
    id: 'custom',
    label: 'מותאם אישית',
    shortLabel: 'מותאם',
    description: 'בחירה מבין כל מודלי ה-AI וכוונון עומק חיפוש',
    badgeColor: 'crimson',
  },
];

const CHAMPION_V7_CONFIG: AiConfig = {
  ...BASELINE_AI_CONFIG,
  deeperMidgameSearch: true,
  multiWorldEndgame: true,
  richPlayInferences: true,
  midgameTwoPly: true,
};

const GM_V12_TO_V14_CONFIG: AiConfig = {
  ...CHAMPION_V7_CONFIG,
  pimcMidgameRollouts: true,
  deepEndgameRolloutLeaf: true,
  activeContractDisruption: true,
};

/**
 * Resolve the concrete AiConfig for a given difficulty preset, custom model ID, or custom depth selection.
 * Accepts `grandmasterBase` so the default promoted winner is always used for `grandmaster` and `custom` sliders.
 */
export function resolveAiConfig(
  selection: AiDifficultySelection,
  grandmasterBase: AiConfig = DEFAULT_AI_CONFIG,
): AiConfig {
  switch (selection.preset) {
    case 'easy':
      return BASELINE_AI_CONFIG;
    case 'medium':
      return CHAMPION_V7_CONFIG;
    case 'hard':
      return GM_V12_TO_V14_CONFIG;
    case 'grandmaster':
      return grandmasterBase;
    case 'custom': {
      if (selection.customModelId) {
        const found = AI_MODELS.find((m) => m.id === selection.customModelId);
        if (found) {
          return found.config;
        }
      }
      const worlds = Math.max(1, Math.min(64, Math.round(selection.custom.worlds)));
      const endgameDepth = Math.max(
        3,
        Math.min(7, Math.round(selection.custom.endgameDepth)),
      );
      const searchNodes = Math.max(
        5_000,
        Math.min(45_000, Math.round(selection.custom.searchNodes)),
      );
      const biddingRollouts = Math.max(
        0,
        Math.min(24, Math.round(selection.custom.biddingRollouts)),
      );
      return {
        ...grandmasterBase,
        calibratedRolloutBidding:
          biddingRollouts > 0 ? true : grandmasterBase.calibratedRolloutBidding,
        bayesianWorldReweighting:
          worlds > 12 ? true : grandmasterBase.bayesianWorldReweighting,
        worldCountOverride: worlds,
        endgameTricksOverride: endgameDepth,
        endgameNodeBudgetOverride: searchNodes,
        biddingDealsOverride: biddingRollouts,
      };
    }
  }
}

export function formatAiDifficultyBadge(selection: AiDifficultySelection): string {
  const meta = AI_DIFFICULTY_META.find((m) => m.id === selection.preset);
  if (selection.preset === 'custom') {
    if (selection.customModelId) {
      return `AI: ${selection.customModelId}`;
    }
    return `AI: מותאם (${selection.custom.worlds}W · ${selection.custom.endgameDepth}T)`;
  }
  return `AI: ${meta?.label ?? 'אלוף'}`;
}
