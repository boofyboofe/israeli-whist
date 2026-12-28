import type { CSSProperties } from 'react';
import type { PlayerView, Seat } from '../../engine';
import { SEAT_NAMES } from '../state/constants';

interface PlayerSeatProps {
  view: PlayerView;
  seat: Seat;
}

export function PlayerSeat({ view, seat }: PlayerSeatProps) {
  const isTurn =
    (view.phase === 'bidding_opening' ||
      view.phase === 'bidding_contract' ||
      view.phase === 'trick_play') &&
    view.currentTurn === seat;

  const isDealer = view.dealer === seat;
  const isDeclarer = view.declarer === seat;
  const bid = view.bids[seat];
  const tricks = view.tricksWon[seat];
  const score = view.scores[seat];
  const handCount = view.handCounts[seat];

  const remainingTricks = 13 - view.completedTricks.length;
  let trickPillClass = 'seat-stat-pill';
  if (view.phase === 'trick_play' && bid !== null) {
    if (tricks === bid) {
      trickPillClass += ' seat-stat-pill--hit';
    } else if (tricks > bid || tricks + remainingTricks < bid) {
      trickPillClass += ' seat-stat-pill--bust';
    }
  }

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
          {SEAT_NAMES[seat]}
          {isDeclarer && <span title="כרוז">👑</span>}
        </span>
        <span className="seat-badges">
          {isDealer && (
            <span className="dealer-chip" title="מחלק">
              D
            </span>
          )}
          {seat !== 0 && (
            <span className="seat-stat-pill" title="קלפים ביד">
              🃏 <span className="ltr-num">{handCount}</span>
            </span>
          )}
        </span>
      </div>

      <div className="seat-stats">
        <span className="seat-stat-pill" data-testid={`seat-bid-${seat}`}>
          חוזה:{' '}
          <span className="ltr-num mono-num">{bid !== null ? bid : '—'}</span>
        </span>

        <span className={trickPillClass} data-testid={`seat-tricks-${seat}`}>
          לקיחות:{' '}
          <span className="ltr-num mono-num">
            {bid !== null ? `${tricks}/${bid}` : tricks}
          </span>
        </span>

        <span className="seat-stat-pill" data-testid={`seat-score-${seat}`}>
          נק׳:{' '}
          <span className="ltr-num mono-num">{score}</span>
        </span>
      </div>

      {tricks > 0 && (view.phase === 'trick_play' || view.phase === 'round_scoring') && (
        <div
          className="trick-stacks"
          data-testid={`seat-trick-stacks-${seat}`}
          aria-label={`ערמות לקיחות שנאספו: ${tricks}`}
          title={`${tricks} לקיחות שנאספו`}
        >
          {Array.from({ length: tricks }, (_, idx) => (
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
      )}
    </div>
  );
}
