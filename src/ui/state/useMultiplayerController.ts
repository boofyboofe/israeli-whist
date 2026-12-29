import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SEATS,
  type GameAction,
  type GameSettings,
  type PlayerView,
  type Seat,
} from '../../engine';
import type { AiDifficultySelection } from '../../ai';
import {
  MultiplayerRoomManager,
  createMqttRelayAdapter,
  type MultiplayerRoomSnapshot,
} from '../../multiplayer';
import { soundEngine } from '../audio/soundEngine';
import { juiceBus } from './juiceBus';
import { parseUrlParams, SEAT_NAMES, TRUMP_SYMBOLS } from './constants';

const STORAGE_NAME_KEY = 'israeli-whist:playerName';
const STORAGE_PLAYER_ID_KEY = 'israeli-whist:playerId';

function loadOrCreatePlayerId(): string {
  if (typeof sessionStorage === 'undefined') {
    return `p-${Math.random().toString(36).slice(2, 10)}`;
  }
  const existing = sessionStorage.getItem(STORAGE_PLAYER_ID_KEY);
  if (existing) return existing;
  const created =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  sessionStorage.setItem(STORAGE_PLAYER_ID_KEY, created);
  return created;
}

function loadPlayerName(): string {
  if (typeof localStorage === 'undefined') return 'שחקן';
  return localStorage.getItem(STORAGE_NAME_KEY)?.trim() || 'שחקן';
}

export interface MultiplayerController {
  snapshot: MultiplayerRoomSnapshot;
  playerName: string;
  setPlayerName: (name: string) => void;
  seatNames: Record<Seat, string>;
  seatBadges: Partial<Record<Seat, 'host' | 'bot' | 'disconnected'>>;
  roomBadge: { roomCode: string; isHost: boolean; onCopyInvite: () => void } | undefined;
  roundReadyState: { readyCount: number; totalHumans: number; isReady: boolean } | undefined;
  dealSeq: number;
  bannerText: string | null;
  inviteCopied: boolean;
  createRoom: (settings?: GameSettings, difficulty?: AiDifficultySelection) => string;
  joinRoom: (roomCode: string) => void;
  leaveRoom: () => void;
  claimSeat: (seat: Seat) => void;
  toggleBot: (seat: Seat) => void;
  replaceWithBot: (seat: Seat) => void;
  updateSettings: (settings: GameSettings) => void;
  updateAiDifficulty: (difficulty: AiDifficultySelection) => void;
  updateTurnTimer: (seconds: number | null) => void;
  startGame: () => void;
  playAgain: () => void;
  dispatchAction: (action: GameAction) => void;
  advanceRound: () => void;
  copyInviteLink: () => void;
}

export function useMultiplayerController(isFastMode: boolean): MultiplayerController {
  const urlParams = useMemo(() => parseUrlParams(), []);
  const playerId = useMemo(() => loadOrCreatePlayerId(), []);
  const [playerName, setPlayerNameState] = useState<string>(() => loadPlayerName());
  const [snapshot, setSnapshot] = useState<MultiplayerRoomSnapshot>({
    connectionStatus: 'disconnected',
    connectedPeerCount: 0,
    roomCode: '',
    myPeerId: '',
    myPlayerId: playerId,
    mySeat: null,
    isHost: false,
    lobby: null,
    view: null,
    resolvingTrick: null,
    turnTimer: null,
    lastNotice: null,
    error: null,
  });
  const [dealSeq, setDealSeq] = useState<number>(0);
  const [bannerText, setBannerText] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState<boolean>(false);

  const prevViewRef = useRef<PlayerView | null>(null);
  const lastNoticeRef = useRef<string | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const managerRef = useRef<MultiplayerRoomManager | null>(null);

  const showBanner = useCallback((text: string, durationMs = 2600) => {
    setBannerText(text);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setBannerText(null);
      bannerTimerRef.current = null;
    }, durationMs);
  }, []);

  const seatNames = useMemo<Record<Seat, string>>(() => {
    const names: Record<Seat, string> = { ...SEAT_NAMES };
    const lobby = snapshot.lobby;
    if (!lobby) return names;
    for (const seat of SEATS) {
      const occ = lobby.seats[seat];
      if (occ.kind === 'human') {
        names[seat] = seat === snapshot.mySeat ? `${occ.name} (את/ה)` : occ.name;
      } else if (occ.kind === 'bot') {
        names[seat] = occ.name;
      } else {
        names[seat] = SEAT_NAMES[seat];
      }
    }
    return names;
  }, [snapshot.lobby, snapshot.mySeat]);

  const seatNamesRef = useRef<Record<Seat, string>>(seatNames);
  seatNamesRef.current = seatNames;

  const emitDiffJuice = useCallback(
    (prev: PlayerView | null, next: PlayerView) => {
      if (!prev) {
        setDealSeq((s) => s + 1);
        soundEngine.playFrischWhoosh();
        return;
      }

      if (next.roundNumber !== prev.roundNumber || (!prev.lastRoundCancelled && next.lastRoundCancelled)) {
        setDealSeq((s) => s + 1);
        soundEngine.playFrischWhoosh();
      } else if (prev.phase === 'frisch_passing' && next.phase !== 'frisch_passing') {
        setDealSeq((s) => s + 1);
      }

      if (
        prev.biddingHistory.length < next.biddingHistory.length &&
        next.biddingHistory.length > 0
      ) {
        const lastBid = next.biddingHistory[next.biddingHistory.length - 1];
        if (lastBid.action.type === 'changeTrump') {
          soundEngine.playTrumpOverride();
          juiceBus.emit({ type: 'shake' });
          juiceBus.emit({ type: 'particles', color: '#fe5f55', count: 24, spread: 6.5 });
          showBanner(
            `${seatNamesRef.current[lastBid.seat]} שינה שליט ל-${lastBid.action.tricks}${TRUMP_SYMBOLS[lastBid.action.trump]}!`,
            isFastMode ? 600 : 1900,
          );
        } else if (lastBid.action.type === 'openBid' || lastBid.action.type === 'keepTrump') {
          soundEngine.playBidClick();
        }
      }

      if (next.currentTrick.length > prev.currentTrick.length) {
        soundEngine.playCardSnap();
      }

      if (next.completedTricks.length > prev.completedTricks.length) {
        soundEngine.playTrickWin();
      }

      if (prev.phase !== 'round_scoring' && next.phase === 'round_scoring' && next.lastRoundBreakdown) {
        const myDelta = next.lastRoundBreakdown.deltas[next.mySeat];
        juiceBus.emit({
          type: 'popup',
          text: myDelta >= 0 ? `+${myDelta}` : `${myDelta}`,
          color: myDelta >= 0 ? '#4bc292' : '#fe5f55',
        });
        if (myDelta >= 25) {
          soundEngine.playVictoryFanfare();
        } else if (myDelta < 0) {
          soundEngine.playErrorThud();
        }
      }

      if (prev.phase !== 'game_over' && next.phase === 'game_over') {
        soundEngine.playVictoryFanfare();
        if (next.winnerSeat === next.mySeat) {
          juiceBus.emit({ type: 'confetti', count: 95 });
        }
      }
    },
    [isFastMode, showBanner],
  );

  const emitDiffJuiceRef = useRef(emitDiffJuice);
  emitDiffJuiceRef.current = emitDiffJuice;

  const isFastModeRef = useRef(isFastMode);
  isFastModeRef.current = isFastMode;

  const showBannerRef = useRef(showBanner);
  showBannerRef.current = showBanner;

  useEffect(() => {
    const manager = new MultiplayerRoomManager({
      adapterFactory: createMqttRelayAdapter,
      playerId,
      playerName: loadPlayerName(),
      botDelayMs: isFastModeRef.current ? 20 : 380,
      trickPauseMs: isFastModeRef.current ? 120 : 1600,
      seedProvider: () => urlParams.seed,
      onSnapshot: (next) => {
        setSnapshot(next);

        if (next.lastNotice && next.lastNotice !== lastNoticeRef.current) {
          lastNoticeRef.current = next.lastNotice;
          showBannerRef.current(next.lastNotice, 3500);
        } else if (!next.lastNotice) {
          lastNoticeRef.current = null;
        }

        if (next.view) {
          emitDiffJuiceRef.current(prevViewRef.current, next.view);
          prevViewRef.current = next.view;
        } else {
          prevViewRef.current = null;
        }
      },
    });
    managerRef.current = manager;

    return () => {
      manager.leave();
      managerRef.current = null;
      if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, [playerId, urlParams.seed]);

  const setPlayerName = useCallback((name: string) => {
    setPlayerNameState(name);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_NAME_KEY, name.trim() || 'שחקן');
    }
    managerRef.current?.setPlayerName(name);
  }, []);

  const copyInviteLink = useCallback(() => {
    if (!snapshot.roomCode || typeof window === 'undefined') return;
    const url = `${window.location.origin}${window.location.pathname}?room=${snapshot.roomCode}`;
    const markCopied = () => {
      setInviteCopied(true);
      showBanner('קישור ההזמנה הועתק!', 1800);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setInviteCopied(false);
        copiedTimerRef.current = null;
      }, 2000);
    };

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(url).then(markCopied).catch(() => {
        markCopied();
      });
    } else {
      markCopied();
    }
  }, [showBanner, snapshot.roomCode]);

  const seatBadges = useMemo<Partial<Record<Seat, 'host' | 'bot' | 'disconnected'>>>(() => {
    const badges: Partial<Record<Seat, 'host' | 'bot' | 'disconnected'>> = {};
    const lobby = snapshot.lobby;
    if (!lobby) return badges;
    for (const seat of SEATS) {
      const occ = lobby.seats[seat];
      if (occ.kind === 'bot') {
        badges[seat] = 'bot';
      } else if (occ.kind === 'human' && !occ.connected) {
        badges[seat] = 'disconnected';
      } else if (seat === lobby.hostSeat) {
        badges[seat] = 'host';
      }
    }
    return badges;
  }, [snapshot.lobby]);

  const roundReadyState = useMemo(() => {
    const lobby = snapshot.lobby;
    if (!lobby || !snapshot.view || snapshot.view.phase !== 'round_scoring') {
      return undefined;
    }
    const connectedHumans = SEATS.filter((s) => {
      const occ = lobby.seats[s];
      return occ.kind === 'human' && occ.connected;
    });
    const isReady =
      snapshot.mySeat !== null && lobby.readyForNextRound.includes(snapshot.mySeat);
    return {
      readyCount: lobby.readyForNextRound.length,
      totalHumans: Math.max(connectedHumans.length, 1),
      isReady,
    };
  }, [snapshot.lobby, snapshot.mySeat, snapshot.view]);

  const roomBadge = useMemo(() => {
    if (!snapshot.roomCode) return undefined;
    return {
      roomCode: snapshot.roomCode,
      isHost: snapshot.isHost,
      onCopyInvite: copyInviteLink,
    };
  }, [copyInviteLink, snapshot.isHost, snapshot.roomCode]);

  return {
    snapshot,
    playerName,
    setPlayerName,
    seatNames,
    seatBadges,
    roomBadge,
    roundReadyState,
    dealSeq,
    bannerText,
    inviteCopied,
    createRoom: (settings, difficulty) =>
      managerRef.current?.createRoom(undefined, settings, difficulty) ?? '',
    joinRoom: (code) => managerRef.current?.joinRoom(code),
    leaveRoom: () => managerRef.current?.leave(),
    claimSeat: (seat) => managerRef.current?.claimSeat(seat),
    toggleBot: (seat) => managerRef.current?.toggleBot(seat),
    replaceWithBot: (seat) => managerRef.current?.replaceWithBot(seat),
    updateSettings: (settings) => managerRef.current?.updateSettings(settings),
    updateAiDifficulty: (difficulty) => managerRef.current?.updateAiDifficulty(difficulty),
    updateTurnTimer: (seconds) => managerRef.current?.updateTurnTimer(seconds),
    startGame: () => managerRef.current?.startGame(),
    playAgain: () => managerRef.current?.playAgain(),
    dispatchAction: (action) => managerRef.current?.dispatchAction(action),
    advanceRound: () => managerRef.current?.markReadyForNextRound(),
    copyInviteLink,
  };
}
