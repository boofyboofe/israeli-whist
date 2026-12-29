import mqtt, { type MqttClient } from 'mqtt';
import { joinRoom, type JsonValue } from 'trystero';

export const TRYSTERO_APP_ID = 'israeli-whist-p2p-v1';
export const MQTT_TOPIC_PREFIX = 'israeli-whist/p2p/v1';
export const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
] as const;

export interface DataChannelHandle<T> {
  send: (data: T, targetPeerId?: string) => void;
  onReceive: (cb: (data: T, peerId: string) => void) => void;
}

export interface P2PRoomAdapter {
  readonly selfId: string;
  onReady(cb: (peerId: string) => void): void;
  onPeerJoin(cb: (peerId: string) => void): void;
  onPeerLeave(cb: (peerId: string) => void): void;
  onError?(cb: (message: string) => void): void;
  makeChannel<T>(name: string): DataChannelHandle<T>;
  leave(): void;
}

export type P2PAdapterFactory = (roomCode: string) => P2PRoomAdapter;

function formatTrysteroError(code: string, message: string): string {
  switch (code) {
    case 'identity-failed':
      return 'שגיאת אבטחה בחיבור P2P (וודא שהאתר נטען ב-HTTPS או localhost).';
    case 'relay-failed':
      return 'לא ניתן להתחבר לשרת הסיגנלינג (Nostr relay). בדוק חיבור לאינטרנט או נסה שוב.';
    case 'peer-connect-failed':
      return 'החיבור הישיר (WebRTC) לשחקן אחר נכשל (ייתכן חסימת רשת / Firewall).';
    default:
      return message || `שגיאת חיבור (${code})`;
  }
}

/**
 * Real WebRTC P2P adapter backed by Trystero v0.27 (Nostr relay signaling).
 * NOTE: Channel names should stay short (<= 12 ASCII bytes).
 */
export function createTrysteroAdapter(roomCode: string): P2PRoomAdapter {
  let resolvedSelfId = '';
  const readyCallbacks: Array<(peerId: string) => void> = [];
  const errorCallbacks: Array<(message: string) => void> = [];
  const pendingErrors: string[] = [];
  let left = false;

  const emitError = (msg: string) => {
    if (left) return;
    if (errorCallbacks.length === 0) {
      pendingErrors.push(msg);
      return;
    }
    for (const cb of errorCallbacks) cb(msg);
  };

  if (typeof crypto === 'undefined' || !crypto.subtle) {
    const msg =
      'החיבור דורש HTTPS או localhost (WebCrypto לא זמין בדפדפן בכתובת זו).';
    console.warn('[Trystero]', msg);
    emitError(msg);
  }

  const room = joinRoom(
    {
      appId: TRYSTERO_APP_ID,
      identity: 'none',
      trickleIce: false,
    },
    roomCode,
  );

  room.onError((err) => {
    console.warn('[Trystero room error]', err.code, err.message);
    emitError(formatTrysteroError(err.code, err.message));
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
      emitError('שגיאה בזיהוי הדפדפן לחיבור P2P (וודא HTTPS או localhost).');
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
    onError(cb) {
      errorCallbacks.push(cb);
      if (pendingErrors.length > 0) {
        const queued = pendingErrors.splice(0, pendingErrors.length);
        for (const msg of queued) cb(msg);
      }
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
      errorCallbacks.length = 0;
      pendingErrors.length = 0;
      void room.leave();
    },
  };
}

function generatePeerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `p_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

interface MqttEnvelope {
  readonly from: string;
  readonly data: unknown;
}

interface MqttPresencePayload {
  readonly peerId: string;
  readonly isReply?: boolean;
}

/**
 * Free, zero-server, zero-account WSS MQTT relay adapter implementing P2PRoomAdapter.
 * Works through Symmetric NAT, corporate firewalls, mobile networks, and same-machine tabs
 * without requiring TURN servers or WebCrypto/HTTPS.
 */
export function createMqttRelayAdapter(roomCode: string): P2PRoomAdapter {
  const selfId = generatePeerId();
  const prefix = `${MQTT_TOPIC_PREFIX}/${roomCode}`;
  const sysJoinTopic = `${prefix}/sys/join`;
  const sysLeaveTopic = `${prefix}/sys/leave`;
  const sysWildcard = `${prefix}/sys/+`;
  const broadcastWildcard = `${prefix}/b/+`;
  const unicastPrefix = `${prefix}/u/${selfId}/`;
  const unicastWildcard = `${unicastPrefix}+`;

  const readyCallbacks: Array<(peerId: string) => void> = [];
  const joinCallbacks: Array<(peerId: string) => void> = [];
  const leaveCallbacks: Array<(peerId: string) => void> = [];
  const errorCallbacks: Array<(message: string) => void> = [];
  const channelListeners = new Map<string, Array<(data: unknown, peerId: string) => void>>();

  const knownPeers = new Set<string>();
  const lastSeen = new Map<string, number>();
  const pendingPublishes: Array<{ topic: string; payload: string }> = [];

  let client: MqttClient | null = null;
  let connected = false;
  let left = false;
  let brokerIndex = 0;
  let connectTimeout: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;

  const emitError = (msg: string) => {
    if (left) return;
    for (const cb of errorCallbacks) cb(msg);
  };

  const emitPeerJoin = (peerId: string) => {
    if (left || peerId === selfId) return;
    lastSeen.set(peerId, Date.now());
    if (knownPeers.has(peerId)) return;
    knownPeers.add(peerId);
    for (const cb of joinCallbacks) cb(peerId);
  };

  const emitPeerLeave = (peerId: string) => {
    if (left || !knownPeers.has(peerId)) return;
    knownPeers.delete(peerId);
    lastSeen.delete(peerId);
    for (const cb of leaveCallbacks) cb(peerId);
  };

  const publishRaw = (topic: string, payload: string) => {
    if (left) return;
    if (client && connected) {
      client.publish(topic, payload, { qos: 0, retain: false });
    } else {
      if (pendingPublishes.length >= 64) {
        pendingPublishes.shift();
      }
      pendingPublishes.push({ topic, payload });
    }
  };

  const publishJoin = (isReply: boolean) => {
    const payload: MqttPresencePayload = { peerId: selfId, isReply };
    publishRaw(sysJoinTopic, JSON.stringify(payload));
  };

  const clearTimers = () => {
    if (connectTimeout !== null) {
      clearTimeout(connectTimeout);
      connectTimeout = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (sweepTimer !== null) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  };

  const handleMessage = (topic: string, rawPayload: Uint8Array) => {
    if (left) return;
    let text: string;
    try {
      text =
        typeof rawPayload === 'string'
          ? rawPayload
          : new TextDecoder().decode(rawPayload);
    } catch {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }

    if (topic === sysJoinTopic) {
      const msg = parsed as MqttPresencePayload;
      if (!msg || typeof msg.peerId !== 'string' || msg.peerId === selfId) return;
      const isNew = !knownPeers.has(msg.peerId);
      emitPeerJoin(msg.peerId);
      if (isNew || !msg.isReply) {
        // Reply with isReply=true so peers discover each other without ping-pong loops
        publishJoin(true);
      }
      return;
    }

    if (topic === sysLeaveTopic) {
      const msg = parsed as MqttPresencePayload;
      if (!msg || typeof msg.peerId !== 'string' || msg.peerId === selfId) return;
      emitPeerLeave(msg.peerId);
      return;
    }

    let channelName: string | null = null;
    const broadcastPrefix = `${prefix}/b/`;
    if (topic.startsWith(broadcastPrefix)) {
      channelName = topic.slice(broadcastPrefix.length);
    } else if (topic.startsWith(unicastPrefix)) {
      channelName = topic.slice(unicastPrefix.length);
    }
    if (!channelName) return;

    const env = parsed as MqttEnvelope;
    if (!env || typeof env.from !== 'string' || env.from === selfId) return;

    // Ensure sender is marked connected even if a packet arrives before sys/join
    emitPeerJoin(env.from);

    const listeners = channelListeners.get(channelName);
    if (!listeners || listeners.length === 0) return;
    for (const cb of listeners) {
      cb(env.data, env.from);
    }
  };

  const connectBroker = (index: number) => {
    if (left) return;
    const url = MQTT_BROKERS[index];
    brokerIndex = index;

    if (client) {
      try {
        client.end(true);
      } catch {
        // ignore
      }
      client = null;
    }

    if (connectTimeout !== null) {
      clearTimeout(connectTimeout);
      connectTimeout = null;
    }

    const willPayload = JSON.stringify({ peerId: selfId } satisfies MqttPresencePayload);
    const nextClient = mqtt.connect(url, {
      clientId: `iw_${selfId}_${Math.floor(Math.random() * 10000)}`,
      clean: true,
      connectTimeout: 4500,
      reconnectPeriod: 2500,
      keepalive: 20,
      will: {
        topic: sysLeaveTopic,
        payload: willPayload,
        qos: 0,
        retain: false,
      },
    });
    client = nextClient;

    let didConnectOnce = false;

    const tryFallback = () => {
      if (left || client !== nextClient || didConnectOnce) return;
      if (connectTimeout !== null) {
        clearTimeout(connectTimeout);
        connectTimeout = null;
      }
      if (brokerIndex + 1 < MQTT_BROKERS.length) {
        console.warn(`[MQTT] Broker ${url} failed, trying fallback...`);
        connectBroker(brokerIndex + 1);
      } else {
        emitError('לא ניתן להתחבר לשרת התקשורת. בדוק חיבור לאינטרנט ונסה שוב.');
      }
    };

    connectTimeout = setTimeout(() => {
      tryFallback();
    }, 4500);

    nextClient.on('connect', () => {
      if (left || client !== nextClient) return;
      didConnectOnce = true;
      connected = true;
      if (connectTimeout !== null) {
        clearTimeout(connectTimeout);
        connectTimeout = null;
      }

      nextClient.subscribe([sysWildcard, broadcastWildcard, unicastWildcard], (err) => {
        if (err || left || client !== nextClient) return;

        // Announce presence and flush any messages queued before connect
        publishJoin(false);
        const queued = pendingPublishes.splice(0, pendingPublishes.length);
        for (const item of queued) {
          nextClient.publish(item.topic, item.payload, { qos: 0, retain: false });
        }
      });

      if (heartbeatTimer === null) {
        heartbeatTimer = setInterval(() => {
          publishJoin(true);
        }, 6000);
      }

      if (sweepTimer === null) {
        sweepTimer = setInterval(() => {
          const now = Date.now();
          for (const peerId of Array.from(knownPeers)) {
            const seen = lastSeen.get(peerId) ?? 0;
            if (now - seen > 18000) {
              emitPeerLeave(peerId);
            }
          }
        }, 4000);
      }

      for (const cb of readyCallbacks.splice(0, readyCallbacks.length)) {
        cb(selfId);
      }
    });

    nextClient.on('message', (topic, payload) => {
      if (client !== nextClient) return;
      handleMessage(topic, payload);
    });

    nextClient.on('offline', () => {
      if (client !== nextClient) return;
      connected = false;
    });

    nextClient.on('close', () => {
      if (client !== nextClient) return;
      connected = false;
    });

    nextClient.on('error', (err) => {
      if (left || client !== nextClient) return;
      console.warn(`[MQTT error on ${url}]`, err?.message ?? err);
      if (!didConnectOnce) {
        tryFallback();
      }
    });
  };

  const handleBeforeUnload = () => {
    if (left || !client || !connected) return;
    try {
      const payload = JSON.stringify({ peerId: selfId } satisfies MqttPresencePayload);
      client.publish(sysLeaveTopic, payload, { qos: 0, retain: false });
    } catch {
      // ignore
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', handleBeforeUnload);
  }

  connectBroker(0);

  return {
    selfId,
    onReady(cb) {
      cb(selfId);
    },
    onPeerJoin(cb) {
      joinCallbacks.push(cb);
    },
    onPeerLeave(cb) {
      leaveCallbacks.push(cb);
    },
    onError(cb) {
      errorCallbacks.push(cb);
    },
    makeChannel<T>(name: string): DataChannelHandle<T> {
      return {
        send(data: T, targetPeerId?: string) {
          if (left) return;
          const topic =
            targetPeerId !== undefined
              ? `${prefix}/u/${targetPeerId}/${name}`
              : `${prefix}/b/${name}`;
          const env: MqttEnvelope = { from: selfId, data };
          publishRaw(topic, JSON.stringify(env));
        },
        onReceive(cb) {
          let list = channelListeners.get(name);
          if (!list) {
            list = [];
            channelListeners.set(name, list);
          }
          list.push(cb as (data: unknown, peerId: string) => void);
        },
      };
    },
    leave() {
      if (left) return;
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', handleBeforeUnload);
      }
      if (client && connected) {
        try {
          const payload = JSON.stringify({ peerId: selfId } satisfies MqttPresencePayload);
          client.publish(sysLeaveTopic, payload, { qos: 0, retain: false });
        } catch {
          // ignore
        }
      }
      left = true;
      connected = false;
      clearTimers();
      knownPeers.clear();
      lastSeen.clear();
      pendingPublishes.length = 0;
      readyCallbacks.length = 0;
      joinCallbacks.length = 0;
      leaveCallbacks.length = 0;
      errorCallbacks.length = 0;
      channelListeners.clear();
      if (client) {
        try {
          client.end(true);
        } catch {
          // ignore
        }
        client = null;
      }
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
