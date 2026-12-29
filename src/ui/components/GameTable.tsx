import { useEffect, useState } from 'react';
import type { BidAction, Card, CompletedTrick, GameAction, PlayerView, Seat } from '../../engine';
import type { TurnTimerState } from '../../multiplayer';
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
import { getSeatAtVisualSlot, SEAT_NAMES } from '../state/constants';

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
  seatNames?: Record<Seat, string>;
  seatBadges?: Partial<Record<Seat, 'host' | 'bot' | 'disconnected'>>;
  onReplaceWithBot?: (seat: Seat) => void;
  roomBadge?: { roomCode: string; isHost: boolean; onCopyInvite: () => void };
  turnTimer?: TurnTimerState | null;
  roundReadyState?: { readyCount: number; totalHumans: number; isReady: boolean };
  isMultiplayerGuest?: boolean;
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
  seatNames = SEAT_NAMES,
  seatBadges,
  onReplaceWithBot,
  roomBadge,
  turnTimer,
  roundReadyState,
  isMultiplayerGuest = false,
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
    if (view.phase !== 'frisch_passing' || view.hasCommittedFrisch[view.mySeat]) {
      setFrischSelectedIds([]);
    }
  }, [view.phase, view.frischCount, view.hasCommittedFrisch, view.mySeat]);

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
      seat: view.mySeat,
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
      seat: view.mySeat,
      card,
    });
  };

  const isHumanBidding =
    (view.phase === 'bidding_opening' || view.phase === 'bidding_contract') &&
    view.currentTurn === view.mySeat;

  const isHumanFrisch =
    view.phase === 'frisch_passing' && !view.hasCommittedFrisch[view.mySeat];

  const isWaitingAi =
    !isHumanBidding &&
    !isHumanFrisch &&
    (view.phase === 'bidding_opening' ||
      view.phase === 'bidding_contract' ||
      view.phase === 'frisch_passing');

  const pendingTrickWinner = resolvingTrick ? resolvingTrick.winner : null;
  const topSeat = getSeatAtVisualSlot(2, view.mySeat);
  const leftSeat = getSeatAtVisualSlot(1, view.mySeat);
  const rightSeat = getSeatAtVisualSlot(3, view.mySeat);
  const bottomSeat = view.mySeat;
  const isMultiplayer = roomBadge !== undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, height: '100%', minHeight: 0, overflow: 'hidden' }}>
      <TopHudBar
        view={view}
        fourColorDeck={fourColorDeck}
        roomBadge={roomBadge}
        turnTimer={turnTimer}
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
            <PlayerSeat
              view={view}
              seat={topSeat}
              pendingTrickWinner={pendingTrickWinner}
              seatNames={seatNames}
              statusBadge={seatBadges?.[topSeat]}
              onReplaceWithBot={
                onReplaceWithBot && seatBadges?.[topSeat] === 'disconnected'
                  ? () => onReplaceWithBot(topSeat)
                  : undefined
              }
            />
          </div>

          <div className="seat-pos-1">
            <PlayerSeat
              view={view}
              seat={leftSeat}
              pendingTrickWinner={pendingTrickWinner}
              seatNames={seatNames}
              statusBadge={seatBadges?.[leftSeat]}
              onReplaceWithBot={
                onReplaceWithBot && seatBadges?.[leftSeat] === 'disconnected'
                  ? () => onReplaceWithBot(leftSeat)
                  : undefined
              }
            />
          </div>

          <div className="table-center">
            <TrickArea
              view={view}
              resolvingTrick={resolvingTrick}
              trickResolutionPhase={trickResolutionPhase}
              fourColorDeck={fourColorDeck}
              isBackdrop={isHumanBidding || isHumanFrisch || isWaitingAi}
              seatNames={seatNames}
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
                seatNames={isMultiplayer ? seatNames : undefined}
                onConfirm={handleConfirmFrisch}
                onClear={() => setFrischSelectedIds([])}
              />
            )}

            {isWaitingAi && (
              <div className="balatro-chip balatro-chip--gold" role="status" style={{ position: 'relative', zIndex: 2 }}>
                {view.phase === 'frisch_passing'
                  ? isMultiplayer
                    ? 'ממתין לשחקנים אחרים לפריש...'
                    : 'שחקני המחשב בוחרים 3 קלפים לפריש...'
                  : `ממתין להכרזה של ${seatNames[view.currentTurn]}...`}
              </div>
            )}
          </div>

          <div className="seat-pos-3">
            <PlayerSeat
              view={view}
              seat={rightSeat}
              pendingTrickWinner={pendingTrickWinner}
              seatNames={seatNames}
              statusBadge={seatBadges?.[rightSeat]}
              onReplaceWithBot={
                onReplaceWithBot && seatBadges?.[rightSeat] === 'disconnected'
                  ? () => onReplaceWithBot(rightSeat)
                  : undefined
              }
            />
          </div>

          <div className="seat-pos-0">
            <PlayerSeat
              view={view}
              seat={bottomSeat}
              pendingTrickWinner={pendingTrickWinner}
              seatNames={seatNames}
              statusBadge={seatBadges?.[bottomSeat]}
            />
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
          mySeat={view.mySeat}
          seatNames={seatNames}
          readyState={roundReadyState}
          onNextRound={onAdvanceRound}
        />
      )}

      {view.phase === 'game_over' && resolvingTrick === null && (
        <GameOverModal
          view={view}
          seatNames={seatNames}
          isMultiplayerGuest={isMultiplayerGuest}
          onPlayAgain={onPlayAgain}
          onBackToMenu={onNewGame}
          onOpenScoreboard={() => setShowScoreboard(true)}
        />
      )}

      {showScoreboard && (
        <ScoreboardModal
          view={view}
          seatNames={seatNames}
          onClose={() => setShowScoreboard(false)}
        />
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
