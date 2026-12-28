import type { PlayerView, Seat } from '../../engine';
import { SEAT_NAMES } from '../state/constants';

interface GameOverModalProps {
  view: PlayerView;
  onPlayAgain: () => void;
  onBackToMenu: () => void;
}

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export function GameOverModal({
  view,
  onPlayAgain,
  onBackToMenu,
}: GameOverModalProps) {
  const standings = [...SEATS].sort((a, b) => view.scores[b] - view.scores[a]);
  const winnerSeat = view.winnerSeat ?? standings[0];

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="balatro-panel modal-card" data-testid="game-over-modal">
        <div className="modal-header" style={{ justifyContent: 'center' }}>
          <h2 className="modal-title" style={{ textAlign: 'center' }}>
            🏆 סיום המשחק!
          </h2>
        </div>

        <p style={{ margin: 0, textAlign: 'center', fontSize: '1.1rem', fontWeight: 800 }}>
          המנצח:{' '}
          <span style={{ color: 'var(--chip-gold)' }}>{SEAT_NAMES[winnerSeat]}</span> עם{' '}
          <span className="ltr-num mono-num">{view.scores[winnerSeat]}</span> נקודות!
        </p>

        <div className="podium-list">
          {standings.map((seat, idx) => (
            <div
              key={seat}
              className={`podium-row ${seat === winnerSeat ? 'podium-row--winner' : ''}`}
            >
              <span>
                <span className="ltr-num">#{idx + 1}</span> · {SEAT_NAMES[seat]}
                {seat === winnerSeat ? ' 👑' : ''}
              </span>
              <span className="ltr-num mono-num">{view.scores[seat]} נק׳</span>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="btn-play-again"
            className="balatro-btn balatro-btn--gold balatro-btn--lg"
            onClick={onPlayAgain}
          >
            שחק שוב 🃏
          </button>
          <button
            type="button"
            className="balatro-btn"
            onClick={onBackToMenu}
          >
            מסך הגדרות
          </button>
        </div>
      </div>
    </div>
  );
}
