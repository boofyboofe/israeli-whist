// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyAction, createGame, getPlayerView } from '../../src/engine';
import { BiddingPanel } from '../../src/ui/components/BiddingPanel';
import { GameTable } from '../../src/ui/components/GameTable';

afterEach(() => {
  cleanup();
});

describe('BiddingPanel unified two-step toggle UI and Rule of 13', () => {
  it('enforces opening bid rules with separate trump & number toggles and deselect', () => {
    let state = createGame({}, 100);
    // Dealer is 0, so seats 1, 2, 3 pass to reach seat 0
    state = applyAction(state, { type: 'pass', seat: 1 });
    state = applyAction(state, { type: 'pass', seat: 2 });
    state = applyAction(state, { type: 'pass', seat: 3 });

    const view = getPlayerView(state, 0);
    const onBid = vi.fn();

    render(<BiddingPanel view={view} fourColorDeck onBid={onBid} />);

    expect(screen.getByTestId('bidding-panel')).toBeInTheDocument();
    expect(screen.getByTestId('btn-pass')).toBeEnabled();
    expect(screen.getByTestId('btn-confirm-bid')).toBeDisabled();

    // Uniform 0–13 grid: numbers below minBid (5) are visible and disabled
    for (let n = 0; n < 5; n++) {
      expect(screen.getByTestId(`bid-num-${n}`)).toBeDisabled();
    }
    expect(screen.getByTestId('bid-num-5')).toBeEnabled();

    // Select NT -> 5 and 6 become blocked, 7 is enabled
    const ntBtn = screen.getByTestId('bid-trump-NT');
    fireEvent.click(ntBtn);
    expect(ntBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('bid-num-5')).toBeDisabled();
    expect(screen.getByTestId('bid-num-6')).toBeDisabled();
    expect(screen.getByTestId('bid-num-7')).toBeEnabled();
    expect(screen.getByTestId('btn-confirm-bid')).toBeDisabled();

    // Press 7, then switch to 8 (7 lifts, 8 presses)
    const num7 = screen.getByTestId('bid-num-7');
    const num8 = screen.getByTestId('bid-num-8');
    fireEvent.click(num7);
    expect(num7).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('btn-confirm-bid')).toBeEnabled();

    fireEvent.click(num8);
    expect(num7).toHaveAttribute('aria-pressed', 'false');
    expect(num8).toHaveAttribute('aria-pressed', 'true');

    // Click 8 again to lift/deselect -> confirm becomes disabled
    fireEvent.click(num8);
    expect(num8).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('btn-confirm-bid')).toBeDisabled();

    // Click NT again to lift/deselect
    fireEvent.click(ntBtn);
    expect(ntBtn).toHaveAttribute('aria-pressed', 'false');

    // Select spades + 5 and confirm -> emits openBid
    fireEvent.click(screen.getByTestId('bid-trump-spades'));
    fireEvent.click(screen.getByTestId('bid-num-5'));
    expect(screen.getByTestId('btn-confirm-bid')).toBeEnabled();
    fireEvent.click(screen.getByTestId('btn-confirm-bid'));

    expect(onBid).toHaveBeenCalledWith({
      type: 'openBid',
      seat: 0,
      tricks: 5,
      trump: 'spades',
    });
  });

  it('pre-selects current trump, enforces Rule of 13, and handles switching to changeTrump', () => {
    let state = createGame({ suitHierarchyEnabled: false }, 101);
    // Seat 1 opens 5 hearts, Seat 2 keeps 4, Seat 3 keeps 2 -> sum = 11, so seat 0 cannot keep 2 (11 + 2 = 13)
    state = applyAction(state, { type: 'openBid', seat: 1, tricks: 5, trump: 'hearts' });
    state = applyAction(state, { type: 'keepTrump', seat: 2, tricks: 4 });
    state = applyAction(state, { type: 'keepTrump', seat: 3, tricks: 2 });

    const view = getPlayerView(state, 0);
    const onBid = vi.fn();

    render(<BiddingPanel view={view} fourColorDeck onBid={onBid} />);

    // Current trump (hearts) starts pressed and header displays it in hearts color
    const currentHeaderTrump = screen.getByTestId('bidding-current-trump');
    expect(currentHeaderTrump).toHaveStyle({ color: '#e63946' });
    const heartsBtn = screen.getByTestId('bid-trump-hearts');
    const spadesBtn = screen.getByTestId('bid-trump-spades');
    expect(heartsBtn).toHaveAttribute('aria-pressed', 'true');
    expect(spadesBtn).toHaveAttribute('aria-pressed', 'false');

    // Rule of 13 notice must appear and bid-num-2 must be disabled
    expect(screen.getByTestId('rule-of-13-notice')).toBeInTheDocument();
    expect(screen.getByTestId('bid-num-2')).toBeDisabled();
    expect(screen.getByTestId('bid-num-1')).toBeEnabled();
    expect(screen.getByTestId('bid-num-3')).toBeEnabled();

    // Selecting 3 while hearts is pressed keeps trump
    fireEvent.click(screen.getByTestId('bid-num-3'));
    expect(screen.getByTestId('bid-num-3')).toHaveAttribute('aria-pressed', 'true');

    // Switching trump to spades lifts hearts, hides Rule of 13, disables 0..5, and lifts now-illegal 3
    fireEvent.click(spadesBtn);
    expect(heartsBtn).toHaveAttribute('aria-pressed', 'false');
    expect(spadesBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('rule-of-13-notice')).not.toBeInTheDocument();
    expect(screen.getByTestId('bid-num-3')).toHaveAttribute('aria-pressed', 'false');
    for (let n = 0; n <= 5; n++) {
      expect(screen.getByTestId(`bid-num-${n}`)).toBeDisabled();
    }
    expect(screen.getByTestId('bid-num-6')).toBeEnabled();
    expect(screen.getByTestId('btn-confirm-bid')).toBeDisabled();

    // Double-click spades lifts it back up
    fireEvent.click(spadesBtn);
    expect(spadesBtn).toHaveAttribute('aria-pressed', 'false');

    // Select spades + 6 and confirm -> emits changeTrump
    fireEvent.click(spadesBtn);
    fireEvent.click(screen.getByTestId('bid-num-6'));
    fireEvent.click(screen.getByTestId('btn-confirm-bid'));

    expect(onBid).toHaveBeenCalledWith({
      type: 'changeTrump',
      seat: 0,
      tricks: 6,
      trump: 'spades',
    });
  });

  it('emits keepTrump when confirming a number with the pre-selected current trump', () => {
    let state = createGame({ suitHierarchyEnabled: false }, 101);
    state = applyAction(state, { type: 'openBid', seat: 1, tricks: 5, trump: 'hearts' });
    state = applyAction(state, { type: 'keepTrump', seat: 2, tricks: 3 });
    state = applyAction(state, { type: 'keepTrump', seat: 3, tricks: 2 });

    const view = getPlayerView(state, 0);
    const onBid = vi.fn();

    render(<BiddingPanel view={view} fourColorDeck onBid={onBid} />);
    expect(screen.getByTestId('bid-trump-hearts')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('bid-num-4'));
    fireEvent.click(screen.getByTestId('btn-confirm-bid'));

    expect(onBid).toHaveBeenCalledWith({
      type: 'keepTrump',
      seat: 0,
      tricks: 4,
    });
  });
});

describe('FrischOverlay 3-card selection boundary', () => {
  it('enables btn-confirm-frisch ONLY when exactly 3 cards are selected', () => {
    let state = createGame({}, 202);
    // All 4 seats pass -> enters frisch_passing
    state = applyAction(state, { type: 'pass', seat: 1 });
    state = applyAction(state, { type: 'pass', seat: 2 });
    state = applyAction(state, { type: 'pass', seat: 3 });
    state = applyAction(state, { type: 'pass', seat: 0 });

    const view = getPlayerView(state, 0);
    expect(view.phase).toBe('frisch_passing');

    const onDispatch = vi.fn();
    render(
      <GameTable
        view={view}
        resolvingTrick={null}
        fourColorDeck
        crtEnabled={false}
        soundEnabled={false}
        isFastMode
        bannerText={null}
        onDispatchAction={onDispatch}
        onAdvanceRound={vi.fn()}
        onNewGame={vi.fn()}
        onPlayAgain={vi.fn()}
        onToggleFourColor={vi.fn()}
        onToggleCrt={vi.fn()}
        onToggleSound={vi.fn()}
        onToggleSpeed={vi.fn()}
      />,
    );

    expect(screen.getByTestId('frisch-overlay')).toBeInTheDocument();
    const confirmBtn = screen.getByTestId('btn-confirm-frisch');
    expect(confirmBtn).toBeDisabled();

    const c0 = view.myHand[0];
    const c1 = view.myHand[1];
    const c2 = view.myHand[2];
    const c3 = view.myHand[3];

    fireEvent.click(screen.getByTestId(`card-${c0.id}`));
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByTestId(`card-${c1.id}`));
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(screen.getByTestId(`card-${c2.id}`));
    expect(confirmBtn).toBeEnabled();

    // Clicking a 4th card keeps selection capped at 3 without selecting the 4th card
    const fourthCard = screen.getByTestId(`card-${c3.id}`);
    fireEvent.click(fourthCard);
    expect(fourthCard).not.toHaveAttribute('aria-pressed', 'true');
    expect(confirmBtn).toBeEnabled();

    // Deselecting 1 card disables confirm again
    fireEvent.click(screen.getByTestId(`card-${c2.id}`));
    expect(confirmBtn).toBeDisabled();

    // Re-select and confirm
    fireEvent.click(screen.getByTestId(`card-${c2.id}`));
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'commitFrischPass',
      seat: 0,
      cards: [c0, c1, c2],
    });
  });
});
