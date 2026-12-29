import type { Card, PlayerView, Seat } from '../../engine';
import { formatRank, SUIT_SYMBOLS } from '../state/constants';

interface FrischOverlayProps {
  view: PlayerView;
  selectedCards: readonly Card[];
  seatNames?: Record<Seat, string>;
  onConfirm: () => void;
  onClear: () => void;
}

export function FrischOverlay({
  view,
  selectedCards,
  seatNames,
  onConfirm,
  onClear,
}: FrischOverlayProps) {
  const ready = selectedCards.length === 3;
  const leftSeat = ((view.mySeat + 1) % 4) as Seat;
  const rightSeat = ((view.mySeat + 3) % 4) as Seat;
  const leftLabel = seatNames ? seatNames[leftSeat] : 'מערב';
  const rightLabel = seatNames ? seatNames[rightSeat] : 'מזרח';

  return (
    <section className="balatro-panel frisch-overlay" data-testid="frisch-overlay">
      <div className="bidding-header">
        <h2 className="bidding-title" style={{ color: '#e0c2ff' }}>
          פריש (<span className="ltr-num">{view.frischCount}/3</span>) — העברת 3 קלפים שמאלה
        </h2>
        <span className="balatro-chip balatro-chip--purple">
          נבחרו: <span className="ltr-num mono-num">{selectedCards.length}/3</span>
        </span>
      </div>

      <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
        בחר בדיוק 3 קלפים מהיד שלך כדי להעביר ל-{leftLabel}. הקלפים שתקבל מ-{rightLabel} ייחשפו רק לאחר האישור.
      </p>

      <div className="frisch-actions">
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {selectedCards.length === 0 ? (
            <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              לחץ על 3 קלפים ביד שלך...
            </span>
          ) : (
            selectedCards.map((c) => (
              <span key={c.id} className="balatro-chip balatro-chip--purple">
                <span className="ltr-num">
                  {formatRank(c.rank)}
                  {SUIT_SYMBOLS[c.suit]}
                </span>
              </span>
            ))
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          {selectedCards.length > 0 && (
            <button
              type="button"
              className="balatro-btn balatro-btn--sm"
              onClick={onClear}
            >
              נקה בחירה
            </button>
          )}
          <button
            type="button"
            data-testid="btn-confirm-frisch"
            className="balatro-btn balatro-btn--purple"
            disabled={!ready}
            aria-disabled={!ready}
            onClick={onConfirm}
          >
            אשר העברת 3 קלפים
          </button>
        </div>
      </div>
    </section>
  );
}
