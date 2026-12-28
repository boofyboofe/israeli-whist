import type { BidAction, Card, GameAction, PlayerView } from '../engine';
import { chooseBid } from './biddingAI';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import { chooseFrischPass } from './frischAI';
import { chooseCard } from './trickPlayAI';

export { chooseFrischPass, chooseBid, chooseCard };
export type { AiConfig, AiModel } from './config';
export { BASELINE_AI_CONFIG } from './config';
export {
  AI_DIFFICULTY_META,
  DEFAULT_AI_DIFFICULTY,
  DEFAULT_CUSTOM_AI_DEPTH,
  formatAiDifficultyBadge,
  resolveAiConfig,
  type AiDifficultyMeta,
  type AiDifficultyPreset,
  type AiDifficultySelection,
  type CustomAiDepth,
} from './difficulty';

/**
 * Active default AI configuration used by the game UI.
 * Empirically crowned Ultra champion `v18-ultra-search` (v4+v5+v6+v7+v12+v13+v14+v18):
 * - Self-Play (100rd): 59.4% makeRate, 71.1% zeroMakeRate, 12.47 avgScore (p95=30.12ms, max=106.55ms)
 * - Unseen 2v2 vs gm-v12-to-v14: 51.7% (+0.77/rd, 60g) & 51.0% (+1.23/rd, 100g, make 57.2% vs 54.5%)
 * - Direct tie-break vs u17-18 (120g, seed=98000): 52.5% (63/57, +0.57/rd, zeroBust 28.2% vs 25.2%)
 * - vs champion-v7-stack (60g, seed=98000): 61.7% (37/23, +2.98/rd, zeroBust 32.8% vs 20.7%)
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
};

/**
 * Unified deterministic AI dispatcher for all active decision phases.
 * Consumes ONLY PlayerView and always returns a strictly legal GameAction.
 */
export function computeAiAction(
  view: PlayerView,
  config: AiConfig = DEFAULT_AI_CONFIG,
): GameAction {
  switch (view.phase) {
    case 'frisch_passing': {
      if (view.hasCommittedFrisch[view.mySeat]) {
        throw new Error(
          `Seat ${view.mySeat} has already committed a Frisch pass`,
        );
      }
      const cards: readonly [Card, Card, Card] = chooseFrischPass(view);
      return {
        type: 'commitFrischPass',
        seat: view.mySeat,
        cards,
      };
    }

    case 'bidding_opening':
    case 'bidding_contract': {
      if (view.currentTurn !== view.mySeat) {
        throw new Error(
          `Not seat ${view.mySeat}'s turn to bid (currentTurn=${view.currentTurn})`,
        );
      }
      const bidAction: BidAction = chooseBid(view, config);
      return bidAction;
    }

    case 'trick_play': {
      if (view.currentTurn !== view.mySeat) {
        throw new Error(
          `Not seat ${view.mySeat}'s turn to play (currentTurn=${view.currentTurn})`,
        );
      }
      const card: Card = chooseCard(view, config);
      return {
        type: 'playCard',
        seat: view.mySeat,
        card,
      };
    }

    default:
      throw new Error(
        `AI has no decision in phase '${view.phase}' for seat ${view.mySeat}`,
      );
  }
}
