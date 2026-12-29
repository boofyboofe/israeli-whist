import type { CSSProperties } from 'react';
import { motion } from 'motion/react';
import type { PlayerView, Seat } from '../../engine';
import { SEAT_NAMES } from '../state/constants';
import { SparkleField } from './SparkleField';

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

interface GameOverModalProps {
  view: PlayerView;
  seatNames?: Record<Seat, string>;
  isMultiplayerGuest?: boolean;
  onPlayAgain: () => void;
  onBackToMenu: () => void;
  onOpenScoreboard: () => void;
}

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export function GameOverModal({
  view,
  seatNames = SEAT_NAMES,
  isMultiplayerGuest = false,
  onPlayAgain,
  onBackToMenu,
  onOpenScoreboard,
}: GameOverModalProps) {
  const standings = [...SEATS].sort((a, b) => view.scores[b] - view.scores[a] || a - b);
  const winnerSeat = view.winnerSeat ?? standings[0];
  const isHumanWin = winnerSeat === view.mySeat;
  const titleText = `${seatNames[winnerSeat]} ניצח במשחק!`;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div
        className={`balatro-panel modal-card gameover-modal ${
          isHumanWin ? 'gameover-modal--human-win' : ''
        }`}
        data-testid="game-over-modal"
      >
        <SparkleField count={isHumanWin ? 16 : 7} rich={isHumanWin} />

        <div className="modal-header gameover-header">
          <h2 className="modal-title gameover-title">
            <span className="gameover-trophy" aria-hidden="true">
              🏆
            </span>{' '}
            <span className="gameover-title-wave">
              {Array.from(titleText).map((ch, idx) => (
                <span
                  key={idx}
                  className="gameover-title-char"
                  style={{ '--char-idx': idx } as CSSProperties}
                >
                  {ch === ' ' ? '\u00A0' : ch}
                </span>
              ))}
            </span>
          </h2>
        </div>

        <div className="podium-list">
          {standings.map((seat, idx) => {
            const rankClass = `podium-row--rank-${idx + 1}`;
            return (
              <motion.div
                key={seat}
                initial={{ opacity: 0, x: idx % 2 === 0 ? 34 : -34, scale: 0.88 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                transition={{
                  type: 'spring',
                  stiffness: 460,
                  damping: 22,
                  delay: 0.18 + idx * 0.12,
                }}
                className={`podium-row ${rankClass} ${
                  seat === winnerSeat ? 'podium-row--winner' : ''
                }`}
              >
                <span className="podium-player">
                  <span className="podium-rank ltr-num">#{idx + 1}</span>
                  <span>
                    {seatNames[seat]}
                    {seat === winnerSeat ? ' 👑' : ''}
                  </span>
                </span>
                <span className="podium-score ltr-num mono-num">
                  {view.scores[seat]} נק׳
                </span>
              </motion.div>
            );
          })}
        </div>

        <motion.div
          className="gameover-actions"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.68 }}
        >
          {isMultiplayerGuest ? (
            <button
              type="button"
              data-testid="btn-play-again"
              className="balatro-btn balatro-btn--purple balatro-btn--lg gameover-play-again-btn"
              disabled
            >
              ממתין למארח למשחק חדש...
            </button>
          ) : (
            <button
              type="button"
              data-testid="btn-play-again"
              className="balatro-btn balatro-btn--purple balatro-btn--lg gameover-play-again-btn"
              onClick={onPlayAgain}
            >
              שחק שוב
            </button>
          )}
          <button
            type="button"
            data-testid="btn-gameover-scoreboard"
            className="balatro-btn hud-scoreboard-btn gameover-scoreboard-btn"
            onClick={onOpenScoreboard}
          >
            <GoldChipIcon />
            <span>לוח ניקוד</span>
          </button>
          <button
            type="button"
            className="balatro-btn"
            onClick={onBackToMenu}
          >
            מסך הגדרות
          </button>
        </motion.div>
      </div>
    </div>
  );
}
