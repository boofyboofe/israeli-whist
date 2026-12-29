import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { getLegalCards, type Card, type PlayerView } from '../../engine';
import { PlayingCard } from './PlayingCard';

interface PlayerHandProps {
  view: PlayerView;
  fourColorDeck: boolean;
  isResolvingTrick: boolean;
  dealSeq?: number;
  isFastMode?: boolean;
  frischSelectedIds: readonly string[];
  onPlayCard: (card: Card) => void;
  onToggleFrischCard: (card: Card) => void;
}

export function PlayerHand({
  view,
  fourColorDeck,
  isResolvingTrick,
  dealSeq = 0,
  isFastMode = false,
  frischSelectedIds,
  onPlayCard,
  onToggleFrischCard,
}: PlayerHandProps) {
  const [isNarrow, setIsNarrow] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  const [isDealing, setIsDealing] = useState<boolean>(false);
  const [sortMode, setSortMode] = useState<'rank' | 'suit'>('rank');

  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (document.querySelector('.modal-backdrop')) return;
      e.preventDefault();
      setSortMode((prev) => (prev === 'rank' ? 'suit' : 'rank'));
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (isFastMode || dealSeq === 0) {
      setIsDealing(false);
      return;
    }
    setIsDealing(true);
    const timer = window.setTimeout(() => {
      setIsDealing(false);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dealSeq, isFastMode]);

  const canPlayTrick =
    view.phase === 'trick_play' && view.currentTurn === view.mySeat && !isResolvingTrick;

  const canSelectFrisch =
    view.phase === 'frisch_passing' && !view.hasCommittedFrisch[view.mySeat];

  const legalCardIds = useMemo(() => {
    if (!canPlayTrick) return new Set<string>();
    const leadSuit =
      view.currentTrick.length > 0 ? view.currentTrick[0].card.suit : null;
    const legal = getLegalCards(view.myHand, leadSuit);
    return new Set(legal.map((c) => c.id));
  }, [canPlayTrick, view.currentTrick, view.myHand]);

  const handleCardClick = (card: Card) => {
    if (canSelectFrisch) {
      onToggleFrischCard(card);
    } else if (canPlayTrick && legalCardIds.has(card.id)) {
      onPlayCard(card);
    }
  };

  const hand = useMemo(() => {
    if (sortMode === 'suit') {
      return view.myHand;
    }
    return [...view.myHand].sort(
      (a, b) => b.rank - a.rank || b.numericId - a.numericId,
    );
  }, [view.myHand, sortMode]);

  const rows: readonly (readonly Card[])[] =
    isNarrow && hand.length > 7
      ? [hand.slice(0, Math.ceil(hand.length / 2)), hand.slice(Math.ceil(hand.length / 2))]
      : [hand];

  return (
    <div className="player-hand-wrapper">
      <div className="player-hand" data-testid="player-hand">
        {rows.map((row, rowIdx) => (
          <div key={rowIdx} className="player-hand-row">
            {row.map((card, idx) => {
              const isSelected = canSelectFrisch && frischSelectedIds.includes(card.id);
              const isPlayable = canSelectFrisch
                ? true
                : canPlayTrick && legalCardIds.has(card.id);
              const isDimmed = canPlayTrick && !legalCardIds.has(card.id);

              const isTrump =
                view.currentTrump !== null &&
                view.currentTrump !== 'NT' &&
                card.suit === view.currentTrump;

              const globalIdx = rowIdx === 0 ? idx : Math.ceil(hand.length / 2) + idx;
              const slotStyle = isDealing
                ? ({ '--deal-delay': `${globalIdx * 35}ms` } as CSSProperties)
                : undefined;

              return (
                <div
                  key={`${dealSeq}-${card.id}`}
                  className={`hand-card-slot ${isDealing ? 'hand-card-slot--dealing' : ''}`}
                  style={slotStyle}
                >
                  <PlayingCard
                    card={card}
                    fourColorDeck={fourColorDeck}
                    isPlayable={isPlayable}
                    isDimmed={isDimmed}
                    isSelected={isSelected}
                    isTrump={isTrump}
                    index={idx}
                    total={row.length}
                    onClick={handleCardClick}
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <button
        type="button"
        className={`hand-sort-btn balatro-btn balatro-btn--sm ${
          sortMode === 'suit' ? 'balatro-btn--blue' : 'balatro-btn--gold'
        }`}
        data-testid="btn-sort-hand"
        aria-pressed={sortMode === 'suit'}
        title="החלף מיון יד: מגדול לנמוך או לפי צבע"
        onClick={() => setSortMode((m) => (m === 'rank' ? 'suit' : 'rank'))}
      >
        {sortMode === 'rank' ? '⇅ לפי ערך' : '♠ לפי צבע'}
      </button>
    </div>
  );
}
