import type { RoundScoreBreakdown, Seat } from '../../engine';
import { SEAT_NAMES, TRUMP_NAMES_HE, TRUMP_SYMBOLS } from '../state/constants';

interface RoundSummaryModalProps {
  breakdown: RoundScoreBreakdown;
  onNextRound: () => void;
}

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export function RoundSummaryModal({ breakdown, onNextRound }: RoundSummaryModalProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="balatro-panel modal-card" data-testid="round-summary-modal">
        <div className="modal-header">
          <h2 className="modal-title">
            סיכום סיבוב <span className="ltr-num">{breakdown.roundNumber}</span>
            {breakdown.isTiebreaker ? ' (שובר שוויון)' : ''}
          </h2>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <span className="balatro-chip balatro-chip--gold">
              שליט: <span className="ltr-num">{TRUMP_SYMBOLS[breakdown.trump]}</span>{' '}
              {TRUMP_NAMES_HE[breakdown.trump]}
            </span>
            <span
              className={`balatro-chip ${
                breakdown.gameMode === 'up' ? 'balatro-chip--crimson' : 'balatro-chip--blue'
              }`}
            >
              {breakdown.gameMode === 'up' ? 'למעלה (UP)' : 'למטה (DOWN)'}
            </span>
          </div>
        </div>

        <table className="score-table">
          <thead>
            <tr>
              <th>שחקן</th>
              <th>חוזה</th>
              <th>לקיחות</th>
              <th>ניקוד בסיבוב</th>
              <th>סה״כ מצטבר</th>
            </tr>
          </thead>
          <tbody>
            {SEATS.map((seat) => {
              const delta = breakdown.deltas[seat];
              const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
              const hit = breakdown.bids[seat] === breakdown.tricksWon[seat];
              return (
                <tr key={seat}>
                  <td style={{ fontWeight: seat === 0 ? 800 : 600 }}>
                    {SEAT_NAMES[seat]}
                    {breakdown.declarer === seat ? ' 👑' : ''}
                  </td>
                  <td>
                    <span className="ltr-num mono-num">{breakdown.bids[seat]}</span>
                  </td>
                  <td>
                    <span className="ltr-num mono-num">
                      {breakdown.tricksWon[seat]} {hit ? '✓' : '✗'}
                    </span>
                  </td>
                  <td className={delta >= 0 ? 'delta-pos' : 'delta-neg'}>
                    <span className="ltr-num mono-num">{deltaStr}</span>
                  </td>
                  <td>
                    <span className="ltr-num mono-num">
                      {breakdown.cumulativeScores[seat]}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <button
          type="button"
          data-testid="btn-next-round"
          className="balatro-btn balatro-btn--gold balatro-btn--lg"
          onClick={onNextRound}
        >
          המשך לסיבוב הבא ➔
        </button>
      </div>
    </div>
  );
}
