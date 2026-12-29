import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import type { RoundScoreBreakdown, Seat } from '../../engine';
import { getTrumpColor, SEAT_NAMES, TRUMP_NAMES_HE, TRUMP_SYMBOLS } from '../state/constants';
import { SparkleField } from './SparkleField';

interface RoundReadyState {
  readyCount: number;
  totalHumans: number;
  isReady: boolean;
}

interface RoundSummaryModalProps {
  breakdown: RoundScoreBreakdown;
  fourColorDeck: boolean;
  mySeat?: Seat;
  seatNames?: Record<Seat, string>;
  readyState?: RoundReadyState;
  onNextRound: () => void;
}

const SEATS: readonly Seat[] = [0, 1, 2, 3];

export function RoundSummaryModal({
  breakdown,
  fourColorDeck,
  mySeat = 0,
  seatNames = SEAT_NAMES,
  readyState,
  onNextRound,
}: RoundSummaryModalProps) {
  const { prevOrder, newOrder, rankDiffs, hasOrderChange } = useMemo(() => {
    const prevScores: Record<Seat, number> = {
      0: breakdown.cumulativeScores[0] - breakdown.deltas[0],
      1: breakdown.cumulativeScores[1] - breakdown.deltas[1],
      2: breakdown.cumulativeScores[2] - breakdown.deltas[2],
      3: breakdown.cumulativeScores[3] - breakdown.deltas[3],
    };

    const prevSorted = [...SEATS].sort(
      (a, b) => prevScores[b] - prevScores[a] || a - b,
    );
    const newSorted = [...SEATS].sort(
      (a, b) =>
        breakdown.cumulativeScores[b] - breakdown.cumulativeScores[a] || a - b,
    );

    const diffs: Record<Seat, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    let changed = false;
    for (const seat of SEATS) {
      const prevIdx = prevSorted.indexOf(seat);
      const newIdx = newSorted.indexOf(seat);
      diffs[seat] = prevIdx - newIdx;
      if (prevIdx !== newIdx) changed = true;
    }

    return {
      prevOrder: prevSorted,
      newOrder: newSorted,
      rankDiffs: diffs,
      hasOrderChange: changed,
    };
  }, [breakdown]);

  const [showFinalOrder, setShowFinalOrder] = useState<boolean>(() => !hasOrderChange);

  useEffect(() => {
    if (!hasOrderChange) {
      setShowFinalOrder(true);
      return;
    }
    setShowFinalOrder(false);
    const timer = window.setTimeout(() => {
      setShowFinalOrder(true);
    }, 520);
    return () => window.clearTimeout(timer);
  }, [breakdown.roundNumber, hasOrderChange]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        return;
      }
      e.preventDefault();
      onNextRound();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onNextRound]);

  const displayOrder = showFinalOrder ? newOrder : prevOrder;
  const isHumanHappy =
    breakdown.deltas[mySeat] > 0 && breakdown.bids[mySeat] === breakdown.tricksWon[mySeat];
  const trumpColor = getTrumpColor(breakdown.trump, fourColorDeck);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div
        className={`balatro-panel modal-card round-summary-card ${
          isHumanHappy ? 'round-summary--happy' : ''
        }`}
        data-testid="round-summary-modal"
      >
        {isHumanHappy && <SparkleField count={10} rich />}

        <div className="modal-header round-summary-header">
          <h2 className="modal-title">
            {isHumanHappy ? '✨ ' : ''}
            סיכום סיבוב <span className="ltr-num">{breakdown.roundNumber}</span>
            {breakdown.isTiebreaker ? ' (שובר שוויון)' : ''}
          </h2>
          <div className="round-summary-badges">
            <span className="hud-box" data-testid="round-summary-trump">
              <span>שליט:</span>
              <span className="hud-trump-value" style={{ color: trumpColor }}>
                <span className="ltr-num">{TRUMP_SYMBOLS[breakdown.trump]}</span>{' '}
                <span>{TRUMP_NAMES_HE[breakdown.trump]}</span>
              </span>
            </span>
            <span
              className={`hud-box ${
                breakdown.gameMode === 'up' ? 'hud-box--crimson' : 'hud-box--blue'
              }`}
            >
              {breakdown.gameMode === 'up' ? 'למעלה (UP)' : 'למטה (DOWN)'}
            </span>
          </div>
        </div>

        <table className="score-table round-summary-table">
          <thead>
            <tr>
              <th>#</th>
              <th>שחקן</th>
              <th>חוזה</th>
              <th>לקיחות</th>
              <th>ניקוד בסיבוב</th>
              <th>סה״כ מצטבר</th>
            </tr>
          </thead>
          <tbody>
            {displayOrder.map((seat, idx) => {
              const delta = breakdown.deltas[seat];
              const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
              const hit = breakdown.bids[seat] === breakdown.tricksWon[seat];
              const rankDiff = rankDiffs[seat];
              const rowOrderIdx = prevOrder.indexOf(seat);
              return (
                <motion.tr
                  key={seat}
                  layout
                  initial={{ opacity: 0, y: 14, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{
                    opacity: { duration: 0.28, delay: rowOrderIdx * 0.08 },
                    y: { duration: 0.28, delay: rowOrderIdx * 0.08 },
                    scale: { duration: 0.28, delay: rowOrderIdx * 0.08 },
                    layout: { type: 'spring', stiffness: 300, damping: 24 },
                  }}
                  className={`round-summary-row ${
                    seat === mySeat ? 'round-summary-row--human' : ''
                  } ${
                    showFinalOrder && rankDiff > 0
                      ? 'round-summary-row--up'
                      : showFinalOrder && rankDiff < 0
                        ? 'round-summary-row--down'
                        : ''
                  }`}
                >
                  <td className="round-summary-rank">
                    <span className="ltr-num mono-num">{idx + 1}</span>
                  </td>
                  <td style={{ fontWeight: seat === mySeat ? 800 : 600 }}>
                    <span className="round-summary-player">
                      <span>
                        {seatNames[seat]}
                        {breakdown.declarer === seat ? ' 👑' : ''}
                      </span>
                      {showFinalOrder && rankDiff > 0 && (
                        <span
                          className="rank-shift rank-shift--up"
                          title={`עלה ${rankDiff} מקומות`}
                        >
                          ▲
                        </span>
                      )}
                      {showFinalOrder && rankDiff < 0 && (
                        <span
                          className="rank-shift rank-shift--down"
                          title={`ירד ${Math.abs(rankDiff)} מקומות`}
                        >
                          ▼
                        </span>
                      )}
                    </span>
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
                  <td className="round-summary-total">
                    <span className="ltr-num mono-num">
                      {breakdown.cumulativeScores[seat]}
                    </span>
                  </td>
                </motion.tr>
              );
            })}
          </tbody>
        </table>

        <button
          type="button"
          data-testid="btn-next-round"
          className="balatro-btn balatro-btn--gold balatro-btn--lg"
          disabled={readyState?.isReady}
          onClick={onNextRound}
        >
          {readyState?.isReady
            ? `ממתין לשאר השחקנים (${readyState.readyCount}/${readyState.totalHumans})...`
            : readyState && readyState.totalHumans > 1
              ? `מוכן לסיבוב הבא (${readyState.readyCount}/${readyState.totalHumans}) ◀`
              : 'המשך לסיבוב הבא ◀'}
        </button>
      </div>
    </div>
  );
}
