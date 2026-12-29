import {
  DEFAULT_SETTINGS,
  EngineError,
  SEATS,
  applyAction,
  createGame,
  createGameFromCheckpoint,
  extractCheckpoint,
  getPlayerView,
  type CompletedTrick,
  type GameAction,
  type GameSettings,
  type GameState,
  type MatchCheckpoint,
  type PlayerView,
  type Seat,
} from '../engine';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_AI_DIFFICULTY,
  computeAiAction,
  resolveAiConfig,
  type AiDifficultySelection,
} from '../ai';
import type { DataChannelHandle, P2PAdapterFactory, P2PRoomAdapter } from './transport';
import type {
  ActionPayload,
  ConnectionStatus,
  HelloPayload,
  HostAnnPayload,
  LobbyState,
  LobbySyncPayload,
  MultiplayerRoomSnapshot,
  NoticePayload,
  ReadyPayload,
  SeatOccupant,
  SeatReqPayload,
  TurnTimerState,
  ViewSyncPayload,
} from './types';

export const DEFAULT_TURN_TIMER_SECONDS = 30;
export const TURN_TIMER_PRESETS: readonly (number | null)[] = [null, 15, 30, 45, 60];

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 5;

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const idx = Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[idx];
  }
  return code;
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export interface MultiplayerRoomManagerOptions {
  adapterFactory: P2PAdapterFactory;
  playerId: string;
  playerName: string;
  onSnapshot: (snapshot: MultiplayerRoomSnapshot) => void;
  botDelayMs?: number;
  trickPauseMs?: number;
  seedProvider?: () => number | undefined;
}

interface RoomChannels {
  hello: DataChannelHandle<HelloPayload>;
  lobby: DataChannelHandle<LobbySyncPayload>;
  seatReq: DataChannelHandle<SeatReqPayload>;
  view: DataChannelHandle<ViewSyncPayload>;
  action: DataChannelHandle<ActionPayload>;
  ready: DataChannelHandle<ReadyPayload>;
  hostAnn: DataChannelHandle<HostAnnPayload>;
  notice: DataChannelHandle<NoticePayload>;
}

/**
 * Host-authoritative P2P Room Manager (Option 1B):
 * - Host holds authoritative `GameState` and sends strictly individualized `PlayerView(seat)`
 *   to each human peer via targeted `targetPeerId` sends.
 * - All peers hold the latest public `MatchCheckpoint` (scores, roundHistory, dealer, phase).
 * - On Host disconnect, the lowest-seat connected human deterministically takes over as Host,
 *   converts the departed Host seat into a bot (during active play), and redeals the current round
 *   from `MatchCheckpoint` (or resumes `round_scoring` / `game_over` losslessly).
 */
export class MultiplayerRoomManager {
  private readonly adapterFactory: P2PAdapterFactory;
  private readonly playerId: string;
  private playerName: string;
  private readonly onSnapshot: (snapshot: MultiplayerRoomSnapshot) => void;
  private readonly botDelayMs: number;
  private readonly trickPauseMs: number;
  private readonly seedProvider: () => number | undefined;

  private adapter: P2PRoomAdapter | null = null;
  private channels: RoomChannels | null = null;
  private readonly connectedPeers = new Set<string>();
  private connectionStatus: ConnectionStatus = 'disconnected';
  private roomCode = '';
  private lobby: LobbyState | null = null;
  private lobbyVersion = 0;
  private gameState: GameState | null = null; // Host only!
  private view: PlayerView | null = null;
  private lastCheckpoint: MatchCheckpoint | null = null;
  private resolvingTrick: CompletedTrick | null = null;
  private lastNotice: string | null = null;
  private error: string | null = null;
  private viewSeq = 0;
  private actionSeq = 0;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private trickTimer: ReturnType<typeof setTimeout> | null = null;
  private turnTimerHandle: ReturnType<typeof setTimeout> | null = null;
  private turnTimerState: TurnTimerState | null = null;
  private helloRetryTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: MultiplayerRoomManagerOptions) {
    this.adapterFactory = options.adapterFactory;
    this.playerId = options.playerId;
    this.playerName = options.playerName.trim() || 'שחקן';
    this.onSnapshot = options.onSnapshot;
    this.botDelayMs = options.botDelayMs ?? 350;
    this.trickPauseMs = options.trickPauseMs ?? 1600;
    this.seedProvider = options.seedProvider ?? (() => undefined);
  }

  public getSnapshot(): MultiplayerRoomSnapshot {
    const mySeat = this.getMySeat();
    const isHost =
      this.lobby !== null &&
      this.adapter !== null &&
      this.lobby.hostPeerId === this.adapter.selfId;

    return {
      connectionStatus: this.connectionStatus,
      connectedPeerCount: this.connectedPeers.size,
      roomCode: this.roomCode,
      myPeerId: this.adapter?.selfId ?? '',
      myPlayerId: this.playerId,
      mySeat,
      isHost,
      lobby: this.lobby,
      view: this.view,
      resolvingTrick: this.resolvingTrick,
      turnTimer: this.getOutgoingTurnTimer(),
      lastNotice: this.lastNotice,
      error: this.error,
    };
  }

  private emitSnapshot(): void {
    this.onSnapshot(this.getSnapshot());
  }

  private getMySeat(): Seat | null {
    if (!this.lobby) return null;
    for (const seat of SEATS) {
      const occ = this.lobby.seats[seat];
      if (occ.kind === 'human' && occ.playerId === this.playerId) {
        return seat;
      }
    }
    return null;
  }

  private isCurrentlyHost(): boolean {
    return (
      this.lobby !== null &&
      this.adapter !== null &&
      this.lobby.hostPeerId === this.adapter.selfId
    );
  }

  private findSeatByPeerId(peerId: string): Seat | null {
    if (!this.lobby) return null;
    for (const seat of SEATS) {
      const occ = this.lobby.seats[seat];
      if (occ.kind === 'human' && occ.peerId === peerId) {
        return seat;
      }
    }
    return null;
  }

  private clearTurnTimer(): void {
    if (this.turnTimerHandle !== null) {
      clearTimeout(this.turnTimerHandle);
      this.turnTimerHandle = null;
    }
    this.turnTimerState = null;
  }

  private getOutgoingTurnTimer(): TurnTimerState | null {
    if (!this.turnTimerState) return null;
    return {
      ...this.turnTimerState,
      remainingMs: Math.max(0, this.turnTimerState.expiresAtMs - Date.now()),
    };
  }

  private syncTurnTimer(expectedSeq: number): void {
    if (
      !this.lobby ||
      !this.gameState ||
      !this.isCurrentlyHost() ||
      this.lobby.status !== 'playing' ||
      this.resolvingTrick !== null ||
      !this.lobby.turnTimerSeconds
    ) {
      this.clearTurnTimer();
      return;
    }

    const state = this.gameState;
    const totalSeconds = this.lobby.turnTimerSeconds;
    const durationMs = totalSeconds * 1000;

    let targetSeat: Seat | null | 'none' = 'none';
    if (state.phase === 'frisch_passing') {
      const hasPendingHuman = SEATS.some(
        (s) =>
          this.lobby!.seats[s].kind === 'human' &&
          state.pendingFrischPasses[s] === null,
      );
      if (hasPendingHuman) {
        targetSeat = null;
      }
    } else if (
      (state.phase === 'bidding_opening' ||
        state.phase === 'bidding_contract' ||
        state.phase === 'trick_play') &&
      this.lobby.seats[state.currentTurn].kind === 'human'
    ) {
      targetSeat = state.currentTurn;
    }

    if (targetSeat === 'none') {
      this.clearTurnTimer();
      return;
    }

    // Keep existing Frisch timer running when another human still needs to pass
    if (
      targetSeat === null &&
      this.turnTimerState !== null &&
      this.turnTimerState.seat === null &&
      this.turnTimerHandle !== null
    ) {
      this.clearTurnTimerOnly();
      const remainingMs = Math.max(0, this.turnTimerState.expiresAtMs - Date.now());
      this.turnTimerHandle = setTimeout(() => {
        this.handleTurnTimeout(expectedSeq, null);
      }, remainingMs);
      return;
    }

    this.clearTurnTimer();
    const expiresAtMs = Date.now() + durationMs;
    this.turnTimerState = {
      totalSeconds,
      remainingMs: durationMs,
      seat: targetSeat,
      expiresAtMs,
    };
    this.turnTimerHandle = setTimeout(() => {
      this.handleTurnTimeout(expectedSeq, targetSeat);
    }, durationMs);
  }

  private clearTurnTimerOnly(): void {
    if (this.turnTimerHandle !== null) {
      clearTimeout(this.turnTimerHandle);
      this.turnTimerHandle = null;
    }
  }

  private handleTurnTimeout(expectedSeq: number, targetSeat: Seat | null): void {
    this.turnTimerHandle = null;
    if (
      !this.isCurrentlyHost() ||
      !this.gameState ||
      !this.lobby ||
      this.lobby.status !== 'playing' ||
      this.resolvingTrick !== null ||
      this.viewSeq !== expectedSeq
    ) {
      return;
    }

    const aiConfig = resolveAiConfig(
      { ...DEFAULT_AI_DIFFICULTY, preset: 'easy' },
      DEFAULT_AI_CONFIG,
    );

    if (targetSeat === null && this.gameState.phase === 'frisch_passing') {
      const pendingHumans = SEATS.filter(
        (s) =>
          this.lobby!.seats[s].kind === 'human' &&
          this.gameState!.pendingFrischPasses[s] === null,
      );
      if (pendingHumans.length === 0) return;

      for (const seat of pendingHumans) {
        if (!this.gameState || this.gameState.phase !== 'frisch_passing') break;
        if (this.gameState.pendingFrischPasses[seat] !== null) continue;
        const aiAction = computeAiAction(getPlayerView(this.gameState, seat), aiConfig);
        this.hostApplyAction(
          aiAction,
          '⏱ נגמר הזמן לפריש — הועברו 3 קלפים אוטומטית',
        );
      }
      return;
    }

    if (
      targetSeat !== null &&
      this.gameState.currentTurn === targetSeat &&
      this.lobby.seats[targetSeat].kind === 'human' &&
      (this.gameState.phase === 'bidding_opening' ||
        this.gameState.phase === 'bidding_contract' ||
        this.gameState.phase === 'trick_play')
    ) {
      const occ = this.lobby.seats[targetSeat];
      const playerName = occ.kind === 'human' ? occ.name : `מושב ${targetSeat + 1}`;
      const aiAction = computeAiAction(
        getPlayerView(this.gameState, targetSeat),
        aiConfig,
      );
      this.hostApplyAction(
        aiAction,
        `⏱ נגמר הזמן של ${playerName} — בוצע מהלך אוטומטי`,
      );
    }
  }

  private clearTimers(): void {
    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
    if (this.trickTimer !== null) {
      clearTimeout(this.trickTimer);
      this.trickTimer = null;
    }
    this.clearTurnTimer();
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
  }

  private bindChannels(adapter: P2PRoomAdapter): RoomChannels {
    // CRITICAL: Every channel name MUST be <= 12 ASCII bytes for Trystero!
    const channels: RoomChannels = {
      hello: adapter.makeChannel<HelloPayload>('hello'),
      lobby: adapter.makeChannel<LobbySyncPayload>('lobby'),
      seatReq: adapter.makeChannel<SeatReqPayload>('seatReq'),
      view: adapter.makeChannel<ViewSyncPayload>('view'),
      action: adapter.makeChannel<ActionPayload>('action'),
      ready: adapter.makeChannel<ReadyPayload>('ready'),
      hostAnn: adapter.makeChannel<HostAnnPayload>('hostAnn'),
      notice: adapter.makeChannel<NoticePayload>('notice'),
    };

    channels.hello.onReceive((data, peerId) => this.handleHello(data, peerId));
    channels.lobby.onReceive((data, peerId) => this.handleLobbySync(data, peerId));
    channels.seatReq.onReceive((data, peerId) => this.handleSeatReq(data, peerId));
    channels.view.onReceive((data, peerId) => this.handleViewSync(data, peerId));
    channels.action.onReceive((data, peerId) => this.handleActionPayload(data, peerId));
    channels.ready.onReceive((data, peerId) => this.handleReadyPayload(data, peerId));
    channels.hostAnn.onReceive((data) => this.handleHostAnn(data));
    channels.notice.onReceive((data) => {
      if (data.isError) {
        this.error = data.message;
      } else {
        this.lastNotice = data.message;
      }
      this.emitSnapshot();
    });

    adapter.onError?.((message) => {
      if (this.adapter !== adapter) return;
      this.error = message;
      this.emitSnapshot();
    });

    adapter.onPeerJoin((peerId) => {
      this.connectedPeers.add(peerId);
      if (this.isCurrentlyHost()) {
        // Send lobby proactively only once hostPeerId is resolved (non-empty)
        if (this.lobby && this.lobby.hostPeerId) {
          this.channels?.lobby.send({ lobby: this.lobby, version: this.lobbyVersion }, peerId);
        }
      } else if (this.getMySeat() === null) {
        this.channels?.hello.send(
          { playerId: this.playerId, name: this.playerName },
          peerId,
        );
      }
      this.emitSnapshot();
    });

    adapter.onPeerLeave((peerId) => {
      this.connectedPeers.delete(peerId);
      this.handlePeerLeave(peerId);
    });

    adapter.onReady((peerId) => {
      if (!this.lobby || this.adapter !== adapter) return;
      const mySeat = this.getMySeat();
      if (mySeat === null) {
        this.emitSnapshot();
        return;
      }
      const occ = this.lobby.seats[mySeat];
      if (occ.kind === 'human' && occ.peerId !== peerId) {
        const seats = [...this.lobby.seats] as [
          SeatOccupant,
          SeatOccupant,
          SeatOccupant,
          SeatOccupant,
        ];
        seats[mySeat] = { ...occ, peerId };
        const hostPeerId =
          this.lobby.hostSeat === mySeat ? peerId : this.lobby.hostPeerId;
        this.lobby = { ...this.lobby, seats, hostPeerId };
        if (hostPeerId === peerId) {
          this.broadcastLobby();
        }
        this.emitSnapshot();
      }
    });

    return channels;
  }

  public createRoom(
    customRoomCode?: string,
    initialSettings: GameSettings = DEFAULT_SETTINGS,
    initialDifficulty: AiDifficultySelection = DEFAULT_AI_DIFFICULTY,
    initialTurnTimerSeconds: number | null = DEFAULT_TURN_TIMER_SECONDS,
  ): string {
    this.leave();

    const code = customRoomCode ? normalizeRoomCode(customRoomCode) : generateRoomCode();
    this.roomCode = code;
    this.error = null;
    this.lastNotice = null;
    this.connectionStatus = 'connecting';

    const adapter = this.adapterFactory(code);
    this.adapter = adapter;
    this.channels = this.bindChannels(adapter);

    this.lobbyVersion = 1;
    this.lobby = {
      roomCode: code,
      hostSeat: 0,
      hostPeerId: adapter.selfId,
      epoch: 1,
      status: 'lobby',
      settings: { ...initialSettings },
      aiDifficulty: initialDifficulty,
      turnTimerSeconds:
        initialTurnTimerSeconds === null || initialTurnTimerSeconds <= 0
          ? null
          : Math.max(5, Math.min(300, Math.round(initialTurnTimerSeconds))),
      seats: [
        {
          kind: 'human',
          peerId: adapter.selfId,
          playerId: this.playerId,
          name: this.playerName,
          connected: true,
        },
        { kind: 'empty' },
        { kind: 'empty' },
        { kind: 'empty' },
      ],
      readyForNextRound: [],
    };
    this.connectionStatus = 'connected';
    this.emitSnapshot();
    return code;
  }

  public joinRoom(rawRoomCode: string): void {
    const code = normalizeRoomCode(rawRoomCode);
    if (!code) {
      this.error = 'יש להזין קוד חדר תקין.';
      this.emitSnapshot();
      return;
    }

    this.leave();

    this.roomCode = code;
    this.error = null;
    this.lastNotice = null;
    this.connectionStatus = 'connecting';

    const adapter = this.adapterFactory(code);
    this.adapter = adapter;
    this.channels = this.bindChannels(adapter);

    const sendHello = () => {
      if (this.getMySeat() !== null || !this.channels) return;
      if (this.lobby && this.lobby.hostPeerId) {
        this.channels.hello.send(
          { playerId: this.playerId, name: this.playerName },
          this.lobby.hostPeerId,
        );
      } else {
        this.channels.hello.send({ playerId: this.playerId, name: this.playerName });
      }
    };

    // Send hello right away (for already-connected peers) and retry until we actually receive a seat!
    sendHello();
    this.helloRetryTimer = setInterval(() => {
      if (this.getMySeat() !== null) {
        if (this.helloRetryTimer !== null) {
          clearInterval(this.helloRetryTimer);
          this.helloRetryTimer = null;
        }
        return;
      }
      sendHello();
    }, 1200);

    this.emitSnapshot();
  }

  public leave(): void {
    this.clearTimers();
    if (this.adapter) {
      this.adapter.leave();
      this.adapter = null;
    }
    this.channels = null;
    this.connectedPeers.clear();
    this.connectionStatus = 'disconnected';
    this.roomCode = '';
    this.lobby = null;
    this.lobbyVersion = 0;
    this.gameState = null;
    this.view = null;
    this.lastCheckpoint = null;
    this.resolvingTrick = null;
    this.lastNotice = null;
    this.error = null;
    this.viewSeq = 0;
    this.actionSeq = 0;
    this.emitSnapshot();
  }

  public clearNotice(): void {
    if (this.lastNotice !== null) {
      this.lastNotice = null;
      this.emitSnapshot();
    }
  }

  public setPlayerName(name: string): void {
    const cleaned = name.trim() || 'שחקן';
    this.playerName = cleaned;
    if (!this.lobby) return;
    if (this.isCurrentlyHost()) {
      const seat = this.getMySeat();
      if (seat !== null) {
        this.updateSeatNameInternal(seat, cleaned);
      }
    } else {
      this.channels?.seatReq.send(
        { type: 'set_name', name: cleaned },
        this.lobby.hostPeerId,
      );
    }
  }

  public claimSeat(seat: Seat): void {
    if (!this.lobby) return;
    if (this.isCurrentlyHost()) {
      this.applyClaimSeat(this.adapter!.selfId, seat);
    } else {
      this.channels?.seatReq.send({ type: 'claim_seat', seat }, this.lobby.hostPeerId);
    }
  }

  public toggleBot(seat: Seat): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    this.applyToggleBot(seat);
  }

  public replaceWithBot(seat: Seat): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    const occ = this.lobby.seats[seat];
    if (occ.kind !== 'human' || occ.playerId === this.playerId) return;

    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];
    seats[seat] = { kind: 'bot', name: `${occ.name} (בוט)` };
    this.lobby = {
      ...this.lobby,
      seats,
      readyForNextRound: this.lobby.readyForNextRound.filter((s) => s !== seat),
    };
    this.broadcastLobby();
    this.lastNotice = `${occ.name} הוחלף בבוט`;
    this.emitSnapshot();

    if (this.lobby.status === 'playing' && this.gameState) {
      this.maybeAdvanceAfterReady();
      this.syncTurnTimer(this.viewSeq + 1);
      this.broadcastViews();
      this.scheduleBotIfNeeded();
    }
  }

  public updateSettings(settings: GameSettings): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    this.lobby = { ...this.lobby, settings: { ...settings } };
    this.broadcastLobby();
    this.emitSnapshot();
  }

  public updateAiDifficulty(difficulty: AiDifficultySelection): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    this.lobby = { ...this.lobby, aiDifficulty: difficulty };
    this.broadcastLobby();
    this.emitSnapshot();
  }

  public updateTurnTimer(seconds: number | null): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    const normalized =
      seconds === null || seconds <= 0
        ? null
        : Math.max(5, Math.min(300, Math.round(seconds)));
    this.lobby = { ...this.lobby, turnTimerSeconds: normalized };
    this.broadcastLobby();
    this.emitSnapshot();
  }

  public startGame(): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;

    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];
    let botIndex = 1;
    for (const seat of SEATS) {
      if (seats[seat].kind === 'empty') {
        seats[seat] = { kind: 'bot', name: `בוט ${botIndex++}` };
      }
    }

    this.lobby = {
      ...this.lobby,
      status: 'playing',
      seats,
      readyForNextRound: [],
    };

    this.clearTimers();
    this.resolvingTrick = null;
    this.lastNotice = null;
    this.gameState = createGame(this.lobby.settings, this.seedProvider());
    this.broadcastLobby();
    this.syncTurnTimer(this.viewSeq + 1);
    this.broadcastViews();
    this.scheduleBotIfNeeded();
  }

  public playAgain(): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    this.startGame();
  }

  public dispatchAction(action: GameAction): void {
    if (!this.lobby) return;

    if (action.type === 'advanceRound') {
      this.markReadyForNextRound();
      return;
    }

    if (this.isCurrentlyHost()) {
      const mySeat = this.getMySeat();
      if (mySeat === null) return;
      if (action.seat !== mySeat) return;
      this.hostApplyAction(action);
    } else {
      this.actionSeq += 1;
      this.channels?.action.send(
        { action, seq: this.actionSeq },
        this.lobby.hostPeerId,
      );
    }
  }

  public markReadyForNextRound(): void {
    if (!this.lobby || !this.view || this.view.phase !== 'round_scoring') return;
    const mySeat = this.getMySeat();
    if (mySeat === null) return;

    if (this.isCurrentlyHost()) {
      this.hostMarkSeatReady(mySeat);
    } else {
      this.channels?.ready.send(
        { roundNumber: this.view.roundNumber },
        this.lobby.hostPeerId,
      );
    }
  }

  // --- Host-side message handlers ---

  private handleHello(data: HelloPayload, peerId: string): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;

    const cleanName = (data.name || 'שחקן').trim() || 'שחקן';
    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];

    // 1. Reconnect check by persistent playerId
    for (const seat of SEATS) {
      const occ = seats[seat];
      if (occ.kind === 'human' && occ.playerId === data.playerId) {
        seats[seat] = {
          kind: 'human',
          peerId,
          playerId: data.playerId,
          name: cleanName,
          connected: true,
        };
        this.lobby = { ...this.lobby, seats };
        this.broadcastLobby();
        if (this.lobby.status === 'playing' && this.gameState) {
          this.sendViewToSeat(seat, undefined, peerId);
        }
        this.emitSnapshot();
        return;
      }
    }

    // 2. New player in lobby: assign first empty seat, else first bot seat
    if (this.lobby.status === 'lobby') {
      let targetSeat = SEATS.find((s) => seats[s].kind === 'empty');
      if (targetSeat === undefined) {
        targetSeat = SEATS.find((s) => seats[s].kind === 'bot');
      }
      if (targetSeat !== undefined) {
        seats[targetSeat] = {
          kind: 'human',
          peerId,
          playerId: data.playerId,
          name: cleanName,
          connected: true,
        };
        this.lobby = { ...this.lobby, seats };
        this.broadcastLobby();
        this.emitSnapshot();
        return;
      }
    }

    // 3. Room is full or game already in progress
    this.channels?.notice.send(
      {
        message:
          this.lobby.status === 'playing'
            ? 'המשחק בחדר זה כבר התחיל.'
            : 'החדר מלא (4 שחקנים).',
        isError: true,
      },
      peerId,
    );
  }

  private handleSeatReq(req: SeatReqPayload, peerId: string): void {
    if (!this.lobby || !this.isCurrentlyHost()) return;
    if (req.type === 'claim_seat') {
      this.applyClaimSeat(peerId, req.seat);
    } else if (req.type === 'set_name') {
      const seat = this.findSeatByPeerId(peerId);
      if (seat !== null) {
        this.updateSeatNameInternal(seat, req.name);
      }
    }
    // Host-only mutations (toggle_bot, update_settings, update_difficulty, start_game, play_again)
    // are intentionally ignored if sent by a non-host peer.
  }

  private handleActionPayload(payload: ActionPayload, peerId: string): void {
    if (!this.lobby || !this.isCurrentlyHost() || !this.gameState) return;
    const seat = this.findSeatByPeerId(peerId);
    if (seat === null) return;

    const { action } = payload;
    if (action.type === 'advanceRound') {
      this.hostMarkSeatReady(seat);
      return;
    }

    // Strict seat ownership enforcement — prevent spoofing another seat's action!
    if (action.seat !== seat) {
      return;
    }

    this.hostApplyAction(action);
  }

  private handleReadyPayload(payload: ReadyPayload, peerId: string): void {
    if (!this.lobby || !this.isCurrentlyHost() || !this.gameState) return;
    if (this.gameState.phase !== 'round_scoring') return;
    if (payload.roundNumber !== this.gameState.roundNumber) return;

    const seat = this.findSeatByPeerId(peerId);
    if (seat === null) return;
    this.hostMarkSeatReady(seat);
  }

  private hostMarkSeatReady(seat: Seat): void {
    if (!this.lobby || !this.gameState || this.gameState.phase !== 'round_scoring') return;
    if (!this.lobby.readyForNextRound.includes(seat)) {
      this.lobby = {
        ...this.lobby,
        readyForNextRound: [...this.lobby.readyForNextRound, seat],
      };
      this.broadcastLobby();
    }
    this.maybeAdvanceAfterReady();
    this.emitSnapshot();
  }

  private maybeAdvanceAfterReady(): void {
    if (!this.lobby || !this.gameState || this.gameState.phase !== 'round_scoring') return;
    const connectedHumans = SEATS.filter((s) => {
      const occ = this.lobby!.seats[s];
      return occ.kind === 'human' && occ.connected;
    });
    if (connectedHumans.length === 0) return;

    const allReady = connectedHumans.every((s) =>
      this.lobby!.readyForNextRound.includes(s),
    );
    if (!allReady) return;

    this.lobby = { ...this.lobby, readyForNextRound: [] };
    this.hostApplyAction({ type: 'advanceRound' });
    this.broadcastLobby();
  }

  private hostApplyAction(action: GameAction, notice?: string): void {
    if (!this.gameState || !this.lobby) return;
    if (this.resolvingTrick !== null && action.type === 'playCard') return;

    const prev = this.gameState;
    let next: GameState;
    try {
      next = applyAction(prev, action);
    } catch (err) {
      if (err instanceof EngineError) {
        return;
      }
      throw err;
    }

    this.gameState = next;

    // Detect completed trick pause
    if (next.completedTricks.length > prev.completedTricks.length) {
      const completed = next.completedTricks[next.completedTricks.length - 1];
      if (this.trickTimer !== null) {
        clearTimeout(this.trickTimer);
        this.trickTimer = null;
      }

      if (this.trickPauseMs > 0) {
        this.resolvingTrick = completed;
        this.clearTurnTimer();
        this.broadcastViews(notice);
        this.trickTimer = setTimeout(() => {
          this.trickTimer = null;
          this.resolvingTrick = null;
          this.syncTurnTimer(this.viewSeq + 1);
          this.broadcastViews();
          this.scheduleBotIfNeeded();
        }, this.trickPauseMs);
        return;
      }
    }

    this.syncTurnTimer(this.viewSeq + 1);
    this.broadcastViews(notice);
    this.scheduleBotIfNeeded();
  }

  private scheduleBotIfNeeded(): void {
    if (!this.lobby || !this.gameState || !this.isCurrentlyHost()) return;
    if (this.lobby.status !== 'playing' || this.resolvingTrick !== null) return;

    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }

    const state = this.gameState;
    const seats = this.lobby.seats;
    const aiConfig = resolveAiConfig(this.lobby.aiDifficulty, DEFAULT_AI_CONFIG);

    let botSeat: Seat | undefined;
    if (state.phase === 'frisch_passing') {
      botSeat = SEATS.find(
        (s) => seats[s].kind === 'bot' && state.pendingFrischPasses[s] === null,
      );
    } else if (
      (state.phase === 'bidding_opening' ||
        state.phase === 'bidding_contract' ||
        state.phase === 'trick_play') &&
      seats[state.currentTurn].kind === 'bot'
    ) {
      botSeat = state.currentTurn;
    }

    if (botSeat === undefined) return;

    const targetSeat = botSeat;
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (!this.gameState || !this.lobby || !this.isCurrentlyHost()) return;
      if (this.lobby.status !== 'playing' || this.resolvingTrick !== null) return;
      if (this.lobby.seats[targetSeat].kind !== 'bot') return;

      const aiView = getPlayerView(this.gameState, targetSeat);
      const aiAction = computeAiAction(aiView, aiConfig);
      this.hostApplyAction(aiAction);
    }, this.botDelayMs);
  }

  private updateSeatNameInternal(seat: Seat, name: string): void {
    if (!this.lobby) return;
    const occ = this.lobby.seats[seat];
    if (occ.kind !== 'human') return;
    const cleaned = name.trim() || 'שחקן';
    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];
    seats[seat] = { ...occ, name: cleaned };
    this.lobby = { ...this.lobby, seats };
    this.broadcastLobby();
    this.emitSnapshot();
  }

  private applyClaimSeat(peerId: string, targetSeat: Seat): void {
    if (!this.lobby || this.lobby.status !== 'lobby') return;
    const currentSeat = this.findSeatByPeerId(peerId);
    if (currentSeat === null || currentSeat === targetSeat) return;

    const targetOcc = this.lobby.seats[targetSeat];
    if (targetOcc.kind !== 'empty') return;

    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];
    const movingOcc = seats[currentSeat];
    seats[targetSeat] = movingOcc;
    seats[currentSeat] = { kind: 'empty' };

    const hostSeat = this.lobby.hostSeat === currentSeat ? targetSeat : this.lobby.hostSeat;
    this.lobby = { ...this.lobby, seats, hostSeat };
    this.broadcastLobby();
    this.emitSnapshot();
  }

  private applyToggleBot(seat: Seat): void {
    if (!this.lobby || this.lobby.status !== 'lobby') return;
    const occ = this.lobby.seats[seat];
    if (occ.kind === 'human') return;

    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];
    if (occ.kind === 'empty') {
      seats[seat] = { kind: 'bot', name: `בוט ${seat + 1}` };
    } else {
      seats[seat] = { kind: 'empty' };
    }
    this.lobby = { ...this.lobby, seats };
    this.broadcastLobby();
    this.emitSnapshot();
  }

  private broadcastLobby(): void {
    if (!this.lobby || !this.channels) return;
    this.lobbyVersion += 1;
    this.channels.lobby.send({ lobby: this.lobby, version: this.lobbyVersion });
  }

  private sendViewToSeat(seat: Seat, notice?: string, explicitPeerId?: string): void {
    if (!this.gameState || !this.lobby || !this.channels) return;
    const occ = this.lobby.seats[seat];
    if (occ.kind !== 'human') return;
    const targetPeerId = explicitPeerId ?? occ.peerId;

    const checkpoint = extractCheckpoint(this.gameState, this.viewSeq);
    const payload: ViewSyncPayload = {
      view: getPlayerView(this.gameState, seat),
      checkpoint,
      seq: this.viewSeq,
      resolvingTrick: this.resolvingTrick,
      turnTimer: this.getOutgoingTurnTimer(),
      ...(notice ? { notice } : {}),
    };

    // CRITICAL: Always pass targetPeerId so PlayerView is NEVER broadcast to other peers!
    this.channels.view.send(payload, targetPeerId);
  }

  private broadcastViews(notice?: string): void {
    if (!this.gameState || !this.lobby) return;
    this.viewSeq += 1;
    this.lastCheckpoint = extractCheckpoint(this.gameState, this.viewSeq);

    if (notice) {
      this.lastNotice = notice;
    }

    const mySeat = this.getMySeat();
    for (const seat of SEATS) {
      const occ = this.lobby.seats[seat];
      if (occ.kind !== 'human') continue;

      if (seat === mySeat) {
        this.view = getPlayerView(this.gameState, seat);
      } else if (occ.connected) {
        this.sendViewToSeat(seat, notice);
      }
    }

    this.emitSnapshot();
  }

  // --- Guest-side message handlers ---

  private handleLobbySync(data: LobbySyncPayload, peerId: string): void {
    if (this.lobby && data.lobby.epoch < this.lobby.epoch) {
      return;
    }
    if (
      this.lobby &&
      data.lobby.epoch === this.lobby.epoch &&
      data.version <= this.lobbyVersion &&
      this.isCurrentlyHost()
    ) {
      return;
    }

    // Patch empty hostPeerId if host's async getSelf() hadn't finished when lobby was created
    let incomingLobby = data.lobby;
    if (!incomingLobby.hostPeerId && peerId) {
      const patchedSeats = [...incomingLobby.seats] as [
        SeatOccupant,
        SeatOccupant,
        SeatOccupant,
        SeatOccupant,
      ];
      const hostOcc = patchedSeats[incomingLobby.hostSeat];
      if (hostOcc && hostOcc.kind === 'human' && !hostOcc.peerId) {
        patchedSeats[incomingLobby.hostSeat] = { ...hostOcc, peerId };
      }
      incomingLobby = {
        ...incomingLobby,
        hostPeerId: peerId,
        seats: patchedSeats,
      };
    }

    this.lobby = incomingLobby;
    this.lobbyVersion = data.version;
    this.connectionStatus = 'connected';
    this.error = null;

    if (this.getMySeat() !== null) {
      if (this.helloRetryTimer !== null) {
        clearInterval(this.helloRetryTimer);
        this.helloRetryTimer = null;
      }
    } else if (!this.isCurrentlyHost()) {
      // Lobby arrived before host assigned us a seat — send hello straight to the host!
      this.channels?.hello.send(
        { playerId: this.playerId, name: this.playerName },
        incomingLobby.hostPeerId,
      );
    }

    this.emitSnapshot();
  }

  private handleViewSync(data: ViewSyncPayload, peerId: string): void {
    if (this.lobby && peerId !== this.lobby.hostPeerId) {
      // Ignore unauthorized view packets from non-host peers
      return;
    }
    if (data.seq < this.viewSeq && this.lastCheckpoint && data.checkpoint.version < this.lastCheckpoint.version) {
      return;
    }
    this.viewSeq = Math.max(this.viewSeq, data.seq);
    this.view = data.view;
    this.lastCheckpoint = data.checkpoint;
    this.resolvingTrick = data.resolvingTrick;
    this.turnTimerState = data.turnTimer
      ? {
          ...data.turnTimer,
          expiresAtMs: Date.now() + Math.max(0, data.turnTimer.remainingMs),
        }
      : null;
    if (data.notice) {
      this.lastNotice = data.notice;
    }
    this.emitSnapshot();
  }

  private handleHostAnn(data: HostAnnPayload): void {
    if (this.lobby && data.epoch <= this.lobby.epoch) {
      return;
    }
    this.lobby = data.lobby;
    this.lobbyVersion = 1;
    this.emitSnapshot();
  }

  // --- Disconnect & Host Migration (Option 1B) ---

  private handlePeerLeave(peerId: string): void {
    if (!this.lobby || !this.adapter) return;

    const departedSeat = this.findSeatByPeerId(peerId);
    if (departedSeat === null) return;

    const departedOcc = this.lobby.seats[departedSeat];
    const departedName = departedOcc.kind === 'human' ? departedOcc.name : 'שחקן';
    const wasHost = peerId === this.lobby.hostPeerId;

    const seats = [...this.lobby.seats] as [
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
      SeatOccupant,
    ];

    if (wasHost) {
      if (this.lobby.status === 'playing') {
        seats[departedSeat] = { kind: 'bot', name: `${departedName} (בוט)` };
      } else {
        seats[departedSeat] = { kind: 'empty' };
      }
    } else if (departedOcc.kind === 'human') {
      seats[departedSeat] = { ...departedOcc, connected: false };
    }

    this.lobby = {
      ...this.lobby,
      seats,
      readyForNextRound: this.lobby.readyForNextRound.filter((s) => s !== departedSeat),
    };

    if (!wasHost) {
      if (this.isCurrentlyHost()) {
        this.broadcastLobby();
        this.lastNotice = `${departedName} התנתק מהחדר`;
        if (this.lobby.status === 'playing') {
          this.maybeAdvanceAfterReady();
        }
      }
      this.emitSnapshot();
      return;
    }

    // Deterministic Host Migration: lowest connected human seat takes over
    const nextHostSeat = SEATS.find((s) => {
      const occ = seats[s];
      return occ.kind === 'human' && occ.connected && occ.peerId !== peerId;
    });

    if (nextHostSeat === undefined) {
      this.emitSnapshot();
      return;
    }

    const mySeat = this.getMySeat();
    if (mySeat !== nextHostSeat) {
      // Wait for the newly elected host's `hostAnn`
      this.emitSnapshot();
      return;
    }

    const nextEpoch = this.lobby.epoch + 1;
    const myOcc = seats[mySeat];
    const myName = myOcc.kind === 'human' ? myOcc.name : this.playerName;

    this.lobby = {
      ...this.lobby,
      hostSeat: mySeat,
      hostPeerId: this.adapter.selfId,
      epoch: nextEpoch,
      readyForNextRound: [],
    };
    this.lobbyVersion = 1;

    this.channels?.hostAnn.send({
      hostSeat: mySeat,
      hostPeerId: this.adapter.selfId,
      epoch: nextEpoch,
      lobby: this.lobby,
    });

    if (this.lobby.status === 'playing' && this.lastCheckpoint) {
      this.clearTimers();
      this.resolvingTrick = null;
      this.gameState = createGameFromCheckpoint(
        this.lastCheckpoint,
        this.seedProvider(),
      );
      const notice =
        this.lastCheckpoint.phase === 'bidding_opening'
          ? `המארח התנתק — ${myName} קיבל את האירוח והסיבוב חולק מחדש!`
          : `המארח התנתק — ${myName} קיבל את האירוח!`;
      this.syncTurnTimer(this.viewSeq + 1);
      this.broadcastViews(notice);
      this.scheduleBotIfNeeded();
    } else {
      this.lastNotice = `המארח התנתק — ${myName} קיבל את האירוח!`;
      this.emitSnapshot();
    }
  }
}
