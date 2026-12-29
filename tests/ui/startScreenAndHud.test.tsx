// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StartScreen } from '../../src/ui/components/StartScreen';
import { App } from '../../src/App';

afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('StartScreen settings and validation', () => {
  it('renders RULES.md default settings', () => {
    const onStart = vi.fn();
    render(<StartScreen onStart={onStart} />);

    expect(screen.getByTestId('start-screen')).toBeInTheDocument();
    expect(screen.getByTestId('setting-suit-hierarchy')).not.toBeChecked();
    expect(screen.getByTestId('setting-frisch-escalating')).toBeChecked();
    expect(screen.getByTestId('setting-end-mode-rounds')).toBeChecked();
    expect(screen.getByTestId('setting-end-mode-score')).not.toBeChecked();
    expect(screen.getByTestId('setting-target-rounds')).toHaveValue(10);
    expect(screen.getByTestId('start-game-btn')).toBeEnabled();
  });

  it('blocks invalid non-positive or non-integer targetRounds and targetScore', () => {
    const onStart = vi.fn();
    render(<StartScreen onStart={onStart} />);

    const roundsInput = screen.getByTestId('setting-target-rounds');
    const startBtn = screen.getByTestId('start-game-btn');

    fireEvent.change(roundsInput, { target: { value: '0' } });
    expect(startBtn).toBeDisabled();
    expect(screen.getByTestId('settings-error')).toBeInTheDocument();

    fireEvent.change(roundsInput, { target: { value: '-3' } });
    expect(startBtn).toBeDisabled();

    fireEvent.change(roundsInput, { target: { value: '2.5' } });
    expect(startBtn).toBeDisabled();

    fireEvent.change(roundsInput, { target: { value: '13' } });
    expect(startBtn).toBeEnabled();

    // Switch to score mode and validate targetScore
    fireEvent.click(screen.getByTestId('setting-end-mode-score'));
    const scoreInput = screen.getByTestId('setting-target-score');
    expect(scoreInput).toHaveValue(200);

    fireEvent.change(scoreInput, { target: { value: '0' } });
    expect(startBtn).toBeDisabled();

    fireEvent.change(scoreInput, { target: { value: '150' } });
    expect(startBtn).toBeEnabled();

    fireEvent.click(startBtn);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledWith({
      suitHierarchyEnabled: false,
      frischEscalatingMin: true,
      gameEndMode: 'score',
      targetRounds: 13,
      targetScore: 150,
    });
  });
});

describe('TopHudBar, RTL/LTR isolation, toggles, and modals', () => {
  it('starts a game, renders HUD + 4 seats + 13 cards, and handles toggles & modals', () => {
    window.history.replaceState({}, '', '/?seed=42&fast=1');
    render(<App />);

    fireEvent.click(screen.getByTestId('start-game-btn'));

    expect(screen.getByTestId('top-hud')).toBeInTheDocument();
    expect(screen.getByTestId('hud-round')).toHaveTextContent('1/10');
    expect(screen.getByTestId('hud-trump')).toBeInTheDocument();
    expect(screen.getByTestId('hud-game-mode')).toBeInTheDocument();
    expect(screen.queryByTestId('hud-frisch')).not.toBeInTheDocument();
    expect(screen.queryByTestId('hud-ai-difficulty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('btn-speed-toggle')).not.toBeInTheDocument();

    for (let seat = 0; seat < 4; seat++) {
      expect(screen.getByTestId(`player-seat-${seat}`)).toBeInTheDocument();
      expect(screen.getByTestId(`seat-tricks-${seat}`)).toBeInTheDocument();
      expect(screen.getByTestId(`seat-score-${seat}`)).toBeInTheDocument();
    }

    const hand = screen.getByTestId('player-hand');
    expect(hand.querySelectorAll('[data-testid^="card-"]').length).toBe(13);

    // Scoreboard modal
    fireEvent.click(screen.getByTestId('btn-scoreboard'));
    expect(screen.getByTestId('scoreboard-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('סגור לוח ניקוד'));
    expect(screen.queryByTestId('scoreboard-modal')).not.toBeInTheDocument();

    // Open Settings modal for CRT, 4-color, sound, rules, new game
    fireEvent.click(screen.getByTestId('btn-settings'));
    expect(screen.getByTestId('settings-modal')).toBeInTheDocument();

    // Toggle CRT
    expect(screen.getByTestId('crt-overlay')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('btn-toggle-crt'));
    expect(screen.queryByTestId('crt-overlay')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('btn-toggle-crt'));
    expect(screen.getByTestId('crt-overlay')).toBeInTheDocument();

    // Toggle 4-color & sound
    const btn4c = screen.getByTestId('btn-toggle-4color');
    expect(btn4c).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btn4c);
    expect(btn4c).toHaveAttribute('aria-pressed', 'false');

    const btnSound = screen.getByTestId('btn-toggle-sound');
    expect(btnSound).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(btnSound);
    expect(btnSound).toHaveAttribute('aria-pressed', 'false');

    // Rules modal (opened from Settings)
    fireEvent.click(screen.getByTestId('btn-rules'));
    expect(screen.queryByTestId('settings-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('rules-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('סגור חוקים'));
    expect(screen.queryByTestId('rules-modal')).not.toBeInTheDocument();

    // New game returns to start screen (opened from Settings)
    fireEvent.click(screen.getByTestId('btn-settings'));
    fireEvent.click(screen.getByTestId('btn-new-game'));
    expect(screen.getByTestId('start-screen')).toBeInTheDocument();
  });

  it('supports AI difficulty presets, CustomAiModal model picker, and manual sliders tab', async () => {
    const { listAiModels } = await import('../../src/ai');
    window.history.replaceState({}, '', '/?seed=77&fast=1');
    render(<App />);

    // Default preset is grandmaster ("אלוף")
    expect(screen.getByTestId('difficulty-preset-grandmaster')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.queryByTestId('custom-ai-modal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('custom-depth-panel')).not.toBeInTheDocument();

    // Switch to medium
    fireEvent.click(screen.getByTestId('difficulty-preset-medium'));
    expect(screen.getByTestId('difficulty-preset-medium')).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // Clicking custom opens modal listing all registered AI models
    fireEvent.click(screen.getByTestId('difficulty-preset-custom'));
    expect(screen.getByTestId('custom-ai-modal')).toBeInTheDocument();
    const allModels = listAiModels();
    for (const model of allModels) {
      expect(screen.getByTestId(`custom-model-option-${model.id}`)).toBeInTheDocument();
    }

    // Pick a specific model -> closes modal and updates description
    fireEvent.click(screen.getByTestId('custom-model-option-v25-det-sampling-48w'));
    expect(screen.queryByTestId('custom-ai-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('difficulty-description')).toHaveTextContent(
      'v25-det-sampling-48w',
    );

    // Re-clicking custom opens modal again; switch to manual sliders tab
    fireEvent.click(screen.getByTestId('difficulty-preset-custom'));
    expect(screen.getByTestId('custom-ai-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('custom-tab-sliders'));
    expect(screen.getByTestId('custom-depth-panel')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('custom-slider-worlds'), {
      target: { value: '48' },
    });
    fireEvent.change(screen.getByTestId('custom-slider-endgame'), {
      target: { value: '6' },
    });
    fireEvent.change(screen.getByTestId('custom-slider-nodes'), {
      target: { value: '20000' },
    });
    fireEvent.change(screen.getByTestId('custom-slider-bidding'), {
      target: { value: '12' },
    });

    fireEvent.click(screen.getByTestId('custom-modal-confirm'));
    expect(screen.queryByTestId('custom-ai-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('difficulty-description')).toHaveTextContent('48');

    fireEvent.click(screen.getByTestId('start-game-btn'));
    expect(screen.getByTestId('top-hud')).toBeInTheDocument();
    expect(screen.queryByTestId('hud-ai-difficulty')).not.toBeInTheDocument();
  });
});
