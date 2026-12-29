// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAction,
  createCard,
  createGame,
  getLegalCards,
  getPlayerView,
  type RoundScoreBreakdown,
} from '../../src/engine';
import { PlayerHand } from '../../src/ui/components/PlayerHand';
import { PlayingCard } from '../../src/ui/components/PlayingCard';
import { RoundSummaryModal } from '../../src/ui/components/RoundSummaryModal';
import { GameOverModal } from '../../src/ui/components/GameOverModal';
import { App } from '../../src/App';

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('PlayerHand follow-suit enforcement', () => {
  it('enables only legal cards matching leadSuit and disables illegal cards', () => {
    let state = createGame({}, 77);
    // Complete bidding quickly with seat 1 as declarer
    state = applyAction(state, { type: 'openBid', seat: 1, tricks: 5, trump: 'spades' });
    state = applyAction(state, { type: 'keepTrump', seat: 2, tricks: 3 });
    state = applyAction(state, { type: 'keepTrump', seat: 3, tricks: 3 });
    state = applyAction(state, { type: 'keepTrump', seat: 0, tricks: 1 });
    expect(state.phase).toBe('trick_play');
    expect(state.currentTurn).toBe(1);

    // Seat 1, 2, 3 play legal cards so Seat 0 must follow leadSuit
    for (const seat of [1, 2, 3] as const) {
      const seatView = getPlayerView(state, seat);
      const lead = seatView.currentTrick[0]?.card.suit ?? null;
      const legal = getLegalCards(seatView.myHand, lead);
      state = applyAction(state, { type: 'playCard', seat, card: legal[0] });
    }

    const view = getPlayerView(state, 0);
    expect(view.currentTurn).toBe(0);
    const leadSuit = view.currentTrick[0].card.suit;
    const legalIds = new Set(getLegalCards(view.myHand, leadSuit).map((c) => c.id));

    const onPlay = vi.fn();
    render(
      <PlayerHand
        view={view}
        fourColorDeck
        isResolvingTrick={false}
        frischSelectedIds={[]}
        onPlayCard={onPlay}
        onToggleFrischCard={vi.fn()}
      />,
    );

    for (const card of view.myHand) {
      const btn = screen.getByTestId(`card-${card.id}`);
      if (legalIds.has(card.id)) {
        expect(btn).toBeEnabled();
        expect(btn).toHaveAttribute('data-playable', 'true');
      } else {
        expect(btn).toBeDisabled();
        expect(btn).toHaveAttribute('data-playable', 'false');
      }
    }

    const firstLegal = view.myHand.find((c) => legalIds.has(c.id))!;
    fireEvent.click(screen.getByTestId(`card-${firstLegal.id}`));
    expect(onPlay).toHaveBeenCalledWith(firstLegal);
  });
});

describe('RoundSummaryModal and GameOverModal', () => {
  it('renders round summary breakdown and fires onNextRound', () => {
    const breakdown: RoundScoreBreakdown = {
      roundNumber: 1,
      isTiebreaker: false,
      trump: 'hearts',
      declarer: 0,
      gameMode: 'up',
      bids: [5, 3, 4, 2],
      tricksWon: [5, 2, 4, 2],
      deltas: [35, -10, 26, 14],
      cumulativeScores: [35, -10, 26, 14],
    };
    const onNextRound = vi.fn();

    render(
      <RoundSummaryModal
        breakdown={breakdown}
        fourColorDeck
        onNextRound={onNextRound}
      />,
    );

    const modal = screen.getByTestId('round-summary-modal');
    expect(modal).toHaveTextContent('+35');
    expect(modal).toHaveTextContent('-10');
    expect(modal).toHaveTextContent('למעלה (UP)');

    fireEvent.click(screen.getByTestId('btn-next-round'));
    expect(onNextRound).toHaveBeenCalledTimes(1);
  });

  it('renders game over modal with winner and Play Again button', () => {
    const state = createGame({ targetRounds: 1 }, 99);
    const view = {
      ...getPlayerView(state, 0),
      phase: 'game_over' as const,
      scores: [120, 80, 95, 60] as const,
      winnerSeat: 0 as const,
    };
    const onPlayAgain = vi.fn();
    const onBackToMenu = vi.fn();

    render(
      <GameOverModal
        view={view}
        onPlayAgain={onPlayAgain}
        onBackToMenu={onBackToMenu}
        onOpenScoreboard={vi.fn()}
      />,
    );

    const modal = screen.getByTestId('game-over-modal');
    expect(modal).toHaveTextContent('דרום (את/ה)');
    expect(modal).toHaveTextContent('120');

    fireEvent.click(screen.getByTestId('btn-play-again'));
    expect(onPlayAgain).toHaveBeenCalledTimes(1);
  });
});

describe('Deterministic fast AI progression integration', () => {
  it('advances AI turns automatically with ?seed=42&fast=1 until Seat 0 can bid', async () => {
    window.history.replaceState({}, '', '/?seed=42&fast=1');
    render(<App />);

    fireEvent.click(screen.getByTestId('start-game-btn'));

    await waitFor(
      () => {
        expect(
          screen.queryByTestId('bidding-panel') ?? screen.queryByTestId('frisch-overlay'),
        ).toBeInTheDocument();
      },
      { timeout: 3000 },
    );
  });
});

describe('PlayingCard classic pips & PlayerHand sort toggle', () => {
  it('renders the exact suit pip count for number cards (2, 7, 10)', () => {
    for (const rank of [2, 7, 10] as const) {
      const { container, unmount } = render(
        <PlayingCard card={createCard('hearts', rank)} fourColorDeck />,
      );
      const pipGroup = container.querySelector(`[data-card-pips="${rank}"]`);
      expect(pipGroup).not.toBeNull();
      expect(pipGroup?.children.length).toBe(rank);
      unmount();
    }
  });

  it('sorts PlayerHand high-to-low by rank by default and toggles back to suit sort', () => {
    const state = createGame({ targetRounds: 1 }, 42);
    const view = getPlayerView(state, 0);

    render(
      <PlayerHand
        view={view}
        fourColorDeck
        isResolvingTrick={false}
        frischSelectedIds={[]}
        onPlayCard={vi.fn()}
        onToggleFrischCard={vi.fn()}
      />,
    );

    const getRenderedIds = () =>
      Array.from(
        screen.getByTestId('player-hand').querySelectorAll('[data-testid^="card-"]'),
      ).map((el) => el.getAttribute('data-testid')?.replace('card-', ''));

    const expectedRankOrder = [...view.myHand]
      .sort((a, b) => b.rank - a.rank || b.numericId - a.numericId)
      .map((c) => c.id);
    const expectedSuitOrder = view.myHand.map((c) => c.id);

    expect(getRenderedIds()).toEqual(expectedRankOrder);

    const sortBtn = screen.getByTestId('btn-sort-hand');
    expect(sortBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveAttribute('aria-pressed', 'true');
    expect(getRenderedIds()).toEqual(expectedSuitOrder);

    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveAttribute('aria-pressed', 'false');
    expect(getRenderedIds()).toEqual(expectedRankOrder);
  });
});
