import type { CSSProperties } from 'react';
import type { PlayerView, Seat } from '../../engine';
import { SEAT_NAMES } from '../state/constants';

interface PlayerSeatProps {
  view: PlayerView;
  seat: Seat;
  pendingTrickWinner?: Seat | null;
  seatNames?: Record<Seat, string>;
  statusBadge?: 'host' | 'bot' | 'disconnected';
  onReplaceWithBot?: () => void;
}

function GoldenChipIcon() {
  return (
    <svg
      className="seat-gold-chip"
      viewBox="0 0 24 24"
      width="18"
      height="18"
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

export function PlayerSeat({
  view,
  seat,
  pendingTrickWinner = null,
  seatNames = SEAT_NAMES,
  statusBadge,
  onReplaceWithBot,
}: PlayerSeatProps) {
  const isTurn =
    (view.phase === 'bidding_opening' ||
      view.phase === 'bidding_contract' ||
      view.phase === 'trick_play') &&
    view.currentTurn === seat;

  const isDealer = view.dealer === seat;
  const isDeclarer = view.declarer === seat;
  const bid = view.bids[seat];
  const tricks = view.tricksWon[seat];
  const displayedTricks =
    pendingTrickWinner === seat ? Math.max(0, tricks - 1) : tricks;
  const score = view.scores[seat];

  const remainingTricks = 13 - view.completedTricks.length;
  let tricksClass = 'seat-tricks';
  if (view.phase === 'trick_play' && bid !== null) {
    if (displayedTricks === bid) {
      tricksClass += ' seat-tricks--hit';
    } else if (displayedTricks > bid || displayedTricks + remainingTricks < bid) {
      tricksClass += ' seat-tricks--bust';
    }
  }

  const showPackets =
    displayedTricks > 0 &&
    (view.phase === 'trick_play' || view.phase === 'round_scoring');

  return (
    <div
      className={`player-seat ${isTurn ? 'player-seat--active' : ''} ${
        seat === view.mySeat ? 'player-seat--human' : ''
      } ${statusBadge === 'disconnected' ? 'player-seat--disconnected' : ''}`}
      data-testid={`player-seat-${seat}`}
      data-active-turn={isTurn ? 'true' : 'false'}
    >
      <div className="seat-header">
        <span className="seat-name">
          {isTurn && <span className="seat-turn-dot" aria-hidden="true" />}
          {seatNames[seat]}
          {isDeclarer && <span title="כרוז">👑</span>}
        </span>
        <span className="seat-badges">
          {statusBadge === 'host' && (
            <span className="mp-seat-mini-badge mp-seat-mini-badge--host" title="מארח">
              H
            </span>
          )}
          {statusBadge === 'bot' && (
            <span className="mp-seat-mini-badge mp-seat-mini-badge--bot" title="בוט">
              BOT
            </span>
          )}
          {statusBadge === 'disconnected' && (
            <span className="mp-seat-mini-badge mp-seat-mini-badge--dc" title="מנותק">
              !
            </span>
          )}
          {isDealer && (
            <span className="dealer-chip" title="מחלק">
              D
            </span>
          )}
        </span>
      </div>

      {statusBadge === 'disconnected' && onReplaceWithBot && (
        <button
          type="button"
          className="balatro-btn balatro-btn--sm balatro-btn--crimson seat-replace-bot-btn"
          data-testid={`btn-replace-bot-${seat}`}
          onClick={onReplaceWithBot}
        >
          החלף בבוט
        </button>
      )}

      <div className="seat-stats">
        <span className={tricksClass} data-testid={`seat-tricks-${seat}`}>
          <span className="ltr-num mono-num">
            {bid !== null ? `${displayedTricks}/${bid}` : `${displayedTricks}/—`}
          </span>
        </span>

        <span className="seat-score" data-testid={`seat-score-${seat}`}>
          <GoldenChipIcon />
          <span className="ltr-num mono-num">{score}</span>
        </span>
      </div>

      <div
        className="trick-stacks"
        data-testid={`seat-trick-stacks-${seat}`}
        aria-label={`ערמות לקיחות שנאספו: ${displayedTricks}`}
        title={showPackets ? `${displayedTricks} לקיחות שנאספו` : undefined}
      >
        {showPackets &&
          Array.from({ length: displayedTricks }, (_, idx) => (
            <span
              key={idx}
              className="trick-stack-packet"
              style={{
                '--stack-rot': `${idx % 2 === 0 ? -3 : 3}deg`,
              } as CSSProperties}
              aria-hidden="true"
            />
          ))}
      </div>
    </div>
  );
}
