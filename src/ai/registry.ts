import { computeAiAction, DEFAULT_AI_CONFIG } from './index';
import { BASELINE_AI_CONFIG, type AiConfig, type AiModel } from './config';

/**
 * Helper to create a registered deterministic AI model from a feature-flag config.
 */
export function createConfiguredModel(
  id: string,
  name: string,
  description: string,
  config: AiConfig,
): AiModel {
  return {
    id,
    name,
    description,
    config,
    computeAction: (view) => computeAiAction(view, config),
  };
}

export const V4_SEARCH_CONFIG: AiConfig = {
  ...BASELINE_AI_CONFIG,
  deeperMidgameSearch: true,
};

export const AI_MODELS: readonly AiModel[] = [
  createConfiguredModel(
    'v0-baseline',
    'דור 0 — בסיס (Baseline)',
    'המודל המקורי ללא שיפורים נוספים',
    BASELINE_AI_CONFIG,
  ),
  createConfiguredModel(
    'v1-bidding',
    'דור 1 — כיול הכרזות (v1)',
    'v0 + estimatePDown דינמי תלוי-יד וכיול משקלי Q/J/10 ואורך שליטים',
    {
      ...BASELINE_AI_CONFIG,
      calibratedBidding: true,
    },
  ),
  createConfiguredModel(
    'v2-beliefs',
    'דור 2 — מודל אמונות (v2)',
    'v0 + חיזוק משקלי Prior ב-Sinkhorn/IPF לפי הכרזות',
    {
      ...BASELINE_AI_CONFIG,
      biddingBeliefPriors: true,
    },
  ),
  createConfiguredModel(
    'v3-defense',
    'דור 3 — הגנה ולחץ (v3)',
    'v0 + טקטיקת הפלת ביד 0, מניעת הצלה ולחץ מוגבר על המוביל',
    {
      ...BASELINE_AI_CONFIG,
      zeroDefenseAndPressure: true,
    },
  ),
  createConfiguredModel(
    'v4-search',
    'דור 4 — חיפוש עמוק (v4)',
    'v0 + MaxN מ-6 לקיחות לסיום והערכת שליטה בהובלה במשחק אמצע',
    V4_SEARCH_CONFIG,
  ),
  createConfiguredModel(
    'v5-multiworld',
    'דור 5 — Multi-World MaxN (v5)',
    'v4 + MaxN על 3 עולמות ב-5 לקיחות ו-2 ב-6 לקיחות + גיזום חסם עליון מדויק',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
    },
  ),
  createConfiguredModel(
    'v6-rich-beliefs',
    'דור 6 — היסקים עשירים ו-5 עולמות (v6)',
    'v4 + היסק void-no-ruff, היסק השלכה נמוכה ו-5 עולמות קנוניים מגוונים',
    {
      ...V4_SEARCH_CONFIG,
      richPlayInferences: true,
    },
  ),
  createConfiguredModel(
    'v7-midgame-2ply',
    'דור 7 — חיפוש 2 לקיחות במשחק אמצע (v7)',
    'v4 + חיפוש 2-ply דטרמיניסטי בלקיחות 1..6',
    {
      ...V4_SEARCH_CONFIG,
      midgameTwoPly: true,
    },
  ),
  createConfiguredModel(
    'v8-7trick-endgame',
    'דור 8 — MaxN מ-7 לקיחות (v8)',
    'v4 + כניסה ל-MaxN כבר ב-7 לקיחות לסיום',
    {
      ...V4_SEARCH_CONFIG,
      sevenTrickEndgame: true,
    },
  ),
  createConfiguredModel(
    'v9-match-bidding',
    'דור 9 — הכרזה מותאמת-טבלה (v9)',
    'v4 + ניהול סיכון/סיכוי לפי פער הניקוד בסוף המשחק',
    {
      ...V4_SEARCH_CONFIG,
      matchAwareBidding: true,
    },
  ),
  createConfiguredModel(
    'v10-rollout-bidding',
    'דור 10 — הכרזה מבוססת סימולציה (v10)',
    'v4 + סימולציית 5 חלוקות דטרמיניסטיות המשולבת ב-trickEstimator',
    {
      ...V4_SEARCH_CONFIG,
      rolloutBidding: true,
    },
  ),
  createConfiguredModel(
    'combo-v2-v4',
    'סינרגיה: אמונות + חיפוש (v2+v4)',
    'v0 + חיזוק Prior ב-Sinkhorn/IPF + MaxN מ-6 לקיחות',
    {
      ...BASELINE_AI_CONFIG,
      biddingBeliefPriors: true,
      deeperMidgameSearch: true,
    },
  ),
  createConfiguredModel(
    'combo-v3-v4',
    'סינרגיה: הגנה + חיפוש (v3+v4)',
    'v0 + הגנה/הפלת 0 + MaxN מ-6 לקיחות',
    {
      ...BASELINE_AI_CONFIG,
      zeroDefenseAndPressure: true,
      deeperMidgameSearch: true,
    },
  ),
  createConfiguredModel(
    'champion-v7-stack',
    'אלוף — שילוב חיפוש ואמונות (v4+v5+v6+v7)',
    'v4 (MaxN מ-6 ושליטה בהובלה) + v5 (Multi-World + גיזום חסם עליון) + v6 (היסקים שליליים ו-5 עולמות) + v7 (2-ply משחק אמצע)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
    },
  ),
  createConfiguredModel(
    'v11-table-bidding',
    'דור 11 — הכרזה מודעת-שולחן (v11)',
    'champion-v7 + התאמת לחץ Up/Down וסימולציית 8 חלוקות מותנות-הכרזות',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      tableAwareBidding: true,
    },
  ),
  createConfiguredModel(
    'v12-pimc-midgame',
    'דור 12 — PIMC מלא במשחק אמצע (v12)',
    'champion-v7 + עד 12 עולמות קנוניים ו-rollout מלא עד לקיחה 13',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
    },
  ),
  createConfiguredModel(
    'v13-deep-endgame',
    'דור 13 — MaxN עמוק עם Rollout Leaf (v13)',
    'champion-v7 + הערכת עלה rollout חכמה והרחבת עולמות ותקציבי צמתים',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      deepEndgameRolloutLeaf: true,
    },
  ),
  createConfiguredModel(
    'v14-active-disruption',
    'דור 14 — שיבוש חוזים אקטיבי (v14)',
    'champion-v7 + משקלי lambdaAvg/lambdaLead מוגברים נגד חוזי היריבים והמוביל',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      activeContractDisruption: true,
    },
  ),
  createConfiguredModel(
    'gm-v12-to-v14',
    'אלוף Grandmaster — v7 + v12 + v13 + v14',
    'champion-v7 + PIMC מלא ב-12 עולמות (v12) + MaxN עמוק עם Rollout Leaf (v13) + שיבוש חוזים אקטיבי (v14)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
    },
  ),
  createConfiguredModel(
    'v15-calibrated-bidding',
    'דור 15 — הכרזת rollout מכוילת (v15)',
    'gm-v12-to-v14 + 16 חלוקות מותנות-הכרזות, היסטוגרמה אמפירית ובטיחות ביד 0',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      calibratedRolloutBidding: true,
    },
  ),
  createConfiguredModel(
    'v16-bayesian-32w',
    'דור 16 — שקלול בייסיאני על 32 עולמות (v16)',
    'gm-v12-to-v14 + עד 32 עולמות קנוניים ושקלול בייסיאני לפי היסטוריית משחק וחוזה',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      bayesianWorldReweighting: true,
    },
  ),
  createConfiguredModel(
    'v17-disruption-rollout',
    'דור 17 — מדיניות rollout משבשת (v17)',
    'gm-v12-to-v14 + תקיפת ביד 0 חי ואי-הצלתו בתוך סימולציות ה-rollout',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      smartDisruptionRollout: true,
    },
  ),
  createConfiguredModel(
    'v18-ultra-search',
    'דור 18 — חיפוש אולטרה-עמוק (v18)',
    'gm-v12-to-v14 + MaxN מ-7 לקיחות עם עולמות/תקציבים מורחבים + חידוד 2-ply PIMC במשחק אמצע',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
    },
  ),
  createConfiguredModel(
    'v19-bidding',
    'דור 19 — הכרזה מבוססת מיקום ו-Last-Bidder (v19)',
    'v18-ultra-search + התאמת מיקום ישיבה ביחס לכורז והתאמה טקטית Up/Down לשחקן האחרון מול ביד 0',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      positionalAndLastBidderBidding: true,
    },
  ),
  createConfiguredModel(
    'v20-zobrist-maxn',
    'דור 20 — MaxN מואץ Zobrist + Move Ordering (v20)',
    'v18-ultra-search + טבלת טרנספוזיציה BigInt Zobrist, מיון מהלכים חכם ותקציב צמתים +25% ב-5–7 לקיחות',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      zobristFastMaxN: true,
    },
  ),
  createConfiguredModel(
    'v21-rollout-match',
    'דור 21 — Exit-Card Rollout ותועלת תלוית-טבלה (v21)',
    'v18-ultra-search + שמירת קלפי יציאה ב-rollout והתאמת lambdaAvg/lambdaLead בסוף המשחק',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      exitCardRolloutAndMatchUtility: true,
    },
  ),
  createConfiguredModel(
    'v22-ev-frisch',
    'דור 22 — פריש מבוסס EV וניקוד טבלה (v22)',
    'v18-ultra-search + התחשבות בסף minBid גבוה (7/8) ובפער הניקוד בסוף המשחק בעת העברת פריש',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      evFrischPassing: true,
    },
  ),
  createConfiguredModel(
    'combo-v19-to-v22',
    'שילוב מלא v19–v22 על v18-ultra-search',
    'v18-ultra-search + כל 4 השיפורים החדשים (v19+v20+v21+v22)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      positionalAndLastBidderBidding: true,
      zobristFastMaxN: true,
      exitCardRolloutAndMatchUtility: true,
      evFrischPassing: true,
    },
  ),
  createConfiguredModel(
    'v23-data-bidding',
    'דור 23 — כיול הכרזות מבוסס-דאטה על v18 (v23)',
    'v18-ultra-search + כיול OLS ל-mu/variance ולוגיסטי ל-pZero על 300 סיבובי v18',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      dataCalibratedBidding: true,
    },
  ),
  createConfiguredModel(
    'v24-smart-beliefs',
    'דור 24 — הסקות מקלף ההובלה (v24)',
    'v18-ultra-search + הסקות מקלף ההובלה ב-Sinkhorn/IPF תוך שמירת Prior חד לביד 0',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      smartBeliefModel: true,
    },
  ),
  createConfiguredModel(
    'v20-v23-combo',
    'שילוב v20+v23 (Zobrist + כיול הכרזות)',
    'v18-ultra-search + zobristFastMaxN (v20) + dataCalibratedBidding (v23)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      zobristFastMaxN: true,
      dataCalibratedBidding: true,
    },
  ),
  createConfiguredModel(
    'v23-v24-combo',
    'שילוב v23+v24 על v18-ultra-search',
    'v18-ultra-search + כיול הכרזות מבוסס-דאטה (v23) + מודל אמונות עדין (v24)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      dataCalibratedBidding: true,
      smartBeliefModel: true,
    },
  ),
  createConfiguredModel(
    'v20-v23-v24-combo',
    'שילוב v20+v23+v24 (Zobrist + כיול הכרזות + הסקות מוביל)',
    'v18-ultra-search + zobristFastMaxN (v20) + dataCalibratedBidding (v23) + smartBeliefModel (v24, הסקות מוביל בלבד)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      ultraDeepSearch: true,
      zobristFastMaxN: true,
      dataCalibratedBidding: true,
      smartBeliefModel: true,
    },
  ),
  createConfiguredModel(
    'combo-v15-to-v18',
    'שילוב Ultra מלא (gm-v12-to-v14 + v15..v18)',
    'כל שיפורי גל Ultra (v15+v16+v17+v18) על גבי gm-v12-to-v14',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
      calibratedRolloutBidding: true,
      bayesianWorldReweighting: true,
      smartDisruptionRollout: true,
      ultraDeepSearch: true,
    },
  ),
  createConfiguredModel(
    'combo-v11-to-v14',
    'שילוב Grandmaster מלא (v7 + v11..v14)',
    'champion-v7 + כל 4 שיפורי Grandmaster יחד',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      tableAwareBidding: true,
      pimcMidgameRollouts: true,
      deepEndgameRolloutLeaf: true,
      activeContractDisruption: true,
    },
  ),
  createConfiguredModel(
    'runnerup-v8-v10',
    'סגן אלוף — v4..v8 + v10',
    'v4+v5+v6+v7 + v8 (MaxN מ-7 לקיחות) + v10 (סימולציית 5 חלוקות בהכרזה)',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      sevenTrickEndgame: true,
      rolloutBidding: true,
    },
  ),
  createConfiguredModel(
    'combo-v4-to-v10',
    'שילוב מלא חדש (v4+v5..v10)',
    'v4 + כל 6 השיפורים המתמטיים יחד',
    {
      ...V4_SEARCH_CONFIG,
      multiWorldEndgame: true,
      richPlayInferences: true,
      midgameTwoPly: true,
      sevenTrickEndgame: true,
      matchAwareBidding: true,
      rolloutBidding: true,
    },
  ),
  createConfiguredModel(
    'combo-all-4',
    'שילוב מלא ישן (v1+v2+v3+v4)',
    'כל 4 השיפורים הראשונים יחד',
    {
      ...BASELINE_AI_CONFIG,
      calibratedBidding: true,
      biddingBeliefPriors: true,
      zeroDefenseAndPressure: true,
      deeperMidgameSearch: true,
    },
  ),
];

export const DEFAULT_AI_MODEL_ID = 'v20-v23-combo';

export function listAiModels(): readonly AiModel[] {
  return AI_MODELS;
}

export function getAiModel(id: string): AiModel {
  const found = AI_MODELS.find((m) => m.id === id);
  if (!found) {
    throw new Error(`Unknown AI model id: "${id}"`);
  }
  return found;
}

export { DEFAULT_AI_CONFIG };
