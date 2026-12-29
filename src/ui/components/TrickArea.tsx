import { useLayoutEffect, useRef } from 'react';
import type { CompletedTrick, PlayerView, Seat, TrickPlay } from '../../engine';
import type { TrickResolutionPhase } from '../state/useGameController';
import { getVisualSlot, SEAT_NAMES } from '../state/constants';
import { PlayingCard } from './PlayingCard';

interface TrickAreaProps {
  view: PlayerView;
  resolvingTrick: CompletedTrick | null;
  trickResolutionPhase?: TrickResolutionPhase;
  fourColorDeck: boolean;
  isBackdrop?: boolean;
  seatNames?: Record<Seat, string>;
  onContinueAfterTrick?: () => void;
}

const SLOTS: readonly Seat[] = [0, 1, 2, 3];
const SWEEP_ROTS: Record<Seat, string> = {
  0: '-14deg',
  1: '-18deg',
  2: '12deg',
  3: '18deg',
};

export function TrickArea({
  view,
  resolvingTrick,
  trickResolutionPhase = 'idle',
  fourColorDeck,
  isBackdrop = false,
  seatNames = SEAT_NAMES,
  onContinueAfterTrick,
}: TrickAreaProps) {
  const wrapperRefs = useRef<Partial<Record<Seat, HTMLDivElement | null>>>({});

  const plays: readonly TrickPlay[] = resolvingTrick
    ? resolvingTrick.plays
    : view.currentTrick;

  const winnerSeat = resolvingTrick ? resolvingTrick.winner : null;
  const winnerVisualSlot =
    winnerSeat !== null ? getVisualSlot(winnerSeat, view.mySeat) : null;
  const isCollecting = resolvingTrick !== null && trickResolutionPhase === 'collecting';
  const isWaitingContinue = resolvingTrick !== null && trickResolutionPhase === 'waiting';

  useLayoutEffect(() => {
    if (!isCollecting || winnerSeat === null || winnerVisualSlot === null) return;
    const winnerEl = document.querySelector<HTMLElement>(
      `[data-testid="player-seat-${winnerSeat}"]`,
    );
    if (!winnerEl) return;
    const winnerRect = winnerEl.getBoundingClientRect();
    if (winnerRect.width === 0 && winnerRect.height === 0) return;

    const winnerCx = winnerRect.left + winnerRect.width / 2;
    const winnerCy = winnerRect.top + winnerRect.height / 2;

    for (const seat of SLOTS) {
      const wrapperEl = wrapperRefs.current[seat];
      if (!wrapperEl) continue;
      const slotEl = document.querySelector<HTMLElement>(
        `[data-testid="trick-slot-${seat}"]`,
      );
      if (!slotEl) continue;
      const slotRect = slotEl.getBoundingClientRect();
      if (slotRect.width === 0 && slotRect.height === 0) continue;

      const dx = winnerCx - (slotRect.left + slotRect.width / 2);
      const dy = winnerCy - (slotRect.top + slotRect.height / 2);
      wrapperEl.style.setProperty('--sweep-dx', `${dx.toFixed(1)}px`);
      wrapperEl.style.setProperty('--sweep-dy', `${dy.toFixed(1)}px`);
      wrapperEl.style.setProperty('--sweep-rot', SWEEP_ROTS[winnerVisualSlot]);
    }
  }, [isCollecting, winnerSeat, winnerVisualSlot]);

  const areaClassNames = [
    'trick-area',
    isBackdrop ? 'trick-area--backdrop' : '',
    resolvingTrick ? 'trick-area--resolved' : '',
    isWaitingContinue ? 'trick-area--waiting' : '',
    isCollecting && winnerVisualSlot !== null
      ? `trick-area--collecting trick-area--sweep-to-${winnerVisualSlot}`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={areaClassNames} data-testid="trick-area">
      <div className="trick-center-badge">
        {view.phase === 'trick_play' && !isWaitingContinue && (
          <span className="ltr-num mono-num">
            {Math.min(view.completedTricks.length + (resolvingTrick ? 0 : 1), 13)}/13
          </span>
        )}
      </div>

      {SLOTS.map((seat) => {
        const play = plays.find((p) => p.seat === seat);
        const isWinner = winnerSeat === seat;
        const visualSlot = getVisualSlot(seat, view.mySeat);
        return (
          <div
            key={seat}
            data-testid={`trick-slot-${seat}`}
            className={`trick-slot trick-slot-${visualSlot} ${isWinner ? 'trick-slot--winner' : ''}`}
          >
            {play && (
              <div
                key={play.card.id}
                ref={(el) => {
                  wrapperRefs.current[seat] = el;
                }}
                className={`trick-card-wrapper trick-card-enter-${visualSlot}`}
              >
                <PlayingCard
                  card={play.card}
                  fourColorDeck={fourColorDeck}
                  isTrickCard
                  isPlayable={false}
                  isTrump={
                    view.currentTrump !== null &&
                    view.currentTrump !== 'NT' &&
                    play.card.suit === view.currentTrump
                  }
                />
                {isWinner && !isCollecting && (
                  <span className="trick-winner-crown" aria-label="מנצח הלקיחה">
                    👑
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}

      {isWaitingContinue && winnerSeat !== null && onContinueAfterTrick && (
        <button
          type="button"
          className={`trick-continue-btn balatro-btn ${
            winnerSeat === view.mySeat ? 'balatro-btn--emerald' : 'balatro-btn--gold'
          }`}
          data-testid="trick-continue-btn"
          onClick={onContinueAfterTrick}
          autoFocus
        >
          <span>
            {winnerSeat === view.mySeat
              ? 'אתה לקחת! • המשך ◀'
              : `${seatNames[winnerSeat]} לקח! • המשך ◀`}
          </span>
        </button>
      )}
    </div>
  );
}
