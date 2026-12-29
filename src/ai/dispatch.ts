import type { BidAction, Card, GameAction, PlayerView } from '../engine';
import { chooseBid } from './biddingAI';
import { DEFAULT_AI_CONFIG, type AiConfig } from './config';
import { chooseFrischPass } from './frischAI';
import { chooseCard } from './trickPlayAI';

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
