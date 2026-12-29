import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  getLegalBidActions,
  getLegalCards,
  type Seat,
} from '../../src/engine';
import {
  MultiplayerRoomManager,
  createInMemoryMesh,
  type MultiplayerRoomSnapshot,
  type RecordedSend,
  type ViewSyncPayload,
} from '../../src/multiplayer';

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

interface TestPeer {
  readonly manager: MultiplayerRoomManager;
  readonly peerId: string;
  getSnapshot: () => MultiplayerRoomSnapshot;
  leave: () => void;
}

function createPeer(
  mesh: ReturnType<typeof createInMemoryMesh>,
  playerId: string,
  playerName: string,
  peerId: string,
  options?: { botDelayMs?: number; trickPauseMs?: number; seed?: number },
): TestPeer {
  let latest: MultiplayerRoomSnapshot | null = null;
  let leaveFn: (() => void) | null = null;

  const manager = new MultiplayerRoomManager({
    adapterFactory: (code) => {
      const adapter = mesh.join(code, peerId);
      leaveFn = () => adapter.leave();
      return adapter;
    },
    playerId,
    playerName,
    botDelayMs: options?.botDelayMs ?? 5,
    trickPauseMs: options?.trickPauseMs ?? 0,
    seedProvider: () => options?.seed,
    onSnapshot: (snap) => {
      latest = snap;
    },
  });

  return {
    manager,
    peerId,
    getSnapshot: () => latest ?? manager.getSnapshot(),
    leave: () => leaveFn?.(),
  };
}

function pickLegalActionForPeer(snap: MultiplayerRoomSnapshot) {
  const view = snap.view!;
  if (view.phase === 'frisch_passing' && !view.hasCommittedFrisch[view.mySeat]) {
    return {
      type: 'commitFrischPass' as const,
      seat: view.mySeat,
      cards: [view.myHand[0], view.myHand[1], view.myHand[2]] as const,
    };
  }
  if (view.phase === 'bidding_opening' && view.currentTurn === view.mySeat) {
    return {
      type: 'openBid' as const,
      seat: view.mySeat,
      tricks: view.minBid,
      trump: 'spades' as const,
    };
  }
  if (view.phase === 'bidding_contract' && view.currentTurn === view.mySeat) {
    const legal = getLegalBidActions(view, view.mySeat);
    return legal.find((a) => a.type === 'keepTrump') ?? legal[0];
  }
  if (view.phase === 'trick_play' && view.currentTurn === view.mySeat) {
    const lead =
      view.currentTrick.length > 0 ? view.currentTrick[0].card.suit : null;
    const legal = getLegalCards(view.myHand, lead);
    return {
      type: 'playCard' as const,
      seat: view.mySeat,
      card: legal[0],
    };
  }
  return null;
}

describe('MultiplayerRoomManager (P2P Option 1B)', () => {
  it('strictly isolates PlayerView per peer and never broadcasts views or leaks secrets', async () => {
    const sent: RecordedSend[] = [];
    const mesh = createInMemoryMesh({ onSend: (rec) => sent.push(rec) });

    const p0 = createPeer(mesh, 'id-0', 'Alice', 'peer-0', { seed: 42 });
    const p1 = createPeer(mesh, 'id-1', 'Bob', 'peer-1');
    const p2 = createPeer(mesh, 'id-2', 'Carol', 'peer-2');
    const p3 = createPeer(mesh, 'id-3', 'Dave', 'peer-3');

    const code = p0.manager.createRoom('TEST1', { ...DEFAULT_SETTINGS, targetRounds: 3 });
    p1.manager.joinRoom(code);
    p2.manager.joinRoom(code);
    p3.manager.joinRoom(code);
    await flushMicrotasks(20);

    expect(p0.getSnapshot().lobby?.seats.filter((s) => s.kind === 'human')).toHaveLength(4);

    p0.manager.startGame();
    await flushMicrotasks(20);

    const peers = [p0, p1, p2, p3];
    const allCardIds = new Set<string>();
    const handsBySeat = new Map<Seat, Set<string>>();

    for (const p of peers) {
      const snap = p.getSnapshot();
      expect(snap.view).not.toBeNull();
      expect(snap.view!.myHand).toHaveLength(13);
      expect('hands' in (snap.view as unknown as Record<string, unknown>)).toBe(false);
      expect('seed' in (snap.view as unknown as Record<string, unknown>)).toBe(false);
      expect('rngState' in (snap.view as unknown as Record<string, unknown>)).toBe(false);

      const ids = new Set(snap.view!.myHand.map((c) => c.id));
      handsBySeat.set(snap.view!.mySeat, ids);
      for (const id of ids) allCardIds.add(id);
    }

    expect(allCardIds.size).toBe(52);

    // Every single `view` send must have an explicit targetPeerId matching its payload's mySeat
    const viewSends = sent.filter((s) => s.channel === 'view');
    expect(viewSends.length).toBeGreaterThanOrEqual(3);
    for (const rec of viewSends) {
      expect(rec.targetPeerId).toBeDefined();
      const payload = rec.data as ViewSyncPayload;
      const targetSeat = payload.view.mySeat;
      expect('hands' in (payload.view as unknown as Record<string, unknown>)).toBe(false);
      expect('hands' in (payload.checkpoint as unknown as Record<string, unknown>)).toBe(false);
      expect('seed' in (payload.checkpoint as unknown as Record<string, unknown>)).toBe(false);

      const recipientHand = handsBySeat.get(targetSeat)!;
      for (const c of payload.view.myHand) {
        expect(recipientHand.has(c.id)).toBe(true);
      }
      for (const [otherSeat, otherHand] of handsBySeat.entries()) {
        if (otherSeat === targetSeat) continue;
        for (const c of payload.view.myHand) {
          expect(otherHand.has(c.id)).toBe(false);
        }
      }
    }
  });

  it('rejects spoofed actions where a guest attempts to act for another seat', async () => {
    const mesh = createInMemoryMesh();
    const p0 = createPeer(mesh, 'id-0', 'Host', 'peer-0', { seed: 10 });
    const p1 = createPeer(mesh, 'id-1', 'Guest', 'peer-1');

    const code = p0.manager.createRoom('SP00F');
    p1.manager.joinRoom(code);
    await flushMicrotasks(20);

    p0.manager.startGame();
    await flushMicrotasks(20);

    const hostSeat = p0.getSnapshot().mySeat!;
    const guestSeat = p1.getSnapshot().mySeat!;
    expect(hostSeat).not.toBe(guestSeat);

    const beforeHistoryLen = p0.getSnapshot().view!.biddingHistory.length;
    // Guest pretends to act for seat 0 (or whichever seat is NOT guestSeat)
    p1.manager.dispatchAction({
      type: 'openBid',
      seat: hostSeat,
      tricks: 7,
      trump: 'NT',
    });
    await flushMicrotasks(20);

    expect(p0.getSnapshot().view!.biddingHistory.length).toBe(beforeHistoryLen);
  });

  it('plays a full round with 2 humans and 2 auto-filled bots through round_scoring and advanceRound', async () => {
    const mesh = createInMemoryMesh();
    const p0 = createPeer(mesh, 'id-0', 'Host', 'peer-0', {
      seed: 101,
      botDelayMs: 5,
      trickPauseMs: 0,
    });
    const p1 = createPeer(mesh, 'id-1', 'Guest', 'peer-1', {
      botDelayMs: 5,
      trickPauseMs: 0,
    });

    const code = p0.manager.createRoom('BOTS1', { ...DEFAULT_SETTINGS, targetRounds: 3 });
    p1.manager.joinRoom(code);
    await flushMicrotasks(20);

    p0.manager.startGame();
    await flushMicrotasks(20);

    // 2 humans + 2 bots
    expect(p0.getSnapshot().lobby?.seats.filter((s) => s.kind === 'bot')).toHaveLength(2);

    // Drive human actions whenever it is p0's or p1's turn until round_scoring
    const deadline = Date.now() + 8000;
    while (p0.getSnapshot().view?.phase !== 'round_scoring') {
      if (Date.now() > deadline) {
        throw new Error(`Round did not finish in time; phase=${p0.getSnapshot().view?.phase}`);
      }
      for (const p of [p0, p1]) {
        const snap = p.getSnapshot();
        if (snap.view) {
          const act = pickLegalActionForPeer(snap);
          if (act) {
            p.manager.dispatchAction(act);
          }
        }
      }
      await new Promise((r) => setTimeout(r, 12));
    }

    await waitFor(() => p1.getSnapshot().view?.phase === 'round_scoring');
    expect(p0.getSnapshot().view!.scores).toEqual(p1.getSnapshot().view!.scores);
    expect(p0.getSnapshot().view!.completedRounds).toBe(1);

    // Both humans must mark ready to advance to round 2
    p0.manager.markReadyForNextRound();
    await flushMicrotasks(15);
    expect(p0.getSnapshot().view!.phase).toBe('round_scoring');

    p1.manager.markReadyForNextRound();
    await waitFor(
      () =>
        p0.getSnapshot().view?.phase === 'bidding_opening' &&
        p1.getSnapshot().view?.phase === 'bidding_opening',
    );
    expect(p0.getSnapshot().view!.roundNumber).toBe(2);
    expect(p1.getSnapshot().view!.roundNumber).toBe(2);
  }, 15000);

  it('performs Option 1B host migration mid-round: next lowest seat takes over and redeals with preserved scores', async () => {
    const mesh = createInMemoryMesh();
    const p0 = createPeer(mesh, 'id-0', 'Alice', 'peer-0', {
      seed: 202,
      botDelayMs: 5,
      trickPauseMs: 0,
    });
    const p1 = createPeer(mesh, 'id-1', 'Bob', 'peer-1', {
      seed: 303,
      botDelayMs: 5,
      trickPauseMs: 0,
    });
    const p2 = createPeer(mesh, 'id-2', 'Carol', 'peer-2', {
      seed: 404,
      botDelayMs: 5,
      trickPauseMs: 0,
    });

    const code = p0.manager.createRoom('MIGR1', { ...DEFAULT_SETTINGS, targetRounds: 5 });
    p1.manager.joinRoom(code);
    p2.manager.joinRoom(code);
    await flushMicrotasks(20);

    p0.manager.startGame();
    await flushMicrotasks(20);

    // Complete Round 1 cleanly so scores & roundHistory are non-empty
    const deadline = Date.now() + 8000;
    while (p0.getSnapshot().view?.phase !== 'round_scoring') {
      if (Date.now() > deadline) {
        throw new Error('Round 1 did not finish in time');
      }
      for (const p of [p0, p1, p2]) {
        const act = p.getSnapshot().view ? pickLegalActionForPeer(p.getSnapshot()) : null;
        if (act) p.manager.dispatchAction(act);
      }
      await new Promise((r) => setTimeout(r, 12));
    }

    await waitFor(() => p1.getSnapshot().view?.phase === 'round_scoring');
    const savedScores = [...p0.getSnapshot().view!.scores];
    const savedRoundHistoryLen = p0.getSnapshot().view!.roundHistory.length;
    expect(savedRoundHistoryLen).toBe(1);

    // Advance to Round 2
    p0.manager.markReadyForNextRound();
    p1.manager.markReadyForNextRound();
    p2.manager.markReadyForNextRound();
    await waitFor(() => p1.getSnapshot().view?.roundNumber === 2);

    const p1OldHand = p1.getSnapshot().view!.myHand.map((c) => c.id);

    // Disconnect Host (p0) mid-round!
    p0.manager.leave();
    await flushMicrotasks(30);

    // Seat 1 (p1) must become the new Host, Seat 0 becomes a bot, and Round 2 is redealt
    expect(p1.getSnapshot().isHost).toBe(true);
    expect(p2.getSnapshot().isHost).toBe(false);
    expect(p2.getSnapshot().lobby?.hostPeerId).toBe('peer-1');
    expect(p1.getSnapshot().lobby?.seats[0].kind).toBe('bot');
    expect(p1.getSnapshot().view!.phase).toBe('bidding_opening');
    expect(p1.getSnapshot().view!.roundNumber).toBe(2);
    expect(p1.getSnapshot().view!.completedRounds).toBe(1);
    expect(p1.getSnapshot().view!.scores).toEqual(savedScores);
    expect(p1.getSnapshot().view!.roundHistory).toHaveLength(savedRoundHistoryLen);
    expect(p1.getSnapshot().lastNotice).toContain('קיבל את האירוח');
    expect(p2.getSnapshot().lastNotice).toContain('קיבל את האירוח');

    // Fresh hands were dealt
    const p1NewHand = p1.getSnapshot().view!.myHand.map((c) => c.id);
    expect(p1NewHand).toHaveLength(13);
    expect(p1NewHand).not.toEqual(p1OldHand);
  }, 15000);

  it('preserves round_scoring cleanly when host leaves between rounds', async () => {
    const mesh = createInMemoryMesh();
    const p0 = createPeer(mesh, 'id-0', 'Alice', 'peer-0', {
      seed: 505,
      botDelayMs: 5,
      trickPauseMs: 0,
    });
    const p1 = createPeer(mesh, 'id-1', 'Bob', 'peer-1', {
      seed: 606,
      botDelayMs: 5,
      trickPauseMs: 0,
    });

    const code = p0.manager.createRoom('MIGR2', { ...DEFAULT_SETTINGS, targetRounds: 5 });
    p1.manager.joinRoom(code);
    await flushMicrotasks(20);

    p0.manager.startGame();
    await flushMicrotasks(20);

    const deadline = Date.now() + 8000;
    while (p0.getSnapshot().view?.phase !== 'round_scoring') {
      if (Date.now() > deadline) {
        throw new Error('Round 1 did not finish in time');
      }
      for (const p of [p0, p1]) {
        const act = p.getSnapshot().view ? pickLegalActionForPeer(p.getSnapshot()) : null;
        if (act) p.manager.dispatchAction(act);
      }
      await new Promise((r) => setTimeout(r, 12));
    }

    await waitFor(() => p1.getSnapshot().view?.phase === 'round_scoring');
    const savedScores = [...p1.getSnapshot().view!.scores];

    // Host leaves right in round_scoring
    p0.manager.leave();
    await flushMicrotasks(30);

    expect(p1.getSnapshot().isHost).toBe(true);
    expect(p1.getSnapshot().view!.phase).toBe('round_scoring');
    expect(p1.getSnapshot().view!.scores).toEqual(savedScores);

    // New host can advance cleanly to round 2
    p1.manager.markReadyForNextRound();
    await waitFor(() => p1.getSnapshot().view?.phase === 'bidding_opening');
    expect(p1.getSnapshot().view!.roundNumber).toBe(2);
    expect(p1.getSnapshot().view!.scores).toEqual(savedScores);
  }, 15000);

  it('recovers from real-world WebRTC join race: async host getSelf, dropped initial hello, and early lobby sync', async () => {
    // Custom delayed adapter reproducing the exact Trystero browser race:
    // 1. Host's `onReady` resolves asynchronously (so initial `hostPeerId === ''`).
    // 2. Guest's initial `hello` is dropped (no peer connected yet).
    // 3. Host's `onPeerJoin` delivers `lobby` to Guest BEFORE Guest's `onPeerJoin` fires.
    type Listener<T> = (data: T, peerId: string) => void;
    interface DelayedPeer {
      id: string;
      readyCb: ((id: string) => void) | null;
      joinCb: ((id: string) => void) | null;
      leaveCb: ((id: string) => void) | null;
      channels: Map<string, Listener<unknown>>;
    }
    const peers = new Map<string, DelayedPeer>();
    let allowGuestHello = false;

    const makeAdapter = (id: string, delayReady: boolean) => {
      let resolvedId = delayReady ? '' : id;
      const entry: DelayedPeer = {
        id,
        readyCb: null,
        joinCb: null,
        leaveCb: null,
        channels: new Map(),
      };
      peers.set(id, entry);

      return {
        adapter: {
          get selfId() {
            return resolvedId;
          },
          onReady(cb: (peerId: string) => void) {
            if (resolvedId) cb(resolvedId);
            else entry.readyCb = cb;
          },
          onPeerJoin(cb: (peerId: string) => void) {
            entry.joinCb = cb;
          },
          onPeerLeave(cb: (peerId: string) => void) {
            entry.leaveCb = cb;
          },
          makeChannel<T>(name: string) {
            return {
              send(data: T, targetPeerId?: string) {
                if (id === 'guest-1' && name === 'hello' && !allowGuestHello) {
                  // Dropped before WebRTC handshake finishes!
                  return;
                }
                const payload = structuredClone(data);
                const targets =
                  targetPeerId !== undefined
                    ? [peers.get(targetPeerId)].filter((p): p is DelayedPeer => Boolean(p))
                    : Array.from(peers.values()).filter((p) => p.id !== id);
                queueMicrotask(() => {
                  for (const t of targets) {
                    t.channels.get(name)?.(payload, id);
                  }
                });
              },
              onReceive(cb: Listener<T>) {
                entry.channels.set(name, cb as Listener<unknown>);
              },
            };
          },
          leave() {
            peers.delete(id);
          },
        },
        resolveReady() {
          resolvedId = id;
          entry.readyCb?.(id);
        },
        triggerJoin(otherId: string) {
          entry.joinCb?.(otherId);
        },
      };
    };

    const hostTransport = makeAdapter('host-1', true);
    const guestTransport = makeAdapter('guest-1', true);

    let hostSnap: MultiplayerRoomSnapshot | null = null;
    let guestSnap: MultiplayerRoomSnapshot | null = null;

    const host = new MultiplayerRoomManager({
      adapterFactory: () => hostTransport.adapter,
      playerId: 'h-id',
      playerName: 'Host',
      botDelayMs: 5,
      trickPauseMs: 0,
      seedProvider: () => 777,
      onSnapshot: (s) => {
        hostSnap = s;
      },
    });
    const guest = new MultiplayerRoomManager({
      adapterFactory: () => guestTransport.adapter,
      playerId: 'g-id',
      playerName: 'Guest',
      botDelayMs: 5,
      trickPauseMs: 0,
      onSnapshot: (s) => {
        guestSnap = s;
      },
    });

    host.createRoom('RACE1');
    // Host peerId is still empty until async getSelf resolves!
    expect(hostSnap!.lobby!.hostPeerId).toBe('');

    guest.joinRoom('RACE1');
    await flushMicrotasks(10);
    expect(guestSnap!.lobby).toBeNull();

    // Now transport connects; host resolves selfId, host sees guest BEFORE guest's onPeerJoin
    allowGuestHello = true;
    hostTransport.resolveReady();
    guestTransport.resolveReady();
    await flushMicrotasks(5);
    hostTransport.triggerJoin('guest-1');
    await flushMicrotasks(25);

    // Guest must have received lobby, patched/kept hostPeerId, sent hello, and been seated!
    expect(guestSnap!.lobby?.hostPeerId).toBe('host-1');
    expect(guestSnap!.mySeat).toBe(1);
    expect(hostSnap!.lobby!.seats.filter((s) => s.kind === 'human')).toHaveLength(2);
    expect(hostSnap!.connectedPeerCount).toBe(1);

    // Starting the game sends individualized PlayerViews to both
    host.startGame();
    await flushMicrotasks(20);
    expect(hostSnap!.view?.mySeat).toBe(0);
    expect(guestSnap!.view?.mySeat).toBe(1);
    expect(guestSnap!.view?.myHand).toHaveLength(13);

    host.leave();
    guest.leave();
  });

  it('syncs host-configured turnTimerSeconds and ignores guest mutations', async () => {
    const mesh = createInMemoryMesh();
    const p0 = createPeer(mesh, 'id-0', 'Alice', 'peer-0');
    const p1 = createPeer(mesh, 'id-1', 'Bob', 'peer-1');

    const code = p0.manager.createRoom('TMR01');
    p1.manager.joinRoom(code);
    await flushMicrotasks(20);

    expect(p0.getSnapshot().lobby?.turnTimerSeconds).toBe(30);
    expect(p1.getSnapshot().lobby?.turnTimerSeconds).toBe(30);

    p0.manager.updateTurnTimer(15);
    await flushMicrotasks(10);
    expect(p0.getSnapshot().lobby?.turnTimerSeconds).toBe(15);
    expect(p1.getSnapshot().lobby?.turnTimerSeconds).toBe(15);

    // Guest cannot mutate turnTimerSeconds
    p1.manager.updateTurnTimer(60);
    await flushMicrotasks(10);
    expect(p0.getSnapshot().lobby?.turnTimerSeconds).toBe(15);
    expect(p1.getSnapshot().lobby?.turnTimerSeconds).toBe(15);

    // Setting null disables timer
    p0.manager.updateTurnTimer(null);
    await flushMicrotasks(10);
    expect(p0.getSnapshot().lobby?.turnTimerSeconds).toBeNull();
    expect(p1.getSnapshot().lobby?.turnTimerSeconds).toBeNull();

    p0.manager.leave();
    p1.manager.leave();
  });

  it('auto-plays a legal AI move when turn timer expires and does not fire when disabled', async () => {
    vi.useFakeTimers();
    try {
      const mesh = createInMemoryMesh();
      const p0 = createPeer(mesh, 'id-0', 'Alice', 'peer-0', { seed: 42 });
      const p1 = createPeer(mesh, 'id-1', 'Bob', 'peer-1');
      const p2 = createPeer(mesh, 'id-2', 'Carol', 'peer-2');
      const p3 = createPeer(mesh, 'id-3', 'Dave', 'peer-3');

      const code = p0.manager.createRoom('TMR02', DEFAULT_SETTINGS, undefined, 5);
      p1.manager.joinRoom(code);
      p2.manager.joinRoom(code);
      p3.manager.joinRoom(code);
      await flushMicrotasks(20);

      p0.manager.startGame();
      await flushMicrotasks(20);

      const initialTurn = p0.getSnapshot().view!.currentTurn;
      const initialHistoryLen = p0.getSnapshot().view!.biddingHistory.length;
      expect(p0.getSnapshot().turnTimer?.totalSeconds).toBe(5);
      expect(p1.getSnapshot().turnTimer?.totalSeconds).toBe(5);
      expect(p0.getSnapshot().turnTimer?.seat).toBe(initialTurn);

      // Before expiry, turn has not advanced
      vi.advanceTimersByTime(4500);
      await flushMicrotasks(10);
      expect(p0.getSnapshot().view!.biddingHistory.length).toBe(initialHistoryLen);

      // After expiry, AI automatically makes a legal move and notice is shown
      vi.advanceTimersByTime(700);
      await flushMicrotasks(20);
      expect(p0.getSnapshot().view!.biddingHistory.length).toBe(initialHistoryLen + 1);
      expect(p0.getSnapshot().lastNotice).toContain('נגמר הזמן');

      p0.manager.leave();
      p1.manager.leave();
      p2.manager.leave();
      p3.manager.leave();

      // Disabled timer: turnTimer is null and never auto-plays
      const mesh2 = createInMemoryMesh();
      const q0 = createPeer(mesh2, 'q-0', 'Alice', 'qp-0', { seed: 42 });
      const q1 = createPeer(mesh2, 'q-1', 'Bob', 'qp-1');
      const q2 = createPeer(mesh2, 'q-2', 'Carol', 'qp-2');
      const q3 = createPeer(mesh2, 'q-3', 'Dave', 'qp-3');

      const code2 = q0.manager.createRoom('TMR03', DEFAULT_SETTINGS, undefined, null);
      q1.manager.joinRoom(code2);
      q2.manager.joinRoom(code2);
      q3.manager.joinRoom(code2);
      await flushMicrotasks(20);

      q0.manager.startGame();
      await flushMicrotasks(20);

      expect(q0.getSnapshot().turnTimer).toBeNull();
      expect(q1.getSnapshot().turnTimer).toBeNull();
      const startHistLen = q0.getSnapshot().view!.biddingHistory.length;

      vi.advanceTimersByTime(60_000);
      await flushMicrotasks(20);
      expect(q0.getSnapshot().view!.biddingHistory.length).toBe(startHistLen);

      q0.manager.leave();
      q1.manager.leave();
      q2.manager.leave();
      q3.manager.leave();
    } finally {
      vi.useRealTimers();
    }
  });
});
