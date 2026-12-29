import { joinRoom, type JsonValue } from 'trystero';

export const TRYSTERO_APP_ID = 'israeli-whist-p2p-v1';

export interface DataChannelHandle<T> {
  send: (data: T, targetPeerId?: string) => void;
  onReceive: (cb: (data: T, peerId: string) => void) => void;
}

export interface P2PRoomAdapter {
  readonly selfId: string;
  onReady(cb: (peerId: string) => void): void;
  onPeerJoin(cb: (peerId: string) => void): void;
  onPeerLeave(cb: (peerId: string) => void): void;
  makeChannel<T>(name: string): DataChannelHandle<T>;
  leave(): void;
}

export type P2PAdapterFactory = (roomCode: string) => P2PRoomAdapter;

/**
 * Real WebRTC P2P adapter backed by Trystero v0.27 (Nostr relay signaling).
 * NOTE: Channel names should stay short (<= 12 ASCII bytes).
 */
export function createTrysteroAdapter(roomCode: string): P2PRoomAdapter {
  const room = joinRoom({ appId: TRYSTERO_APP_ID }, roomCode);
  let resolvedSelfId = '';
  const readyCallbacks: Array<(peerId: string) => void> = [];
  let left = false;

  room.onError((err) => {
    console.warn('[Trystero room error]', err.code, err.message);
  });

  room
    .getSelf()
    .then((info) => {
      if (left) return;
      resolvedSelfId = info.peerId;
      for (const cb of readyCallbacks) cb(resolvedSelfId);
      readyCallbacks.length = 0;
    })
    .catch((err) => {
      console.warn('[Trystero getSelf failed]', err);
    });

  return {
    get selfId() {
      return resolvedSelfId;
    },
    onReady(cb) {
      if (resolvedSelfId) {
        cb(resolvedSelfId);
      } else {
        readyCallbacks.push(cb);
      }
    },
    onPeerJoin(cb) {
      room.onPeerJoin(({ peerId }) => cb(peerId));
    },
    onPeerLeave(cb) {
      room.onPeerLeave(({ peerId }) => cb(peerId));
    },
    makeChannel<T>(name: string): DataChannelHandle<T> {
      const action = room.makeAction<JsonValue>(name);
      return {
        send(data: T, targetPeerId?: string) {
          const payload = data as unknown as JsonValue;
          if (targetPeerId !== undefined) {
            void action.send(payload, { target: targetPeerId }).catch(() => {
              // Ignore transient send errors (e.g. peer disconnecting)
            });
          } else {
            void action.send(payload).catch(() => {
              // Ignore transient send errors
            });
          }
        },
        onReceive(cb) {
          action.onMessage((data, ctx) => {
            cb(data as T, ctx.peerId);
          });
        },
      };
    },
    leave() {
      if (left) return;
      left = true;
      readyCallbacks.length = 0;
      void room.leave();
    },
  };
}

interface MemoryPeerEntry {
  readonly id: string;
  readonly joinListeners: Array<(peerId: string) => void>;
  readonly leaveListeners: Array<(peerId: string) => void>;
  readonly channelListeners: Map<string, Array<(data: unknown, peerId: string) => void>>;
}

export interface InMemoryMesh {
  join(roomCode: string, peerId?: string): P2PRoomAdapter;
  getPeers(roomCode: string): string[];
}

export interface RecordedSend {
  readonly roomCode: string;
  readonly channel: string;
  readonly fromPeerId: string;
  readonly targetPeerId: string | undefined;
  readonly data: unknown;
}

export interface InMemoryMeshOptions {
  /** Optional spy invoked for every channel send before delivery. */
  onSend?: (record: RecordedSend) => void;
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Deterministic in-memory P2P mesh for unit & integration testing without network access.
 */
export function createInMemoryMesh(options: InMemoryMeshOptions = {}): InMemoryMesh {
  const rooms = new Map<string, Map<string, MemoryPeerEntry>>();
  let counter = 0;

  return {
    getPeers(roomCode: string): string[] {
      const room = rooms.get(roomCode);
      return room ? Array.from(room.keys()) : [];
    },

    join(roomCode: string, peerId?: string): P2PRoomAdapter {
      const id = peerId ?? `peer-${++counter}`;
      let room = rooms.get(roomCode);
      if (!room) {
        room = new Map();
        rooms.set(roomCode, room);
      }

      const entry: MemoryPeerEntry = {
        id,
        joinListeners: [],
        leaveListeners: [],
        channelListeners: new Map(),
      };

      const existingPeers = Array.from(room.values());
      room.set(id, entry);

      let left = false;

      // Defer peer-join callbacks to a microtask so callers finish registering listeners first
      queueMicrotask(() => {
        if (left) return;
        for (const other of existingPeers) {
          if (room?.has(other.id)) {
            for (const cb of entry.joinListeners) cb(other.id);
            for (const cb of other.joinListeners) cb(id);
          }
        }
      });

      return {
        selfId: id,
        onReady(cb) {
          cb(id);
        },
        onPeerJoin(cb) {
          entry.joinListeners.push(cb);
        },
        onPeerLeave(cb) {
          entry.leaveListeners.push(cb);
        },
        makeChannel<T>(name: string): DataChannelHandle<T> {
          if (name.length > 12) {
            throw new Error(`Channel name "${name}" exceeds Trystero 12-byte limit`);
          }
          return {
            send(data: T, targetPeerId?: string) {
              if (left) return;
              const currentRoom = rooms.get(roomCode);
              if (!currentRoom) return;

              options.onSend?.({
                roomCode,
                channel: name,
                fromPeerId: id,
                targetPeerId,
                data: deepClone(data),
              });

              const deliver = (target: MemoryPeerEntry) => {
                const listeners = target.channelListeners.get(name);
                if (!listeners || listeners.length === 0) return;
                const payload = deepClone(data);
                queueMicrotask(() => {
                  if (!rooms.get(roomCode)?.has(target.id)) return;
                  for (const listener of listeners) {
                    listener(payload, id);
                  }
                });
              };

              if (targetPeerId !== undefined) {
                const target = currentRoom.get(targetPeerId);
                if (target) deliver(target);
              } else {
                for (const [otherId, target] of currentRoom.entries()) {
                  if (otherId !== id) {
                    deliver(target);
                  }
                }
              }
            },
            onReceive(cb) {
              let list = entry.channelListeners.get(name);
              if (!list) {
                list = [];
                entry.channelListeners.set(name, list);
              }
              list.push(cb as (data: unknown, peerId: string) => void);
            },
          };
        },
        leave() {
          if (left) return;
          left = true;
          const currentRoom = rooms.get(roomCode);
          if (!currentRoom) return;
          currentRoom.delete(id);
          for (const other of currentRoom.values()) {
            for (const cb of other.leaveListeners) {
              cb(id);
            }
          }
          if (currentRoom.size === 0) {
            rooms.delete(roomCode);
          }
        },
      };
    },
  };
}
