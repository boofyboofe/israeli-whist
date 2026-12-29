import { useEffect, useState } from 'react';
import type { PlayerView } from '../../engine';
import type { TurnTimerState } from '../../multiplayer';
import { getTrumpColor, TRUMP_NAMES_HE, TRUMP_SYMBOLS } from '../state/constants';

interface RoomBadgeProps {
  roomCode: string;
  isHost: boolean;
  onCopyInvite: () => void;
}

interface TopHudBarProps {
  view: PlayerView;
  fourColorDeck: boolean;
  roomBadge?: RoomBadgeProps;
  turnTimer?: TurnTimerState | null;
  onOpenScoreboard: () => void;
  onOpenSettings: () => void;
}

function GoldChipIcon() {
  return (
    <svg
      className="hud-gold-chip"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="#f5b82e" stroke="#9e6b07" strokeWidth="1.5" />
      <circle
        cx="12"
        cy="12"
        r="8"
        fill="none"
        stroke="#fff3c4"
        strokeWidth="2"
        strokeDasharray="3.2 3.1"
      />
      <circle cx="12" cy="12" r="5.2" fill="#f5b82e" stroke="#9e6b07" strokeWidth="1.2" />
    </svg>
  );
}

export function TopHudBar({
  view,
  fourColorDeck,
  roomBadge,
  turnTimer = null,
  onOpenScoreboard,
  onOpenSettings,
}: TopHudBarProps) {
  const bidSum = view.bids.reduce<number>((acc, b) => acc + (b ?? 0), 0);
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!turnTimer) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 200);
    return () => window.clearInterval(id);
  }, [turnTimer?.expiresAtMs, turnTimer?.totalSeconds, turnTimer?.seat]);

  const remainingMs = turnTimer ? Math.max(0, turnTimer.expiresAtMs - now) : 0;
  const remainingSec = Math.ceil(remainingMs / 1000);
  const timerPct = turnTimer
    ? Math.min(100, Math.max(0, (remainingMs / (turnTimer.totalSeconds * 1000)) * 100))
    : 0;
  const isMyTimer =
    turnTimer !== null && (turnTimer.seat === null || turnTimer.seat === view.mySeat);
  const timerUrgencyClass =
    turnTimer === null
      ? ''
      : remainingSec <= 5
        ? 'hud-timer--urgent'
        : remainingSec <= 10
          ? 'hud-timer--warn'
          : isMyTimer
            ? 'hud-timer--mine'
            : '';

  return (
    <header className="top-hud" data-testid="top-hud">
      <div className="hud-group hud-group--right">
        <div className="hud-box hud-box--gold" data-testid="hud-round">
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

        <div className="hud-box" data-testid="hud-trump">
          {view.currentTrump ? (
            <>
              <span>שליט:</span>
              <span
                className="hud-trump-value"
                style={{ color: getTrumpColor(view.currentTrump, fourColorDeck) }}
              >
                <span className="ltr-num">{TRUMP_SYMBOLS[view.currentTrump]}</span>{' '}
                <span>{TRUMP_NAMES_HE[view.currentTrump]}</span>
              </span>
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
          className={`hud-box ${
            view.gameMode === 'up'
              ? 'hud-box--crimson'
              : view.gameMode === 'down'
                ? 'hud-box--blue'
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

        {turnTimer && (
          <div
            className={`hud-box hud-turn-timer ${timerUrgencyClass}`}
            data-testid="hud-turn-timer"
            role="timer"
            aria-label={`זמן שנותר לתור: ${remainingSec} שניות`}
          >
            <span aria-hidden="true">⏱</span>
            <span className="ltr-num mono-num">{remainingSec}s</span>
            <span
              className="hud-timer-bar"
              style={{ width: `${timerPct.toFixed(1)}%` }}
              aria-hidden="true"
            />
          </div>
        )}
      </div>

      <div className="hud-group hud-group--center">
        <button
          type="button"
          className="balatro-btn hud-scoreboard-btn"
          data-testid="btn-scoreboard"
          onClick={onOpenScoreboard}
        >
          <GoldChipIcon />
          <span>ניקוד</span>
        </button>
      </div>

      <div className="hud-group hud-group--left">
        {roomBadge && (
          <button
            type="button"
            className="balatro-btn hud-btn mp-hud-room-btn"
            data-testid="hud-room-badge"
            title="לחץ להעתקת קישור הזמנה לחדר"
            onClick={roomBadge.onCopyInvite}
          >
            <span>{roomBadge.isHost ? '👑' : '🔗'}</span>
            <span className="ltr-num mono-num">{roomBadge.roomCode}</span>
          </button>
        )}
        <button
          type="button"
          className="balatro-btn hud-btn"
          data-testid="btn-settings"
          onClick={onOpenSettings}
        >
          ⚙️ הגדרות
        </button>
      </div>
    </header>
  );
}
