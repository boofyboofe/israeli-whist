import { useState, type FormEvent } from 'react';
import { DEFAULT_SETTINGS, SEATS, type GameSettings, type Seat } from '../../engine';
import { AI_DIFFICULTY_META, DEFAULT_AI_DIFFICULTY, type AiDifficultyPreset } from '../../ai';
import { TURN_TIMER_PRESETS } from '../../multiplayer';
import type { MultiplayerController } from '../state/useMultiplayerController';

interface MultiplayerLobbyProps {
  mp: MultiplayerController;
  initialRoomCode?: string | null;
  onBackToSingle: () => void;
}

const SEAT_LABELS: Record<Seat, string> = {
  0: 'דרום',
  1: 'מערב',
  2: 'צפון',
  3: 'מזרח',
};

const SEAT_COMPASS: Record<Seat, string> = {
  0: '↓',
  1: '←',
  2: '↑',
  3: '→',
};

const HERO_CARDS = [
  { symbol: '♠', color: '#1c222e', rot: '-16deg', tx: '6px', ty: '8px', delay: '0s' },
  { symbol: '♥', color: '#e63946', rot: '-5deg', tx: '2px', ty: '1px', delay: '0.2s' },
  { symbol: '♦', color: '#0077cc', rot: '5deg', tx: '-2px', ty: '1px', delay: '0.4s' },
  { symbol: '♣', color: '#15803d', rot: '16deg', tx: '-6px', ty: '8px', delay: '0.6s' },
] as const;

const ROUND_PRESETS = [5, 10, 13] as const;
const SCORE_PRESETS = [100, 200, 300] as const;

export function MultiplayerLobby({
  mp,
  initialRoomCode = null,
  onBackToSingle,
}: MultiplayerLobbyProps) {
  const [joinCode, setJoinCode] = useState<string>(initialRoomCode ?? '');
  const [localName, setLocalName] = useState<string>(mp.playerName);
  const { snapshot } = mp;
  const lobby = snapshot.lobby;

  const commitName = (next: string) => {
    setLocalName(next);
    mp.setPlayerName(next);
  };

  const handleCreate = () => {
    mp.setPlayerName(localName);
    mp.createRoom(DEFAULT_SETTINGS, DEFAULT_AI_DIFFICULTY);
  };

  const handleJoin = (e: FormEvent) => {
    e.preventDefault();
    mp.setPlayerName(localName);
    mp.joinRoom(joinCode);
  };

  const updateSetting = <K extends keyof GameSettings>(
    key: K,
    value: GameSettings[K],
  ) => {
    if (!lobby || !snapshot.isHost) return;
    mp.updateSettings({ ...lobby.settings, [key]: value });
  };

  const setDifficultyPreset = (preset: AiDifficultyPreset) => {
    if (!lobby || !snapshot.isHost || preset === 'custom') return;
    mp.updateAiDifficulty({ ...lobby.aiDifficulty, preset });
  };

  // Mode A: Entry screen (create or join)
  if (!lobby) {
    const isConnecting = snapshot.connectionStatus === 'connecting';
    const hasInvite = Boolean(initialRoomCode && initialRoomCode.trim().length > 0);

    return (
      <section className="start-screen mp-lobby-screen" data-testid="mp-lobby">
        <div className="start-hero mp-hero">
          <div className="start-card-fan" aria-hidden="true">
            {HERO_CARDS.map((card) => (
              <div
                key={card.symbol}
                className="start-mini-card"
                style={{
                  color: card.color,
                  ['--fan-rot' as string]: card.rot,
                  ['--fan-tx' as string]: card.tx,
                  ['--fan-ty' as string]: card.ty,
                  ['--fan-delay' as string]: card.delay,
                }}
              >
                <span className="start-mini-card-pip">{card.symbol}</span>
              </div>
            ))}
          </div>
          <h1 className="start-logo mp-logo">משחק עם חברים</h1>
          <div className="mp-subtitle-pill">
            אונליין בדפדפן · <span className="ltr-num">2–4</span> שחקנים · ללא הרשמה
          </div>
        </div>

        <div className="balatro-panel start-card mp-lobby-card mp-entry-card">
          {hasInvite && (
            <div className="mp-invite-banner" role="status">
              <span aria-hidden="true">✉️</span>
              <span>
                הוזמנת לחדר{' '}
                <strong className="ltr-num mono-num mp-invite-code">{initialRoomCode}</strong>{' '}
                — הזן שם ולחץ הצטרף
              </span>
            </div>
          )}

          {/* Step 1: Compact single-row name bar */}
          <label className="mp-identity-panel">
            <span className="mp-step-header">
              <span className="mp-step-badge ltr-num">1</span>
              <span className="start-section-title">השם שלך</span>
            </span>
            <input
              type="text"
              className="balatro-input mp-name-input"
              data-testid="mp-name-input"
              maxLength={20}
              placeholder="הכנס כינוי..."
              value={localName}
              onChange={(e) => commitName(e.target.value)}
            />
          </label>

          {/* Step 2: Create vs Join */}
          <div className="mp-entry-grid">
            <div className="mp-action-card mp-action-card--create">
              <div className="mp-step-header">
                <span className="mp-step-badge mp-step-badge--gold ltr-num">2א</span>
                <span className="mp-action-icon" aria-hidden="true">🃏</span>
                <span className="start-section-title">פתח שולחן חדש</span>
              </div>
              <p className="mp-action-desc">
                קבל קוד וקישור הזמנה לחברים. פנויים יושלמו בבוטים.
              </p>
              <button
                type="button"
                className="balatro-btn balatro-btn--gold mp-action-cta"
                data-testid="mp-create-btn"
                disabled={isConnecting}
                onClick={handleCreate}
              >
                צור חדר חדש
              </button>
            </div>

            <div
              className={`mp-action-card mp-action-card--join ${
                hasInvite ? 'mp-action-card--invited' : ''
              }`}
            >
              <div className="mp-step-header">
                <span className="mp-step-badge mp-step-badge--blue ltr-num">2ב</span>
                <span className="mp-action-icon" aria-hidden="true">🔑</span>
                <span className="start-section-title">הצטרף עם קוד</span>
              </div>
              <p className="mp-action-desc">
                קיבלת קוד מחבר? הזן והיכנס מיד לשולחן.
              </p>
              <form className="mp-join-form" onSubmit={handleJoin}>
                <input
                  type="text"
                  className="balatro-input mp-code-input ltr-num mono-num"
                  data-testid="mp-code-input"
                  maxLength={8}
                  placeholder="AB12C"
                  aria-label="קוד חדר"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                />
                <button
                  type="submit"
                  className="balatro-btn balatro-btn--blue mp-join-submit"
                  data-testid="mp-join-btn"
                  disabled={joinCode.trim().length === 0 || isConnecting}
                >
                  {isConnecting ? 'מתחבר...' : 'הצטרף'}
                </button>
              </form>
            </div>
          </div>

          {isConnecting && (
            <div className="mp-connecting-banner" role="status">
              <span className="mp-pulse-dot" aria-hidden="true" />
              <span>
                מתחבר לחדר <strong className="ltr-num mono-num">{snapshot.roomCode}</strong>... (מחוברים ב-P2P:{' '}
                <strong className="ltr-num mono-num">{snapshot.connectedPeerCount}</strong>)
              </span>
            </div>
          )}

          {snapshot.error && (
            <div className="validation-error" role="alert" data-testid="mp-error">
              {snapshot.error}
            </div>
          )}

          <div className="mp-entry-footer">
            <button
              type="button"
              className="balatro-btn balatro-btn--sm mp-back-btn"
              data-testid="mp-back-btn"
              onClick={() => {
                mp.leaveRoom();
                onBackToSingle();
              }}
            >
              → חזרה למשחק יחיד
            </button>
          </div>
        </div>
      </section>
    );
  }

  // Mode B: Connected in a room lobby (single-screen compact layout)
  const humanCount = lobby.seats.filter((s) => s.kind === 'human').length;
  const botCount = lobby.seats.filter((s) => s.kind === 'bot').length;
  const autoFillBots = Math.max(0, 4 - humanCount);
  const difficultyMetaList = AI_DIFFICULTY_META.filter((m) => m.id !== 'custom');

  return (
    <section className="start-screen mp-lobby-screen" data-testid="mp-room-lobby">
      <div className="balatro-panel start-card mp-lobby-card mp-room-card">
        {/* Single-row Room Header */}
        <div className="mp-room-header">
          <div className="mp-room-code-row">
            <span className="mp-room-code-label">קוד:</span>
            <span className="mp-room-code ltr-num mono-num" data-testid="mp-room-code">
              {lobby.roomCode}
            </span>
            <span className="balatro-chip balatro-chip--emerald mp-mini-chip">
              👥 <span className="ltr-num mono-num">{humanCount}/4</span>
            </span>
            <span
              className={`balatro-chip ${snapshot.connectedPeerCount > 0 ? 'balatro-chip--emerald' : 'balatro-chip--gold'} mp-mini-chip`}
              data-testid="mp-peer-count"
              title="מספר חיבורי WebRTC P2P פעילים"
            >
              P2P: <span className="ltr-num mono-num">{snapshot.connectedPeerCount}</span>
            </span>
            {botCount > 0 && (
              <span className="balatro-chip balatro-chip--purple mp-mini-chip">
                🤖 <span className="ltr-num mono-num">{botCount}</span>
              </span>
            )}
          </div>

          <div className="mp-room-header-actions">
            <button
              type="button"
              className={`balatro-btn balatro-btn--sm ${
                mp.inviteCopied ? 'balatro-btn--emerald' : 'balatro-btn--blue'
              } mp-invite-btn`}
              data-testid="mp-copy-invite-btn"
              onClick={mp.copyInviteLink}
            >
              {mp.inviteCopied ? '✓ הועתק!' : '🔗 העתק קישור'}
            </button>
            <button
              type="button"
              className="balatro-btn balatro-btn--crimson balatro-btn--sm"
              data-testid="mp-leave-btn"
              onClick={() => mp.leaveRoom()}
            >
              עזוב
            </button>
          </div>
        </div>

        {/* Slim Guide Strip */}
        <div className="mp-guide-strip" role="note">
          <span aria-hidden="true">{snapshot.isHost ? '🎯' : '🪑'}</span>
          <span>
            {snapshot.isHost
              ? 'שלח קישור לחברים ולחץ התחל — מושבים פנויים יושלמו אוטומטית בבוטים.'
              : 'הצטרפת לשולחן! אפשר לעבור למושב פנוי או להמתין שהמארח יתחיל.'}
          </span>
        </div>

        {/* 4 Seats: 1 row on desktop, 2x2 on mobile */}
        <div className="mp-seat-grid">
          {SEATS.map((seat) => {
            const occ = lobby.seats[seat];
            const isMe = seat === snapshot.mySeat;
            const isHostSeat = seat === lobby.hostSeat;
            const isDisconnected = occ.kind === 'human' && !occ.connected;

            const seatStateClass = isMe
              ? 'mp-seat-card--me'
              : isDisconnected
                ? 'mp-seat-card--disconnected'
                : occ.kind === 'human'
                  ? 'mp-seat-card--human'
                  : occ.kind === 'bot'
                    ? 'mp-seat-card--bot'
                    : 'mp-seat-card--empty';

            const badgeClass = isMe
              ? 'mp-badge--me'
              : isDisconnected
                ? 'mp-badge--disconnected'
                : `mp-badge--${occ.kind}`;

            const badgeLabel =
              occ.kind === 'human'
                ? occ.connected
                  ? isMe
                    ? 'את/ה'
                    : 'מחובר'
                  : 'מנותק'
                : occ.kind === 'bot'
                  ? 'בוט'
                  : 'פנוי';

            const avatarIcon =
              occ.kind === 'human'
                ? isDisconnected
                  ? '⚠️'
                  : '🧑'
                : occ.kind === 'bot'
                  ? '🤖'
                  : '➕';

            return (
              <div
                key={seat}
                className={`mp-seat-card ${seatStateClass}`}
                data-testid={`mp-seat-${seat}`}
              >
                <div className="mp-seat-card-top">
                  <span className="mp-seat-label">
                    <span className="mp-seat-compass ltr-num" aria-hidden="true">
                      {SEAT_COMPASS[seat]}
                    </span>
                    <span>{SEAT_LABELS[seat]}</span>
                    {isHostSeat && (
                      <span title="מארח החדר" aria-label="מארח">
                        👑
                      </span>
                    )}
                  </span>
                  <span className={`mp-badge ${badgeClass}`}>{badgeLabel}</span>
                </div>

                <div className="mp-seat-identity">
                  <span className="mp-seat-avatar" aria-hidden="true">
                    {avatarIcon}
                  </span>
                  <div
                    className={`mp-seat-name ${
                      occ.kind === 'empty' ? 'mp-seat-name--empty' : ''
                    }`}
                  >
                    {occ.kind === 'human'
                      ? occ.name
                      : occ.kind === 'bot'
                        ? occ.name
                        : 'ממתין...'}
                  </div>
                </div>

                <div className="mp-seat-actions">
                  {occ.kind === 'empty' && !isMe && (
                    <button
                      type="button"
                      className="balatro-btn balatro-btn--sm balatro-btn--emerald mp-seat-btn"
                      onClick={() => mp.claimSeat(seat)}
                    >
                      שב כאן
                    </button>
                  )}
                  {snapshot.isHost && occ.kind !== 'human' && (
                    <button
                      type="button"
                      className={`balatro-btn balatro-btn--sm mp-seat-btn ${
                        occ.kind === 'bot' ? '' : 'balatro-btn--purple'
                      }`}
                      data-testid={`mp-toggle-bot-${seat}`}
                      onClick={() => mp.toggleBot(seat)}
                    >
                      {occ.kind === 'bot' ? 'פנה' : '+ בוט'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Compact Settings Section */}
        <div className="mp-settings-section">
          {!snapshot.isHost && (
            <span className="mp-lock-hint">🔒 ההגדרות נקבעות ע״י המארח</span>
          )}

          <div className="start-options-grid mp-options-grid">
            <div className="start-subpanel mp-subpanel">
              <span className="start-section-title mp-subpanel-title">חוקי שולחן</span>
              <label className="start-toggle-row mp-toggle-row">
                <span className="mp-toggle-inline">
                  <span className="start-toggle-title">דירוג צורות</span>
                  <span className="start-toggle-hint ltr-num">NT&gt;♠&gt;♥&gt;♦&gt;♣</span>
                </span>
                <input
                  type="checkbox"
                  className="balatro-switch"
                  disabled={!snapshot.isHost}
                  checked={lobby.settings.suitHierarchyEnabled}
                  onChange={(e) =>
                    updateSetting('suitHierarchyEnabled', e.target.checked)
                  }
                />
              </label>
              <label className="start-toggle-row mp-toggle-row">
                <span className="mp-toggle-inline">
                  <span className="start-toggle-title">מינימום עולה בפריש</span>
                  <span className="start-toggle-hint ltr-num">5→8</span>
                </span>
                <input
                  type="checkbox"
                  className="balatro-switch"
                  disabled={!snapshot.isHost}
                  checked={lobby.settings.frischEscalatingMin}
                  onChange={(e) =>
                    updateSetting('frischEscalatingMin', e.target.checked)
                  }
                />
              </label>
            </div>

            <div className="start-subpanel mp-subpanel">
              <span className="start-section-title mp-subpanel-title">
                אורך משחק ורמת בוטים
              </span>
              <div className="mp-length-bar">
                <button
                  type="button"
                  className={`balatro-btn balatro-btn--sm mp-compact-btn ${
                    lobby.settings.gameEndMode === 'rounds' ? 'balatro-btn--gold' : ''
                  }`}
                  disabled={!snapshot.isHost}
                  onClick={() => updateSetting('gameEndMode', 'rounds')}
                >
                  סיבובים
                </button>
                <button
                  type="button"
                  className={`balatro-btn balatro-btn--sm mp-compact-btn ${
                    lobby.settings.gameEndMode === 'score' ? 'balatro-btn--gold' : ''
                  }`}
                  disabled={!snapshot.isHost}
                  onClick={() => updateSetting('gameEndMode', 'score')}
                >
                  יעד
                </button>
                <span className="mp-bar-sep" aria-hidden="true">|</span>
                {(lobby.settings.gameEndMode === 'rounds'
                  ? ROUND_PRESETS
                  : SCORE_PRESETS
                ).map((preset) => {
                  const isActive =
                    lobby.settings.gameEndMode === 'rounds'
                      ? lobby.settings.targetRounds === preset
                      : lobby.settings.targetScore === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`balatro-btn balatro-btn--sm mp-preset-btn ${
                        isActive ? 'balatro-btn--emerald' : ''
                      }`}
                      disabled={!snapshot.isHost}
                      onClick={() =>
                        lobby.settings.gameEndMode === 'rounds'
                          ? updateSetting('targetRounds', preset)
                          : updateSetting('targetScore', preset)
                      }
                    >
                      <span className="ltr-num mono-num">{preset}</span>
                    </button>
                  );
                })}
              </div>

              <div className="mp-diff-row">
                {difficultyMetaList.map((meta) => (
                  <button
                    key={meta.id}
                    type="button"
                    title={meta.description}
                    className={`balatro-btn balatro-btn--sm mp-compact-btn ${
                      lobby.aiDifficulty.preset === meta.id ? 'balatro-btn--purple' : ''
                    }`}
                    disabled={!snapshot.isHost}
                    onClick={() => setDifficultyPreset(meta.id)}
                  >
                    {meta.label}
                  </button>
                ))}
              </div>

              <div className="mp-timer-row" role="group" aria-label="טיימר לתור">
                <span className="mp-timer-label">⏱ טיימר:</span>
                {TURN_TIMER_PRESETS.map((sec) => {
                  const isActive = lobby.turnTimerSeconds === sec;
                  const testId = sec === null ? 'mp-timer-off' : `mp-timer-${sec}`;
                  return (
                    <button
                      key={sec === null ? 'off' : sec}
                      type="button"
                      data-testid={testId}
                      aria-pressed={isActive}
                      disabled={!snapshot.isHost}
                      className={`balatro-btn balatro-btn--sm mp-timer-btn ${
                        isActive ? 'balatro-btn--gold' : ''
                      }`}
                      onClick={() => mp.updateTurnTimer(sec)}
                    >
                      {sec === null ? 'ללא' : (
                        <span className="ltr-num mono-num">{sec}s</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {snapshot.error && (
          <div className="validation-error" role="alert">
            {snapshot.error}
          </div>
        )}

        {snapshot.isHost ? (
          <button
            type="button"
            className="balatro-btn balatro-btn--gold start-cta-btn mp-start-cta"
            data-testid="mp-start-btn"
            onClick={() => mp.startGame()}
          >
            <span>▶ התחל משחק</span>
            <span className="mp-start-pill ltr-num mono-num">
              {humanCount} שחקנים · {autoFillBots} בוטים
            </span>
          </button>
        ) : (
          <div className="mp-waiting-host" role="status">
            <span className="mp-pulse-dot" aria-hidden="true" />
            <span>
              ממתין למארח... (<span className="ltr-num mono-num">{humanCount}/4</span>)
            </span>
          </div>
        )}

        <p className="mp-footer-tip">
          💡 בניתוק מארח, האירוח עובר אוטומטית לשחקן הבא.
        </p>
      </div>
    </section>
  );
}
