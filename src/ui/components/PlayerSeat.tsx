import type { CSSProperties } from 'react';
import type { PlayerView, Seat } from '../../engine';
import { SEAT_NAMES } from '../state/constants';

interface PlayerSeatProps {
  view: PlayerView;
  seat: Seat;
  pendingTrickWinner?: Seat | null;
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

export function PlayerSeat({ view, seat, pendingTrickWinner = null }: PlayerSeatProps) {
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
        seat === 0 ? 'player-seat--human' : ''
      }`}
      data-testid={`player-seat-${seat}`}
      data-active-turn={isTurn ? 'true' : 'false'}
    >
      <div className="seat-header">
        <span className="seat-name">
          {isTurn && <span className="seat-turn-dot" aria-hidden="true" />}
          {SEAT_NAMES[seat]}
          {isDeclarer && <span title="כרוז">👑</span>}
        </span>
        {isDealer && (
          <span className="seat-badges">
            <span className="dealer-chip" title="מחלק">
              D
            </span>
          </span>
        )}
      </div>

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
