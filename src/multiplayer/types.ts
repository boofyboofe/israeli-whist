import type {
  CompletedTrick,
  GameAction,
  GameSettings,
  MatchCheckpoint,
  PlayerView,
  Seat,
} from '../engine';
import type { AiDifficultySelection } from '../ai';

export type SeatOccupant =
  | {
      readonly kind: 'human';
      readonly peerId: string;
      readonly playerId: string;
      readonly name: string;
      readonly connected: boolean;
    }
  | {
      readonly kind: 'bot';
      readonly name: string;
    }
  | {
      readonly kind: 'empty';
    };

export interface TurnTimerState {
  readonly totalSeconds: number;
  readonly remainingMs: number;
  readonly seat: Seat | null; // null during simultaneous Frisch passing
  readonly expiresAtMs: number;
}

export interface LobbyState {
  readonly roomCode: string;
  readonly hostSeat: Seat;
  readonly hostPeerId: string;
  readonly epoch: number;
  readonly status: 'lobby' | 'playing';
  readonly settings: GameSettings;
  readonly aiDifficulty: AiDifficultySelection;
  readonly turnTimerSeconds: number | null;
  readonly seats: readonly [SeatOccupant, SeatOccupant, SeatOccupant, SeatOccupant];
  readonly readyForNextRound: readonly Seat[];
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface MultiplayerRoomSnapshot {
  readonly connectionStatus: ConnectionStatus;
  readonly connectedPeerCount: number;
  readonly roomCode: string;
  readonly myPeerId: string;
  readonly myPlayerId: string;
  readonly mySeat: Seat | null;
  readonly isHost: boolean;
  readonly lobby: LobbyState | null;
  readonly view: PlayerView | null;
  readonly resolvingTrick: CompletedTrick | null;
  readonly turnTimer: TurnTimerState | null;
  readonly lastNotice: string | null;
  readonly error: string | null;
}

// Wire payloads (strictly plain JSON objects)

export interface HelloPayload {
  readonly playerId: string;
  readonly name: string;
}

export interface LobbySyncPayload {
  readonly lobby: LobbyState;
  readonly version: number;
}

export type SeatReqPayload =
  | { readonly type: 'claim_seat'; readonly seat: Seat }
  | { readonly type: 'toggle_bot'; readonly seat: Seat }
  | { readonly type: 'update_settings'; readonly settings: GameSettings }
  | { readonly type: 'update_difficulty'; readonly difficulty: AiDifficultySelection }
  | { readonly type: 'update_turn_timer'; readonly turnTimerSeconds: number | null }
  | { readonly type: 'set_name'; readonly name: string }
  | { readonly type: 'start_game' }
  | { readonly type: 'play_again' };

export interface ViewSyncPayload {
  readonly view: PlayerView;
  readonly checkpoint: MatchCheckpoint;
  readonly seq: number;
  readonly resolvingTrick: CompletedTrick | null;
  readonly turnTimer: TurnTimerState | null;
  readonly notice?: string;
}

export interface ActionPayload {
  readonly action: GameAction;
  readonly seq: number;
}

export interface ReadyPayload {
  readonly roundNumber: number;
}

export interface HostAnnPayload {
  readonly hostSeat: Seat;
  readonly hostPeerId: string;
  readonly epoch: number;
  readonly lobby: LobbyState;
}

export interface NoticePayload {
  readonly message: string;
  readonly isError?: boolean;
}
