import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyAction,
  createGame,
  getPlayerView,
  type CompletedTrick,
  type GameAction,
  type GameSettings,
  type GameState,
  type PlayerView,
  type Seat,
} from '../../engine';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_AI_DIFFICULTY,
  computeAiAction,
  resolveAiConfig,
  type AiDifficultySelection,
} from '../../ai';
import { soundEngine } from '../audio/soundEngine';
import { juiceBus } from './juiceBus';
import { parseUrlParams, SEAT_NAMES, TRUMP_SYMBOLS } from './constants';

export type TrickResolutionPhase = 'idle' | 'waiting' | 'collecting';

const SEAT_VIEWPORT_POS: Record<Seat, { x: number; y: number }> = {
  0: { x: 0.5, y: 0.86 },
  1: { x: 0.16, y: 0.48 },
  2: { x: 0.5, y: 0.16 },
  3: { x: 0.84, y: 0.48 },
};

const TRICK_PLAY_POS: Record<Seat, { x: number; y: number }> = {
  0: { x: 0.5, y: 0.58 },
  1: { x: 0.42, y: 0.5 },
  2: { x: 0.5, y: 0.42 },
  3: { x: 0.58, y: 0.5 },
};

function getElementViewportCenter(
  testId: string,
  fallback: { x: number; y: number },
): { x: number; y: number } {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return fallback;
  }
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!el) return fallback;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return fallback;
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  return {
    x: (rect.left + rect.width / 2) / vw,
    y: (rect.top + rect.height / 2) / vh,
  };
}

export interface GameController {
  gameState: GameState | null;
  view: PlayerView | null;
  resolvingTrick: CompletedTrick | null;
  trickResolutionPhase: TrickResolutionPhase;
  dealSeq: number;
  isFastMode: boolean;
  fourColorDeck: boolean;
  crtEnabled: boolean;
  soundEnabled: boolean;
  bannerText: string | null;
  aiDifficulty: AiDifficultySelection;
  setAiDifficulty: (selection: AiDifficultySelection) => void;
  startGame: (settings: GameSettings) => void;
  dispatchHumanAction: (action: GameAction) => void;
  continueAfterTrick: () => void;
  advanceRound: () => void;
  newGame: () => void;
  playAgain: () => void;
  toggleFastMode: () => void;
  toggleFourColor: () => void;
  toggleCrt: () => void;
  toggleSound: () => void;
}

export function useGameController(): GameController {
  const urlParams = useMemo(() => parseUrlParams(), []);

  const [gameState, setGameState] = useState<GameState | null>(null);
  const [lastSettings, setLastSettings] = useState<GameSettings | null>(null);
  const [resolvingTrick, setResolvingTrick] = useState<CompletedTrick | null>(null);
  const [trickResolutionPhase, setTrickResolutionPhase] = useState<TrickResolutionPhase>('idle');
  const [dealSeq, setDealSeq] = useState<number>(0);
  const [isFastMode, setIsFastMode] = useState<boolean>(urlParams.fast);
  const [fourColorDeck, setFourColorDeck] = useState<boolean>(true);
  const [crtEnabled, setCrtEnabled] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [bannerText, setBannerText] = useState<string | null>(null);
  const [aiDifficulty, setAiDifficulty] = useState<AiDifficultySelection>(
    DEFAULT_AI_DIFFICULTY,
  );
  const aiConfig = useMemo(
    () => resolveAiConfig(aiDifficulty, DEFAULT_AI_CONFIG),
    [aiDifficulty],
  );

  const bannerTimerRef = useRef<number | null>(null);
  const trickTimerRef = useRef<number | null>(null);
  const resolvingTrickRef = useRef<CompletedTrick | null>(null);
  const trickResolutionPhaseRef = useRef<TrickResolutionPhase>('idle');
  const lastScoredRoundRef = useRef<number | null>(null);

  resolvingTrickRef.current = resolvingTrick;
  trickResolutionPhaseRef.current = trickResolutionPhase;

  useEffect(() => {
    soundEngine.setEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => {
    const unsub = juiceBus.subscribe((event) => {
      if (event.type === 'banner') {
        setBannerText(event.text);
        if (bannerTimerRef.current !== null) {
          window.clearTimeout(bannerTimerRef.current);
        }
        bannerTimerRef.current = window.setTimeout(() => {
          setBannerText(null);
          bannerTimerRef.current = null;
        }, event.durationMs ?? 2000);
      }
    });
    return () => {
      unsub();
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
      if (trickTimerRef.current !== null) {
        window.clearTimeout(trickTimerRef.current);
      }
    };
  }, []);

  const emitRoundScoringJuice = useCallback((state: GameState) => {
    if (!state.lastRoundBreakdown) return;
    if (lastScoredRoundRef.current === state.roundNumber) return;
    lastScoredRoundRef.current = state.roundNumber;

    const humanDelta = state.lastRoundBreakdown.deltas[0];
    const formatted = humanDelta >= 0 ? `+${humanDelta}` : `${humanDelta}`;
    juiceBus.emit({
      type: 'popup',
      text: formatted,
      color: humanDelta >= 0 ? '#4bc292' : '#fe5f55',
    });
    if (humanDelta >= 25) {
      soundEngine.playVictoryFanfare();
    } else if (humanDelta < 0) {
      soundEngine.playErrorThud();
      juiceBus.emit({ type: 'shake' });
    }
  }, []);

  const emitTransitionJuice = useCallback(
    (prev: GameState, next: GameState, action: GameAction) => {
      if (action.type === 'openBid') {
        soundEngine.playBidClick();
        juiceBus.emit({
          type: 'particles',
          color: '#f5b82e',
          count: 14,
          spread: 4.5,
        });
      } else if (action.type === 'keepTrump') {
        soundEngine.playBidClick();
      } else if (action.type === 'changeTrump') {
        soundEngine.playTrumpOverride();
        juiceBus.emit({ type: 'shake' });
        juiceBus.emit({
          type: 'particles',
          color: '#fe5f55',
          count: 28,
          spread: 7,
        });
        juiceBus.emit({
          type: 'banner',
          text: `${SEAT_NAMES[action.seat]} שינה שליט ל-${action.tricks}${TRUMP_SYMBOLS[action.trump]}!`,
          durationMs: isFastMode ? 600 : 1800,
        });
      } else if (action.type === 'commitFrischPass') {
        if (action.seat === 0) {
          soundEngine.playFrischWhoosh();
          juiceBus.emit({
            type: 'particles',
            color: '#9b5de5',
            count: 20,
            spread: 5.5,
          });
        }
      } else if (action.type === 'playCard') {
        const leadSuit = prev.currentTrick.length > 0 ? prev.currentTrick[0].card.suit : null;
        const isTrumpCut =
          leadSuit !== null &&
          prev.currentTrump !== null &&
          prev.currentTrump !== 'NT' &&
          action.card.suit === prev.currentTrump &&
          action.card.suit !== leadSuit;
        const pos = getElementViewportCenter(
          `trick-slot-${action.seat}`,
          TRICK_PLAY_POS[action.seat],
        );

        if (isTrumpCut) {
          soundEngine.playTrumpCut();
          juiceBus.emit({ type: 'shake' });
          juiceBus.emit({
            type: 'particles',
            x: pos.x,
            y: pos.y,
            color: '#f5b82e',
            count: 24,
            spread: 6.5,
          });
        } else {
          soundEngine.playCardSnap();
          juiceBus.emit({
            type: 'particles',
            x: pos.x,
            y: pos.y,
            color: '#fdfbf7',
            count: 9,
            spread: 3.5,
          });
        }
      }

      // Check 3rd-Frisch cancelled round or Frisch exchange completion -> trigger deal animation
      if (!prev.lastRoundCancelled && next.lastRoundCancelled) {
        soundEngine.playFrischWhoosh();
        setDealSeq((s) => s + 1);
        juiceBus.emit({
          type: 'banner',
          text: 'הסיבוב בוטל לאחר 3 פרישים — חלוקה מחדש!',
          durationMs: isFastMode ? 700 : 2200,
        });
      } else if (prev.phase === 'frisch_passing' && next.phase !== 'frisch_passing') {
        setDealSeq((s) => s + 1);
      }

      // Check new round started via advanceRound
      if (action.type === 'advanceRound') {
        setDealSeq((s) => s + 1);
        soundEngine.playFrischWhoosh();
      }

      // Check trick completion
      let pausedForTrick = false;
      if (next.completedTricks.length > prev.completedTricks.length) {
        const completed = next.completedTricks[next.completedTricks.length - 1];
        soundEngine.playTrickWin();
        const winPos = getElementViewportCenter(
          `trick-slot-${completed.winner}`,
          TRICK_PLAY_POS[completed.winner],
        );
        juiceBus.emit({
          type: 'particles',
          x: winPos.x,
          y: winPos.y,
          color: completed.winner === 0 ? '#4bc292' : '#f5b82e',
          count: 30,
          spread: 7,
        });

        if (trickTimerRef.current !== null) {
          window.clearTimeout(trickTimerRef.current);
          trickTimerRef.current = null;
        }

        if (isFastMode) {
          if (next.phase === 'trick_play') {
            setResolvingTrick(completed);
            resolvingTrickRef.current = completed;
            setTrickResolutionPhase('idle');
            trickResolutionPhaseRef.current = 'idle';
            trickTimerRef.current = window.setTimeout(() => {
              setResolvingTrick(null);
              resolvingTrickRef.current = null;
              trickTimerRef.current = null;
            }, 10);
          } else {
            setResolvingTrick(null);
            resolvingTrickRef.current = null;
            setTrickResolutionPhase('idle');
            trickResolutionPhaseRef.current = 'idle';
          }
        } else {
          // Pause after every completed trick (including trick 13) until user clicks Continue
          pausedForTrick = true;
          setResolvingTrick(completed);
          resolvingTrickRef.current = completed;
          setTrickResolutionPhase('waiting');
          trickResolutionPhaseRef.current = 'waiting';
          juiceBus.emit({
            type: 'popup',
            text: completed.winner === 0 ? 'לקחת!' : `${SEAT_NAMES[completed.winner]} לקח!`,
            color: completed.winner === 0 ? '#4bc292' : '#f5b82e',
            x: winPos.x,
            y: winPos.y - 0.06,
          });
        }
      }

      // Check round scoring completion (defer popup/confetti until after trick 13 continue in normal mode)
      if (
        prev.phase !== 'round_scoring' &&
        next.phase === 'round_scoring' &&
        next.lastRoundBreakdown &&
        !pausedForTrick
      ) {
        emitRoundScoringJuice(next);
      }

      // Check game over
      if (prev.phase !== 'game_over' && next.phase === 'game_over') {
        soundEngine.playVictoryFanfare();
        if ((next.winnerSeat ?? 0) === 0) {
          juiceBus.emit({ type: 'confetti', count: 95 });
        } else {
          juiceBus.emit({
            type: 'particles',
            color: '#f5b82e',
            count: 26,
            spread: 5.5,
          });
        }
      }
    },
    [emitRoundScoringJuice, isFastMode],
  );

  const gameStateRef = useRef<GameState | null>(gameState);
  gameStateRef.current = gameState;

  const commitAction = useCallback(
    (action: GameAction) => {
      const prev = gameStateRef.current;
      if (!prev) return;
      const next = applyAction(prev, action);
      gameStateRef.current = next;
      setGameState(next);
      emitTransitionJuice(prev, next, action);
    },
    [emitTransitionJuice],
  );

  const continueAfterTrick = useCallback(() => {
    const completed = resolvingTrickRef.current;
    if (!completed || trickResolutionPhaseRef.current !== 'waiting') return;

    setTrickResolutionPhase('collecting');
    trickResolutionPhaseRef.current = 'collecting';
    soundEngine.playFrischWhoosh();

    const dest = getElementViewportCenter(
      `player-seat-${completed.winner}`,
      SEAT_VIEWPORT_POS[completed.winner],
    );
    juiceBus.emit({
      type: 'particles',
      x: dest.x,
      y: dest.y,
      color: completed.winner === 0 ? '#4bc292' : '#f5b82e',
      count: 20,
      spread: 5.5,
    });

    if (trickTimerRef.current !== null) {
      window.clearTimeout(trickTimerRef.current);
    }
    trickTimerRef.current = window.setTimeout(() => {
      trickTimerRef.current = null;
      setResolvingTrick(null);
      resolvingTrickRef.current = null;
      setTrickResolutionPhase('idle');
      trickResolutionPhaseRef.current = 'idle';

      const latest = gameStateRef.current;
      if (latest && latest.phase === 'round_scoring' && latest.lastRoundBreakdown) {
        emitRoundScoringJuice(latest);
      }
    }, 420);
  }, [emitRoundScoringJuice]);

  const startGame = useCallback(
    (settings: GameSettings) => {
      if (trickTimerRef.current !== null) {
        window.clearTimeout(trickTimerRef.current);
        trickTimerRef.current = null;
      }
      setResolvingTrick(null);
      resolvingTrickRef.current = null;
      setTrickResolutionPhase('idle');
      trickResolutionPhaseRef.current = 'idle';
      lastScoredRoundRef.current = null;
      setLastSettings(settings);
      const initial = createGame(settings, urlParams.seed);
      gameStateRef.current = initial;
      setGameState(initial);
      setDealSeq((s) => s + 1);
      soundEngine.playFrischWhoosh();
    },
    [urlParams.seed],
  );

  const dispatchHumanAction = useCallback(
    (action: GameAction) => {
      commitAction(action);
    },
    [commitAction],
  );

  const advanceRound = useCallback(() => {
    lastScoredRoundRef.current = null;
    commitAction({ type: 'advanceRound' });
  }, [commitAction]);

  const newGame = useCallback(() => {
    if (trickTimerRef.current !== null) {
      window.clearTimeout(trickTimerRef.current);
      trickTimerRef.current = null;
    }
    setResolvingTrick(null);
    resolvingTrickRef.current = null;
    setTrickResolutionPhase('idle');
    trickResolutionPhaseRef.current = 'idle';
    lastScoredRoundRef.current = null;
    gameStateRef.current = null;
    setGameState(null);
  }, []);

  const playAgain = useCallback(() => {
    if (lastSettings) {
      startGame(lastSettings);
    } else {
      newGame();
    }
  }, [lastSettings, newGame, startGame]);

  // Automatic deterministic AI turn progression
  useEffect(() => {
    if (!gameState || resolvingTrick) {
      return;
    }

    // 1. Frisch phase: AI seats (1, 2, 3) commit via strictly isolated PlayerView
    if (gameState.phase === 'frisch_passing') {
      const pendingAiSeat = ([1, 2, 3] as Seat[]).find(
        (seat) => gameState.pendingFrischPasses[seat] === null,
      );
      if (pendingAiSeat !== undefined) {
        const delay = isFastMode ? 4 : 180;
        const timer = window.setTimeout(() => {
          const aiView = getPlayerView(gameState, pendingAiSeat);
          const aiAction = computeAiAction(aiView, aiConfig);
          commitAction(aiAction);
        }, delay);
        return () => window.clearTimeout(timer);
      }
      return;
    }

    // 2. Turn-based phases (bidding_opening, bidding_contract, trick_play)
    if (
      (gameState.phase === 'bidding_opening' ||
        gameState.phase === 'bidding_contract' ||
        gameState.phase === 'trick_play') &&
      gameState.currentTurn !== 0
    ) {
      const aiSeat = gameState.currentTurn;
      const delay = isFastMode ? 4 : 420;
      const timer = window.setTimeout(() => {
        const aiView = getPlayerView(gameState, aiSeat);
        const aiAction = computeAiAction(aiView, aiConfig);
        commitAction(aiAction);
      }, delay);
      return () => window.clearTimeout(timer);
    }
  }, [gameState, resolvingTrick, isFastMode, aiConfig, commitAction]);

  const view = useMemo(
    () => (gameState ? getPlayerView(gameState, 0) : null),
    [gameState],
  );

  return {
    gameState,
    view,
    resolvingTrick,
    trickResolutionPhase,
    dealSeq,
    isFastMode,
    fourColorDeck,
    crtEnabled,
    soundEnabled,
    bannerText,
    aiDifficulty,
    setAiDifficulty,
    startGame,
    dispatchHumanAction,
    continueAfterTrick,
    advanceRound,
    newGame,
    playAgain,
    toggleFastMode: () => setIsFastMode((v) => !v),
    toggleFourColor: () => setFourColorDeck((v) => !v),
    toggleCrt: () => setCrtEnabled((v) => !v),
    toggleSound: () => setSoundEnabled((v) => !v),
  };
}
