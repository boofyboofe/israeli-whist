interface SettingsModalProps {
  fourColorDeck: boolean;
  crtEnabled: boolean;
  soundEnabled: boolean;
  onToggleFourColor: () => void;
  onToggleCrt: () => void;
  onToggleSound: () => void;
  onOpenRules: () => void;
  onNewGame: () => void;
  onClose: () => void;
}

export function SettingsModal({
  fourColorDeck,
  crtEnabled,
  soundEnabled,
  onToggleFourColor,
  onToggleCrt,
  onToggleSound,
  onOpenRules,
  onNewGame,
  onClose,
}: SettingsModalProps) {
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="הגדרות"
      onClick={onClose}
    >
      <div
        className="balatro-panel modal-card"
        data-testid="settings-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title">⚙️ הגדרות</h2>
          <button
            type="button"
            className="balatro-btn balatro-btn--sm"
            onClick={onClose}
            aria-label="סגור הגדרות"
          >
            ✕
          </button>
        </div>

        <div className="settings-modal-list">
          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-title">צבעי חפיסה</span>
              <span className="setting-desc">החלף בין 4 צבעים ל-2 צבעים</span>
            </div>
            <button
              type="button"
              className={`balatro-btn hud-btn ${fourColorDeck ? 'balatro-btn--blue' : ''}`}
              data-testid="btn-toggle-4color"
              aria-pressed={fourColorDeck}
              onClick={onToggleFourColor}
            >
              {fourColorDeck ? '4 צבעים' : '2 צבעים'}
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-title">אפקט CRT</span>
              <span className="setting-desc">קווי סריקה ווינייט בסגנון רטרו</span>
            </div>
            <button
              type="button"
              className={`balatro-btn hud-btn ${crtEnabled ? 'balatro-btn--purple' : ''}`}
              data-testid="btn-toggle-crt"
              aria-pressed={crtEnabled}
              onClick={onToggleCrt}
            >
              {crtEnabled ? 'פעיל' : 'כבוי'}
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-title">קול</span>
              <span className="setting-desc">אפקטים קוליים במהלך המשחק</span>
            </div>
            <button
              type="button"
              className={`balatro-btn hud-btn ${soundEnabled ? 'balatro-btn--emerald' : ''}`}
              data-testid="btn-toggle-sound"
              aria-pressed={soundEnabled}
              onClick={onToggleSound}
            >
              {soundEnabled ? '🔊 פעיל' : '🔇 מושתק'}
            </button>
          </div>
        </div>

        <div className="settings-modal-actions">
          <button
            type="button"
            className="balatro-btn"
            data-testid="btn-rules"
            onClick={onOpenRules}
          >
            📖 חוקי המשחק
          </button>

          <button
            type="button"
            className="balatro-btn balatro-btn--crimson"
            data-testid="btn-new-game"
            onClick={onNewGame}
          >
            משחק חדש
          </button>
        </div>
      </div>
    </div>
  );
}
