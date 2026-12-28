import type { PlayerView } from '../../engine';
import {
  DEFAULT_AI_DIFFICULTY,
  formatAiDifficultyBadge,
  type AiDifficultySelection,
} from '../../ai';
import { SEAT_NAMES, TRUMP_NAMES_HE, TRUMP_SYMBOLS } from '../state/constants';

interface TopHudBarProps {
  view: PlayerView;
  aiDifficulty?: AiDifficultySelection;
  fourColorDeck: boolean;
  crtEnabled: boolean;
  soundEnabled: boolean;
  isFastMode: boolean;
  onOpenScoreboard: () => void;
  onOpenRules: () => void;
  onToggleFourColor: () => void;
  onToggleCrt: () => void;
  onToggleSound: () => void;
  onToggleSpeed: () => void;
  onNewGame: () => void;
}

export function TopHudBar({
  view,
  aiDifficulty = DEFAULT_AI_DIFFICULTY,
  fourColorDeck,
  crtEnabled,
  soundEnabled,
  isFastMode,
  onOpenScoreboard,
  onOpenRules,
  onToggleFourColor,
  onToggleCrt,
  onToggleSound,
  onToggleSpeed,
  onNewGame,
}: TopHudBarProps) {
  const bidSum = view.bids.reduce<number>((acc, b) => acc + (b ?? 0), 0);

  return (
    <header className="top-hud" data-testid="top-hud">
      <div className="hud-group">
        <div className="balatro-chip balatro-chip--gold" data-testid="hud-round">
          <span>סיבוב</span>
          {view.settings.gameEndMode === 'rounds' ? (
            <span className="ltr-num mono-num">
              {view.roundNumber}/{view.settings.targetRounds}
            </span>
          ) : (
            <span className="ltr-num mono-num">
              {view.roundNumber} · יעד {view.settings.targetScore}
            </span>
          )}
          {view.isTiebreaker && <span>⚡ שובר שוויון</span>}
        </div>

        <div className="balatro-chip" data-testid="hud-trump">
          {view.currentTrump ? (
            <>
              <span>שליט:</span>
              <span className="ltr-num">
                {TRUMP_SYMBOLS[view.currentTrump]}
              </span>
              <span>{TRUMP_NAMES_HE[view.currentTrump]}</span>
              {view.declarer !== null && (
                <span>· 👑 {SEAT_NAMES[view.declarer]}</span>
              )}
            </>
          ) : (
            <>
              <span>מכרז פתוח</span>
              <span>· מינ׳</span>
              <span className="ltr-num">{view.minBid}</span>
            </>
          )}
        </div>

        <div
          className={`balatro-chip ${
            view.gameMode === 'up'
              ? 'balatro-chip--crimson'
              : view.gameMode === 'down'
                ? 'balatro-chip--blue'
                : ''
          }`}
          data-testid="hud-game-mode"
        >
          {view.gameMode === 'up' ? (
            <>
              <span>משחק למעלה (UP)</span>
              <span className="ltr-num mono-num">{bidSum}/13</span>
            </>
          ) : view.gameMode === 'down' ? (
            <>
              <span>משחק למטה (DOWN)</span>
              <span className="ltr-num mono-num">{bidSum}/13</span>
            </>
          ) : (
            <>
              <span>סכום חוזים:</span>
              <span className="ltr-num mono-num">{bidSum}/13</span>
            </>
          )}
        </div>

        <div
          className={`balatro-chip ${view.frischCount > 0 ? 'balatro-chip--purple' : ''}`}
          data-testid="hud-frisch"
        >
          <span>פריש</span>
          <span className="ltr-num mono-num">{view.frischCount}/3</span>
        </div>

        <div
          className="balatro-chip balatro-chip--emerald"
          data-testid="hud-ai-difficulty"
          title="רמת חשיבה של יריבי המחשב"
        >
          <span>{formatAiDifficultyBadge(aiDifficulty)}</span>
        </div>
      </div>

      <div className="hud-group">
        <button
          type="button"
          className="balatro-btn hud-btn"
          data-testid="btn-scoreboard"
          onClick={onOpenScoreboard}
        >
          📊 ניקוד
        </button>

        <button
          type="button"
          className="balatro-btn hud-btn"
          data-testid="btn-rules"
          onClick={onOpenRules}
        >
          📖 חוקים
        </button>

        <button
          type="button"
          className={`balatro-btn hud-btn ${fourColorDeck ? 'balatro-btn--blue' : ''}`}
          data-testid="btn-toggle-4color"
          aria-pressed={fourColorDeck}
          onClick={onToggleFourColor}
          title="החלף בין חפיסה ב-4 צבעים ל-2 צבעים"
        >
          {fourColorDeck ? '4 צבעים' : '2 צבעים'}
        </button>

        <button
          type="button"
          className={`balatro-btn hud-btn ${crtEnabled ? 'balatro-btn--purple' : ''}`}
          data-testid="btn-toggle-crt"
          aria-pressed={crtEnabled}
          onClick={onToggleCrt}
          title="הפעל/כבה אפקט CRT"
        >
          CRT
        </button>

        <button
          type="button"
          className={`balatro-btn hud-btn ${soundEnabled ? 'balatro-btn--emerald' : ''}`}
          data-testid="btn-toggle-sound"
          aria-pressed={soundEnabled}
          onClick={onToggleSound}
          title="הפעל/השתק סאונד"
        >
          {soundEnabled ? '🔊' : '🔇'}
        </button>

        <button
          type="button"
          className={`balatro-btn hud-btn ${isFastMode ? 'balatro-btn--gold' : ''}`}
          data-testid="btn-speed-toggle"
          aria-pressed={isFastMode}
          onClick={onToggleSpeed}
          title="מהירות יריבי מחשב"
        >
          <span className="ltr-num">{isFastMode ? '⚡ 2x' : '1x'}</span>
        </button>

        <button
          type="button"
          className="balatro-btn balatro-btn--crimson hud-btn"
          data-testid="btn-new-game"
          onClick={onNewGame}
        >
          משחק חדש
        </button>
      </div>
    </header>
  );
}
