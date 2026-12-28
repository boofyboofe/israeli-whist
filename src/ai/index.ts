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
 * Empirically crowned champion `v20-v23-combo` (v18-ultra-search + Zobrist MaxN + data-calibrated bidding):
 * - Self-Play (100rd): 12.93 avgScore (vs 12.47 for v18), p50=0.17ms, p95=23.38ms (faster than v18)
 * - Unseen 120g 2v2 vs v18-ultra-search (seed=300000): 52.5% (63/57/0), Δ=+1.14/rd (13.45 vs 12.31)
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
      const cards: readonly [Card, Card, Card] = chooseFrischPass(view, config);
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
