import { useEffect, useState } from 'react';
import type { BidAction, Card, CompletedTrick, GameAction, PlayerView } from '../../engine';
import type { TrickResolutionPhase } from '../state/useGameController';
import type { AiDifficultySelection } from '../../ai';
import { TopHudBar } from './TopHudBar';
import { PlayerSeat } from './PlayerSeat';
import { TrickArea } from './TrickArea';
import { BiddingPanel } from './BiddingPanel';
import { FrischOverlay } from './FrischOverlay';
import { PlayerHand } from './PlayerHand';
import { RoundSummaryModal } from './RoundSummaryModal';
import { ScoreboardModal } from './ScoreboardModal';
import { RulesQuickModal } from './RulesQuickModal';
import { SettingsModal } from './SettingsModal';
import { GameOverModal } from './GameOverModal';
import { SEAT_NAMES } from '../state/constants';

interface GameTableProps {
  view: PlayerView;
  resolvingTrick: CompletedTrick | null;
  trickResolutionPhase?: TrickResolutionPhase;
  dealSeq?: number;
  aiDifficulty?: AiDifficultySelection;
  fourColorDeck: boolean;
  crtEnabled: boolean;
  soundEnabled: boolean;
  isFastMode: boolean;
  bannerText: string | null;
  onDispatchAction: (action: GameAction) => void;
  onContinueAfterTrick?: () => void;
  onAdvanceRound: () => void;
  onNewGame: () => void;
  onPlayAgain: () => void;
  onToggleFourColor: () => void;
  onToggleCrt: () => void;
  onToggleSound: () => void;
  onToggleSpeed: () => void;
}

export function GameTable({
  view,
  resolvingTrick,
  trickResolutionPhase = 'idle',
  dealSeq = 0,
  fourColorDeck,
  crtEnabled,
  soundEnabled,
  isFastMode,
  bannerText,
  onDispatchAction,
  onContinueAfterTrick,
  onAdvanceRound,
  onNewGame,
  onPlayAgain,
  onToggleFourColor,
  onToggleCrt,
  onToggleSound,
}: GameTableProps) {
  const [showScoreboard, setShowScoreboard] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [frischSelectedIds, setFrischSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (view.phase !== 'frisch_passing' || view.hasCommittedFrisch[0]) {
      setFrischSelectedIds([]);
    }
  }, [view.phase, view.frischCount, view.hasCommittedFrisch]);

  // Keyboard shortcut: Space / Enter to continue after trick win
  useEffect(() => {
    if (trickResolutionPhase !== 'waiting' || !onContinueAfterTrick) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
          return;
        }
        e.preventDefault();
        onContinueAfterTrick();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [trickResolutionPhase, onContinueAfterTrick]);

  const handleToggleFrischCard = (card: Card) => {
    setFrischSelectedIds((prev) => {
      if (prev.includes(card.id)) {
        return prev.filter((id) => id !== card.id);
      }
      if (prev.length >= 3) {
        return prev;
      }
      return [...prev, card.id];
    });
  };

  const selectedFrischCards = frischSelectedIds
    .map((id) => view.myHand.find((c) => c.id === id))
    .filter((c): c is Card => c !== undefined);

  const handleConfirmFrisch = () => {
    if (selectedFrischCards.length !== 3) return;
    onDispatchAction({
      type: 'commitFrischPass',
      seat: 0,
      cards: [
        selectedFrischCards[0],
        selectedFrischCards[1],
        selectedFrischCards[2],
      ],
    });
    setFrischSelectedIds([]);
  };

  const handleBid = (action: BidAction) => {
    onDispatchAction(action);
  };

  const handlePlayCard = (card: Card) => {
    onDispatchAction({
      type: 'playCard',
      seat: 0,
      card,
    });
  };

  const isHumanBidding =
    (view.phase === 'bidding_opening' || view.phase === 'bidding_contract') &&
    view.currentTurn === 0;

  const isHumanFrisch =
    view.phase === 'frisch_passing' && !view.hasCommittedFrisch[0];

  const isWaitingAi =
    !isHumanBidding &&
    !isHumanFrisch &&
    (view.phase === 'bidding_opening' ||
      view.phase === 'bidding_contract' ||
      view.phase === 'frisch_passing');

  const pendingTrickWinner = resolvingTrick ? resolvingTrick.winner : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, height: '100%', minHeight: 0, overflow: 'hidden' }}>
      <TopHudBar
        view={view}
        fourColorDeck={fourColorDeck}
        onOpenScoreboard={() => setShowScoreboard(true)}
        onOpenSettings={() => setShowSettings(true)}
      />

      {bannerText && (
        <div className="juice-banner" role="status" aria-live="polite">
          {bannerText}
        </div>
      )}

      <main className="game-table">
        <div
          className={`table-arena ${isFastMode ? 'table-arena--static' : ''}`}
        >
          <div className="seat-pos-2">
            <PlayerSeat view={view} seat={2} pendingTrickWinner={pendingTrickWinner} />
          </div>

          <div className="seat-pos-1">
            <PlayerSeat view={view} seat={1} pendingTrickWinner={pendingTrickWinner} />
          </div>

          <div className="table-center">
            <TrickArea
              view={view}
              resolvingTrick={resolvingTrick}
              trickResolutionPhase={trickResolutionPhase}
              fourColorDeck={fourColorDeck}
              isBackdrop={isHumanBidding || isHumanFrisch || isWaitingAi}
              onContinueAfterTrick={onContinueAfterTrick}
            />

            {isHumanBidding && (
              <BiddingPanel
                view={view}
                fourColorDeck={fourColorDeck}
                onBid={handleBid}
              />
            )}

            {isHumanFrisch && (
              <FrischOverlay
                view={view}
                selectedCards={selectedFrischCards}
                onConfirm={handleConfirmFrisch}
                onClear={() => setFrischSelectedIds([])}
              />
            )}

            {isWaitingAi && (
              <div className="balatro-chip balatro-chip--gold" role="status" style={{ position: 'relative', zIndex: 2 }}>
                {view.phase === 'frisch_passing'
                  ? 'שחקני המחשב בוחרים 3 קלפים לפריש...'
                  : `ממתין להכרזה של ${SEAT_NAMES[view.currentTurn]}...`}
              </div>
            )}
          </div>

          <div className="seat-pos-3">
            <PlayerSeat view={view} seat={3} pendingTrickWinner={pendingTrickWinner} />
          </div>

          <div className="seat-pos-0">
            <PlayerSeat view={view} seat={0} pendingTrickWinner={pendingTrickWinner} />
            <PlayerHand
              view={view}
              fourColorDeck={fourColorDeck}
              isResolvingTrick={resolvingTrick !== null}
              dealSeq={dealSeq}
              isFastMode={isFastMode}
              frischSelectedIds={frischSelectedIds}
              onPlayCard={handlePlayCard}
              onToggleFrischCard={handleToggleFrischCard}
            />
          </div>
        </div>
      </main>

      {view.phase === 'round_scoring' && view.lastRoundBreakdown && resolvingTrick === null && (
        <RoundSummaryModal
          breakdown={view.lastRoundBreakdown}
          fourColorDeck={fourColorDeck}
          onNextRound={onAdvanceRound}
        />
      )}

      {view.phase === 'game_over' && resolvingTrick === null && (
        <GameOverModal
          view={view}
          onPlayAgain={onPlayAgain}
          onBackToMenu={onNewGame}
          onOpenScoreboard={() => setShowScoreboard(true)}
        />
      )}

      {showScoreboard && (
        <ScoreboardModal view={view} onClose={() => setShowScoreboard(false)} />
      )}

      {showSettings && (
        <SettingsModal
          fourColorDeck={fourColorDeck}
          crtEnabled={crtEnabled}
          soundEnabled={soundEnabled}
          onToggleFourColor={onToggleFourColor}
          onToggleCrt={onToggleCrt}
          onToggleSound={onToggleSound}
          onOpenRules={() => {
            setShowSettings(false);
            setShowRules(true);
          }}
          onNewGame={() => {
            setShowSettings(false);
            onNewGame();
          }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showRules && <RulesQuickModal onClose={() => setShowRules(false)} />}
    </div>
  );
}
