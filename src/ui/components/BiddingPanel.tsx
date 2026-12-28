import { useEffect, useMemo, useState } from 'react';
import {
  getForbiddenKeepBid,
  getLegalBidActions,
  type BidAction,
  type PlayerView,
  type Trump,
} from '../../engine';
import {
  getTrumpColor,
  TRUMP_NAMES_HE,
  TRUMP_ORDER,
  TRUMP_SYMBOLS,
} from '../state/constants';

interface BiddingPanelProps {
  view: PlayerView;
  fourColorDeck: boolean;
  onBid: (action: BidAction) => void;
}

export function BiddingPanel({ view, fourColorDeck, onBid }: BiddingPanelProps) {
  const isContractPhase = view.phase === 'bidding_contract';
  const currentTrump = isContractPhase ? view.currentTrump : null;

  const [selectedTrump, setSelectedTrump] = useState<Trump | null>(currentTrump);
  const [selectedTricks, setSelectedTricks] = useState<number | null>(null);

  useEffect(() => {
    setSelectedTrump(view.phase === 'bidding_contract' ? view.currentTrump : null);
    setSelectedTricks(null);
  }, [
    view.phase,
    view.currentTrump,
    view.currentHighBid,
    view.roundNumber,
    view.frischCount,
  ]);

  const legalActions = useMemo(() => getLegalBidActions(view, 0), [view]);
  const forbiddenKeepBid = useMemo(() => getForbiddenKeepBid(view, 0), [view]);

  const legalOpenMap = useMemo(() => {
    const map = new Map<string, Extract<BidAction, { type: 'openBid' }>>();
    for (const act of legalActions) {
      if (act.type === 'openBid') {
        map.set(`${act.tricks}-${act.trump}`, act);
      }
    }
    return map;
  }, [legalActions]);

  const legalKeepSet = useMemo(() => {
    const set = new Set<number>();
    for (const act of legalActions) {
      if (act.type === 'keepTrump') {
        set.add(act.tricks);
      }
    }
    return set;
  }, [legalActions]);

  const legalChangeMap = useMemo(() => {
    const map = new Map<string, Extract<BidAction, { type: 'changeTrump' }>>();
    for (const act of legalActions) {
      if (act.type === 'changeTrump') {
        map.set(`${act.tricks}-${act.trump}`, act);
      }
    }
    return map;
  }, [legalActions]);

  const canPass = legalActions.some((a) => a.type === 'pass');

  const getLegalActionFor = (
    trump: Trump | null,
    tricks: number | null,
  ): BidAction | null => {
    if (trump === null || tricks === null) return null;
    if (view.phase === 'bidding_opening') {
      return legalOpenMap.get(`${tricks}-${trump}`) ?? null;
    }
    if (view.phase === 'bidding_contract') {
      if (trump === view.currentTrump) {
        return legalKeepSet.has(tricks)
          ? { type: 'keepTrump', seat: 0, tricks }
          : null;
      }
      return legalChangeMap.get(`${tricks}-${trump}`) ?? null;
    }
    return null;
  };

  const isTrumpAvailable = (trump: Trump): boolean => {
    if (view.phase === 'bidding_opening') {
      for (let n = view.minBid; n <= 13; n++) {
        if (legalOpenMap.has(`${n}-${trump}`)) return true;
      }
      return false;
    }
    if (view.phase === 'bidding_contract') {
      if (trump === view.currentTrump) {
        return legalKeepSet.size > 0;
      }
      for (let n = 0; n <= 13; n++) {
        if (legalChangeMap.has(`${n}-${trump}`)) return true;
      }
      return false;
    }
    return false;
  };

  const isNumberAvailable = (n: number): boolean => {
    if (selectedTrump !== null) {
      return getLegalActionFor(selectedTrump, n) !== null;
    }
    return TRUMP_ORDER.some((t) => getLegalActionFor(t, n) !== null);
  };

  const handleToggleTrump = (trump: Trump) => {
    if (selectedTrump === trump) {
      setSelectedTrump(null);
      return;
    }
    setSelectedTrump(trump);
    if (selectedTricks !== null && getLegalActionFor(trump, selectedTricks) === null) {
      setSelectedTricks(null);
    }
  };

  const handleToggleNumber = (n: number) => {
    if (selectedTricks === n) {
      setSelectedTricks(null);
      return;
    }
    setSelectedTricks(n);
  };

  const selectedAction = getLegalActionFor(selectedTrump, selectedTricks);

  const handleConfirm = () => {
    if (selectedAction !== null) {
      onBid(selectedAction);
    }
  };

  const numberOptions: number[] = [];
  for (let n = 0; n <= 13; n++) numberOptions.push(n);

  const currentTrumpColor = currentTrump
    ? currentTrump === 'NT'
      ? '#009dff'
      : getTrumpColor(currentTrump, fourColorDeck)
    : undefined;

  let confirmLabel = 'בחר שליט ומספר';
  let confirmVariant = '';
  if (selectedAction !== null) {
    if (selectedAction.type === 'openBid') {
      confirmLabel = `הכרז ${selectedAction.tricks}${TRUMP_SYMBOLS[selectedAction.trump]}`;
      confirmVariant = 'balatro-btn--gold';
    } else if (selectedAction.type === 'keepTrump') {
      const sym = view.currentTrump ? TRUMP_SYMBOLS[view.currentTrump] : '';
      confirmLabel = `הכרז ${selectedAction.tricks} (שליט ${sym})`;
      confirmVariant = 'balatro-btn--emerald';
    } else if (selectedAction.type === 'changeTrump') {
      confirmLabel = `שנה שליט ל-${selectedAction.tricks}${TRUMP_SYMBOLS[selectedAction.trump]} (איפוס חוזים)`;
      confirmVariant = 'balatro-btn--blue';
    }
  }

  const showRule13 =
    isContractPhase &&
    forbiddenKeepBid !== null &&
    selectedTrump === view.currentTrump;

  return (
    <section className="balatro-panel bidding-panel" data-testid="bidding-panel">
      <div className="bidding-header">
        <h2 className="bidding-title">
          {isContractPhase ? (
            <>
              תורך להכריז — שליט נוכחי:{' '}
              {currentTrump && (
                <span
                  className="bidding-current-trump"
                  data-testid="bidding-current-trump"
                  style={{ color: currentTrumpColor }}
                >
                  <span className="ltr-num">{TRUMP_SYMBOLS[currentTrump]}</span>{' '}
                  {TRUMP_NAMES_HE[currentTrump]}
                </span>
              )}{' '}
              (מוביל: <span className="ltr-num">{view.currentHighBid}</span>)
            </>
          ) : (
            <>
              תורך להכריז — פתיחת מכרז (מינימום{' '}
              <span className="ltr-num">{view.minBid}</span>)
            </>
          )}
        </h2>

        {canPass && (
          <button
            type="button"
            data-testid="btn-pass"
            className="balatro-btn balatro-btn--crimson"
            onClick={() => onBid({ type: 'pass', seat: 0 })}
          >
            עבור (Pass)
          </button>
        )}
      </div>

      <div
        className="bidding-trump-row"
        role="group"
        aria-label="בחירת שליט"
      >
        {TRUMP_ORDER.map((trump: Trump) => {
          const available = isTrumpAvailable(trump);
          const isPressed = selectedTrump === trump;
          const isCurrent = isContractPhase && trump === currentTrump;
          const tint =
            trump === 'NT' ? '#009dff' : getTrumpColor(trump, fourColorDeck);

          return (
            <button
              key={trump}
              type="button"
              data-testid={`bid-trump-${trump}`}
              aria-pressed={isPressed}
              disabled={!available}
              aria-disabled={!available}
              className={`balatro-btn bid-toggle-btn bidding-trump-btn ${
                isPressed ? 'bid-toggle-btn--pressed' : ''
              } ${!available ? 'bid-toggle-btn--blocked' : ''}`}
              style={
                available
                  ? {
                      background: isPressed ? '#fff7dc' : '#fdfbf7',
                      color: tint,
                    }
                  : undefined
              }
              title={
                !available
                  ? 'אין אפשרות חוקית עם שליט זה'
                  : isCurrent
                    ? `${TRUMP_NAMES_HE[trump]} (שליט נוכחי)`
                    : TRUMP_NAMES_HE[trump]
              }
              onClick={() => {
                if (available) handleToggleTrump(trump);
              }}
            >
              <span className="bidding-trump-symbol ltr-num">
                {TRUMP_SYMBOLS[trump]}
              </span>
              <span className="bidding-trump-name">{TRUMP_NAMES_HE[trump]}</span>
              {isCurrent && (
                <span className="bidding-trump-tag" aria-hidden="true">
                  נוכחי
                </span>
              )}
            </button>
          );
        })}
      </div>

      {showRule13 && (
        <div
          className="rule-13-notice"
          data-testid="rule-of-13-notice"
          role="status"
        >
          חוק ה-13: אסור להכריז{' '}
          <span className="ltr-num mono-num">{forbiddenKeepBid}</span> (ישלים את
          סכום החוזים ל-13 בדיוק). ניתן להכריז כל מספר אחר או לשנות שליט.
        </div>
      )}

      <div
        className="bidding-grid-keep"
        role="group"
        aria-label="בחירת מספר לקיחות"
      >
        {numberOptions.map((n) => {
          const available = isNumberAvailable(n);
          const isPressed = selectedTricks === n;
          const isForbiddenKeep =
            isContractPhase &&
            selectedTrump === view.currentTrump &&
            forbiddenKeepBid === n;

          const colorClass = !available
            ? 'bid-toggle-btn--blocked'
            : n === 0 && isContractPhase && selectedTrump === view.currentTrump
              ? 'balatro-btn--purple'
              : isContractPhase && selectedTrump === view.currentTrump
                ? 'balatro-btn--emerald'
                : 'balatro-btn--blue';

          return (
            <button
              key={n}
              type="button"
              data-testid={`bid-num-${n}`}
              aria-pressed={isPressed}
              disabled={!available}
              aria-disabled={!available}
              className={`balatro-btn balatro-btn--sm bid-toggle-btn ${colorClass} ${
                isPressed ? 'bid-toggle-btn--pressed' : ''
              }`}
              title={
                isForbiddenKeep
                  ? 'אסור לפי חוק ה-13'
                  : !available
                    ? 'לא חוקי לשליט שנבחר'
                    : `בחר ${n} לקיחות`
              }
              onClick={() => {
                if (available) handleToggleNumber(n);
              }}
            >
              <span className="ltr-num mono-num">{n}</span>
            </button>
          );
        })}
      </div>

      <div className="bidding-footer">
        <button
          type="button"
          data-testid="btn-confirm-bid"
          className={`balatro-btn balatro-btn--lg bidding-confirm-btn ${confirmVariant}`}
          disabled={selectedAction === null}
          onClick={handleConfirm}
        >
          <span className={selectedAction ? 'bidding-confirm-text' : ''}>
            {confirmLabel}
          </span>
        </button>
      </div>
    </section>
  );
}
