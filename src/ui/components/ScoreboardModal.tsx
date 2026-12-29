import type { PlayerView, Seat } from '../../engine';
import { SEAT_NAMES, TRUMP_SYMBOLS } from '../state/constants';

interface ScoreboardModalProps {
  view: PlayerView;
  seatNames?: Record<Seat, string>;
  onClose: () => void;
}

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export function ScoreboardModal({
  view,
  seatNames = SEAT_NAMES,
  onClose,
}: ScoreboardModalProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="balatro-panel modal-card"
        data-testid="scoreboard-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title">📊 לוח ניקוד מצטבר</h2>
          <button
            type="button"
            className="balatro-btn balatro-btn--sm"
            onClick={onClose}
            aria-label="סגור לוח ניקוד"
          >
            ✕ סגור
          </button>
        </div>

        <table className="score-table">
          <thead>
            <tr>
              <th>סיבוב</th>
              <th>שליט</th>
              {SEATS.map((seat) => (
                <th key={seat}>{seatNames[seat]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.roundHistory.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--text-secondary)', padding: '16px' }}>
                  עדיין לא הושלם סיבוב במשחק זה.
                </td>
              </tr>
            ) : (
              view.roundHistory.map((row) => (
                <tr key={row.roundNumber}>
                  <td>
                    <span className="ltr-num mono-num">{row.roundNumber}</span>
                    {row.isTiebreaker ? ' ⚡' : ''}
                  </td>
                  <td>
                    <span className="ltr-num">{TRUMP_SYMBOLS[row.trump]}</span>
                  </td>
                  {SEATS.map((seat) => {
                    const delta = row.deltas[seat];
                    const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
                    return (
                      <td key={seat}>
                        <div className={delta >= 0 ? 'delta-pos' : 'delta-neg'}>
                          <span className="ltr-num mono-num">{deltaStr}</span>
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          <span className="ltr-num">
                            ({row.tricksWon[seat]}/{row.bids[seat]})
                          </span>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
          <tfoot>
            <tr style={{ fontWeight: 900, background: 'rgba(245, 184, 46, 0.14)' }}>
              <td colSpan={2}>סה״כ</td>
              {SEATS.map((seat) => (
                <td key={seat}>
                  <span className="ltr-num mono-num">{view.scores[seat]}</span>
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
