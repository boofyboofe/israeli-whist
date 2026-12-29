import {
  SUIT_RANK,
  calculatePlayerScore,
  type Card,
  type GameMode,
  type GameSettings,
  type PlayerView,
  type Seat,
} from '../engine';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import {
  FULL_SUIT_MASK,
  highestRankIdxFromMask,
  popcount13,
} from './knowledge';
import { rolloutToEnd } from './rolloutEngine';
import { aggregateWorldUtilities, getCvarWeightForMode } from './riskAggregation';
import {
  getPlayerMode,
  getUtilityWeights,
  type CanonicalWorld,
  type ExactKnowledge,
  type PlayerMode,
} from './types';

const MAX_NODES_4_TRICKS = 12_000;
const MAX_NODES_5_TRICKS = 20_000;
const MAX_NODES_5_MULTI = 10_000;
const MAX_NODES_6_TRICKS = 22_000;
const MAX_NODES_6_MULTI = 12_000;
const MAX_NODES_7_TRICKS = 18_000;
const MAX_NODES_DEEP_4 = 20_000;
const MAX_NODES_DEEP_5 = 18_000;
const MAX_NODES_DEEP_6 = 20_000;
const MAX_NODES_ULTRA_4 = 35_000;
const MAX_NODES_ULTRA_5 = 30_000;
const MAX_NODES_ULTRA_6 = 28_000;
const MAX_NODES_ULTRA_7 = 22_000;
const TT_MAX_ENTRIES = 65_536;

// Deterministic 64-bit SplitMix64 Zobrist tables (zero runtime RNG)
const MASK64 = 0xffffffffffffffffn;
function makeZobristTables() {
  let state = 0x9e3779b97f4a7c15n;
  const nextU64 = (): bigint => {
    state = (state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  };
  // cardHash[(seat * 4 + suit) * 13 + rank]
  const cardHash = new BigUint64Array(4 * 4 * 13);
  for (let i = 0; i < cardHash.length; i++) cardHash[i] = nextU64();
  // tricksHash[seat * 14 + tricksWon]
  const tricksHash = new BigUint64Array(4 * 14);
  for (let i = 0; i < tricksHash.length; i++) tricksHash[i] = nextU64();
  // leadSeatHash[seat]
  const leadSeatHash = new BigUint64Array(4);
  for (let i = 0; i < 4; i++) leadSeatHash[i] = nextU64();
  return { cardHash, tricksHash, leadSeatHash };
}

const ZOBRIST = makeZobristTables();

function computeZobristHash(
  hands: Int32Array,
  leadSeat: number,
  tricksWon: Int32Array,
): bigint {
  let h = ZOBRIST.leadSeatHash[leadSeat];
  for (let p = 0; p < 4; p++) {
    h ^= ZOBRIST.tricksHash[p * 14 + tricksWon[p]];
    const pBase = p * 4;
    for (let s = 0; s < 4; s++) {
      let m = hands[pBase + s];
      const off = (pBase + s) * 13;
      while (m !== 0) {
        const lsb = m & -m;
        const r = 31 - Math.clz32(lsb);
        h ^= ZOBRIST.cardHash[off + r];
        m ^= lsb;
      }
    }
  }
  return h;
}

/**
 * Canonical gap-invariant 64-bit Zobrist hash for trick-boundary states.
 * Compresses remaining ranks within each suit into contiguous ascending indices 0..k-1
 * so hands with identical relative suit ownership share the same transposition entry.
 */
export function computeCanonicalZobristHash(
  hands: Int32Array,
  leadSeat: number,
  tricksWon: Int32Array,
): bigint {
  let h = ZOBRIST.leadSeatHash[leadSeat];
  for (let p = 0; p < 4; p++) {
    h ^= ZOBRIST.tricksHash[p * 14 + tricksWon[p]];
  }
  for (let s = 0; s < 4; s++) {
    const m0 = hands[s];
    const m1 = hands[4 + s];
    const m2 = hands[8 + s];
    const m3 = hands[12 + s];
    let union = m0 | m1 | m2 | m3;
    let canonRank = 0;
    while (union !== 0) {
      const lsb = union & -union;
      union ^= lsb;
      let seat: number;
      if ((m0 & lsb) !== 0) seat = 0;
      else if ((m1 & lsb) !== 0) seat = 1;
      else if ((m2 & lsb) !== 0) seat = 2;
      else seat = 3;
      h ^= ZOBRIST.cardHash[(seat * 4 + s) * 13 + canonRank];
      canonRank++;
    }
  }
  return h;
}

interface SolverContext {
  readonly trumpIdx: number; // -1 for NT, 0..3 for suit
  readonly bids: readonly [number, number, number, number];
  readonly declarer: number | null;
  readonly gameMode: GameMode;
  readonly lambdaAvg: Float64Array;
  readonly lambdaLead: Float64Array;
  readonly leaderSeat: Int32Array;
  readonly tt: Map<string, Float64Array>;
  readonly ztt: Map<bigint, Float64Array> | null;
  readonly useZobrist: boolean;
  readonly maxNodes: number;
  readonly enableUpperBoundPruning: boolean;
  readonly useRolloutLeaf: boolean;
  readonly disruptionAware: boolean;
  readonly exitCardAware: boolean;
  readonly smartRolloutV30: boolean;
  nodesVisited: number;
  budgetHit: boolean;
}

/**
 * Exact mathematically sound upper bound on seat's utility from (tricksWon, remainingTricks).
 * Used for lossless MaxN cutoff pruning when bestVal already hits the ceiling.
 */
function maxPossibleUtility(
  seat: number,
  tricksWon: Int32Array,
  remainingTricks: number,
  ctx: SolverContext,
): number {
  let myBest = 0;
  let oppWorstSum = 0;
  let leadWorst = 0;
  const myLead = ctx.leaderSeat[seat];

  for (let p = 0; p < 4; p++) {
    const bid = ctx.bids[p];
    const won = tricksWon[p];
    const maxW = won + remainingTricks;

    if (p === seat) {
      if (bid === 0) {
        myBest =
          won === 0
            ? calculatePlayerScore(0, 0, ctx.gameMode)
            : calculatePlayerScore(0, maxW, ctx.gameMode);
      } else if (won <= bid && maxW >= bid) {
        myBest = bid * bid + 10;
      } else if (won > bid) {
        myBest = -10 * (won - bid);
      } else {
        myBest = -10 * (bid - maxW);
      }
    } else {
      let worst: number;
      if (bid === 0) {
        if (won === 0) {
          worst =
            remainingTricks > 0
              ? -50
              : calculatePlayerScore(0, 0, ctx.gameMode);
        } else {
          worst = calculatePlayerScore(0, won, ctx.gameMode);
        }
      } else {
        const dLow = Math.abs(bid - won);
        const dHigh = Math.abs(bid - maxW);
        worst = -10 * (dLow > dHigh ? dLow : dHigh);
      }
      oppWorstSum += worst;
      if (p === myLead) {
        leadWorst = worst;
      }
    }
  }

  return (
    myBest -
    ctx.lambdaAvg[seat] * (oppWorstSum / 3) -
    ctx.lambdaLead[seat] * leadWorst
  );
}

/**
 * Compute 4-player rational utility vector from exact or estimated round scores.
 */
function scoresToUtilities(
  s0: number,
  s1: number,
  s2: number,
  s3: number,
  ctx: SolverContext,
): Float64Array {
  const scores = [s0, s1, s2, s3];
  const total = s0 + s1 + s2 + s3;
  const out = new Float64Array(4);
  for (let i = 0; i < 4; i++) {
    const avgOpp = (total - scores[i]) / 3;
    const leadS = ctx.leaderSeat[i] >= 0 ? scores[ctx.leaderSeat[i]] : 0;
    out[i] = scores[i] - ctx.lambdaAvg[i] * avgOpp - ctx.lambdaLead[i] * leadS;
  }
  return out;
}

/**
 * Fast deterministic heuristic leaf evaluation used ONLY if node budget is reached
 * on an unusually wide 5-card endgame. Never uses RNG or wall-clock time.
 */
function heuristicLeaf(
  hands: Int32Array,
  tricksWon: Int32Array,
  remainingTricks: number,
  ctx: SolverContext,
): Float64Array {
  const estExtra = new Float64Array(4);
  const totalSuits = new Int32Array(4);
  for (let s = 0; s < 4; s++) {
    totalSuits[s] =
      hands[s] | hands[4 + s] | hands[8 + s] | hands[12 + s];
  }

  let sumEst = 0;
  for (let p = 0; p < 4; p++) {
    let e = 0;
    for (let s = 0; s < 4; s++) {
      const m = hands[p * 4 + s];
      if (m === 0) continue;
      const other = totalSuits[s] & ~m;
      const maxOther = highestRankIdxFromMask(other);
      let bosses = 0;
      if (maxOther < 0) {
        bosses = popcount13(m);
      } else {
        const aboveMask = m & (~((1 << (maxOther + 1)) - 1) & FULL_SUIT_MASK);
        bosses = popcount13(aboveMask);
      }
      if (s === ctx.trumpIdx) {
        e += bosses * 0.95 + (popcount13(m) - bosses) * 0.45;
      } else {
        e += bosses * 0.8 + (popcount13(m) - bosses) * 0.15;
      }
    }
    estExtra[p] = e;
    sumEst += e;
  }

  const roundScores = [0, 0, 0, 0];
  for (let p = 0; p < 4; p++) {
    const projExtra =
      sumEst > 1e-6
        ? Math.round((estExtra[p] / sumEst) * remainingTricks)
        : Math.floor(remainingTricks / 4);
    const clampedTotal = Math.min(13, tricksWon[p] + projExtra);
    roundScores[p] = calculatePlayerScore(
      ctx.bids[p],
      clampedTotal,
      ctx.gameMode,
    );
  }

  return scoresToUtilities(
    roundScores[0],
    roundScores[1],
    roundScores[2],
    roundScores[3],
    ctx,
  );
}

/**
 * Deterministic smart-policy rollout leaf evaluation used by v13
 * when MaxN reaches its node budget.
 */
function rolloutLeaf(
  hands: Int32Array,
  tricksWon: Int32Array,
  remainingTricks: number,
  leadSeat: number,
  trickPos: number,
  leadSuitIdx: number,
  curWinSeat: number,
  curWinSuit: number,
  curWinRank: number,
  ctx: SolverContext,
): Float64Array {
  const [s0, s1, s2, s3] = rolloutToEnd(
    hands,
    tricksWon,
    remainingTricks,
    leadSeat,
    trickPos,
    leadSuitIdx,
    curWinSeat,
    curWinSuit,
    curWinRank,
    ctx.trumpIdx,
    ctx.bids,
    ctx.declarer,
    ctx.gameMode,
    ctx.disruptionAware,
    ctx.exitCardAware,
    ctx.smartRolloutV30,
  );
  return scoresToUtilities(s0, s1, s2, s3, ctx);
}

/**
 * Extract non-equivalent representative rank indices from a player's suit mask.
 * Two cards r1 < r2 in the same suit are strategically identical if no unplayed card
 * held by opponents (or active barrier card in the current trick) lies strictly between them.
 */
function extractRepresentatives(
  mySuitMask: number,
  barrierMask: number,
  suitIdx: number,
  outSuit: Int32Array,
  outRank: Int32Array,
  startCount: number,
): number {
  let count = startCount;
  let m = mySuitMask;
  let prevRank = -1;

  while (m !== 0) {
    const lsb = m & -m;
    const r = 31 - Math.clz32(lsb);
    m ^= lsb;

    if (prevRank >= 0) {
      // Bitmask strictly between prevRank and r: bits (prevRank+1)..(r-1)
      const betweenMask = ((1 << r) - 1) ^ ((1 << (prevRank + 1)) - 1);
      if ((barrierMask & betweenMask) === 0) {
        // Strategically identical to prevRank -> skip r
        continue;
      }
    }

    outSuit[count] = suitIdx;
    outRank[count] = r;
    count++;
    prevRank = r;
  }

  return count;
}

function cardBeatsCurrent(
  suitIdx: number,
  rankIdx: number,
  curWinSuit: number,
  curWinRank: number,
  leadSuitIdx: number,
  trumpIdx: number,
): boolean {
  if (suitIdx === curWinSuit) {
    return rankIdx > curWinRank;
  }
  if (suitIdx === trumpIdx && curWinSuit !== trumpIdx) {
    return true;
  }
  if (curWinSuit === trumpIdx) {
    return false;
  }
  return suitIdx === leadSuitIdx && curWinSuit !== leadSuitIdx;
}

/**
 * Order candidate moves deterministically according to the acting player's rational mode.
 */
function orderMoves(
  count: number,
  suits: Int32Array,
  ranks: Int32Array,
  mode: PlayerMode,
  trickPos: number,
  leadSuitIdx: number,
  curWinSuit: number,
  curWinRank: number,
  trumpIdx: number,
  smartOrdering: boolean = false,
): void {
  if (count <= 1) return;

  const priorities = new Int32Array(count);
  const seeking = mode === 'SEEKING' || mode === 'SALVAGE_SEEKING';

  for (let i = 0; i < count; i++) {
    const s = suits[i];
    const r = ranks[i];
    let p = 0;

    if (trickPos === 0) {
      if (seeking) {
        // High cards first; slight preference for trump
        p = r * 4 + (s === trumpIdx ? (smartOrdering ? 10 : 2) : 0);
      } else {
        // Avoiding: lead lowest non-trump first
        p = (13 - r) * 4 + (s === trumpIdx ? -60 : 0);
      }
    } else {
      const wins = cardBeatsCurrent(
        s,
        r,
        curWinSuit,
        curWinRank,
        leadSuitIdx,
        trumpIdx,
      );
      if (seeking) {
        if (wins) {
          // Cheapest winner first; when smartOrdering, prioritize winning captures and trumps cleanly
          p =
            (smartOrdering ? 260 : 200) +
            (13 - r) * 4 +
            (s === trumpIdx && leadSuitIdx !== trumpIdx ? (smartOrdering ? 6 : -2) : 0);
        } else {
          // Lowest loser next
          p = 50 + (13 - r) * 4 + (s === trumpIdx ? -30 : 0);
        }
      } else {
        if (!wins) {
          // Highest non-trump loser first
          p =
            (smartOrdering ? 260 : 200) +
            r * 4 +
            (s === trumpIdx ? -80 : 0);
        } else {
          // Forced to win: cheapest winner (or highest in 4th seat when smartOrdering)
          p = smartOrdering && trickPos === 3 ? 50 + r * 4 : 50 + (13 - r) * 4;
        }
      }
    }
    priorities[i] = p;
  }

  // Insertion sort (count <= 13, typically 1..5)
  for (let i = 1; i < count; i++) {
    const ps = priorities[i];
    const ss = suits[i];
    const rs = ranks[i];
    let j = i - 1;
    while (j >= 0 && priorities[j] < ps) {
      priorities[j + 1] = priorities[j];
      suits[j + 1] = suits[j];
      ranks[j + 1] = ranks[j];
      j--;
    }
    priorities[j + 1] = ps;
    suits[j + 1] = ss;
    ranks[j + 1] = rs;
  }
}

function makeTTKey(
  hands: Int32Array,
  leadSeat: number,
  tricksWon: Int32Array,
): string {
  return (
    `${hands[0]},${hands[1]},${hands[2]},${hands[3]},` +
    `${hands[4]},${hands[5]},${hands[6]},${hands[7]},` +
    `${hands[8]},${hands[9]},${hands[10]},${hands[11]},` +
    `${hands[12]},${hands[13]},${hands[14]},${hands[15]}|` +
    `${leadSeat}|${tricksWon[0]},${tricksWon[1]},${tricksWon[2]},${tricksWon[3]}`
  );
}

/**
 * Recursive exact node-budgeted MaxN search.
 */
function maxN(
  hands: Int32Array,
  tricksWon: Int32Array,
  remainingTricks: number,
  leadSeat: number,
  trickPos: number,
  leadSuitIdx: number,
  curWinSeat: number,
  curWinSuit: number,
  curWinRank: number,
  trickSuitBarriers: Int32Array,
  ctx: SolverContext,
): Float64Array {
  if (remainingTricks === 0) {
    return scoresToUtilities(
      calculatePlayerScore(ctx.bids[0], tricksWon[0], ctx.gameMode),
      calculatePlayerScore(ctx.bids[1], tricksWon[1], ctx.gameMode),
      calculatePlayerScore(ctx.bids[2], tricksWon[2], ctx.gameMode),
      calculatePlayerScore(ctx.bids[3], tricksWon[3], ctx.gameMode),
      ctx,
    );
  }

  ctx.nodesVisited++;
  if (ctx.nodesVisited >= ctx.maxNodes) {
    ctx.budgetHit = true;
    return ctx.useRolloutLeaf
      ? rolloutLeaf(
          hands,
          tricksWon,
          remainingTricks,
          leadSeat,
          trickPos,
          leadSuitIdx,
          curWinSeat,
          curWinSuit,
          curWinRank,
          ctx,
        )
      : heuristicLeaf(hands, tricksWon, remainingTricks, ctx);
  }

  // Probe transposition table at trick boundaries
  let ttKey = '';
  let zKey = 0n;
  if (trickPos === 0) {
    if (ctx.useZobrist && ctx.ztt !== null) {
      zKey = computeZobristHash(hands, leadSeat, tricksWon);
      const cached = ctx.ztt.get(zKey);
      if (cached !== undefined) {
        return cached;
      }
    } else {
      ttKey = makeTTKey(hands, leadSeat, tricksWon);
      const cached = ctx.tt.get(ttKey);
      if (cached !== undefined) {
        return cached;
      }
    }
  }

  const seat = (leadSeat + trickPos) & 3;
  const moveSuits = new Int32Array(13);
  const moveRanks = new Int32Array(13);
  let moveCount = 0;

  if (trickPos > 0 && hands[seat * 4 + leadSuitIdx] !== 0) {
    // Must follow lead suit
    const myMask = hands[seat * 4 + leadSuitIdx];
    const otherMask =
      (hands[leadSuitIdx] |
        hands[4 + leadSuitIdx] |
        hands[8 + leadSuitIdx] |
        hands[12 + leadSuitIdx]) &
      ~myMask;
    const barrier = otherMask | trickSuitBarriers[leadSuitIdx];
    moveCount = extractRepresentatives(
      myMask,
      barrier,
      leadSuitIdx,
      moveSuits,
      moveRanks,
      0,
    );
  } else {
    // Leading or void in lead suit: any held suit
    for (let s = 0; s < 4; s++) {
      const myMask = hands[seat * 4 + s];
      if (myMask === 0) continue;
      const otherMask =
        (hands[s] | hands[4 + s] | hands[8 + s] | hands[12 + s]) & ~myMask;
      const barrier =
        trickPos > 0 ? otherMask | trickSuitBarriers[s] : otherMask;
      moveCount = extractRepresentatives(
        myMask,
        barrier,
        s,
        moveSuits,
        moveRanks,
        moveCount,
      );
    }
  }

  const mode = getPlayerMode(ctx.bids[seat], tricksWon[seat], remainingTricks);
  orderMoves(
    moveCount,
    moveSuits,
    moveRanks,
    mode,
    trickPos,
    leadSuitIdx,
    curWinSuit,
    curWinRank,
    ctx.trumpIdx,
    ctx.useZobrist,
  );

  let bestVec: Float64Array | null = null;
  let bestVal = -Infinity;
  const budgetBefore = ctx.budgetHit;
  const upperBound = ctx.enableUpperBoundPruning
    ? maxPossibleUtility(seat, tricksWon, remainingTricks, ctx)
    : Infinity;

  for (let i = 0; i < moveCount; i++) {
    const s = moveSuits[i];
    const r = moveRanks[i];
    const rBit = 1 << r;

    // Apply move
    hands[seat * 4 + s] ^= rBit;
    const prevBarrier = trickSuitBarriers[s];
    trickSuitBarriers[s] = prevBarrier | rBit;

    let childVec: Float64Array;

    if (trickPos === 0) {
      childVec = maxN(
        hands,
        tricksWon,
        remainingTricks,
        leadSeat,
        1,
        s,
        seat,
        s,
        r,
        trickSuitBarriers,
        ctx,
      );
    } else {
      const wins = cardBeatsCurrent(
        s,
        r,
        curWinSuit,
        curWinRank,
        leadSuitIdx,
        ctx.trumpIdx,
      );
      const nextWinSeat = wins ? seat : curWinSeat;
      const nextWinSuit = wins ? s : curWinSuit;
      const nextWinRank = wins ? r : curWinRank;

      if (trickPos < 3) {
        childVec = maxN(
          hands,
          tricksWon,
          remainingTricks,
          leadSeat,
          trickPos + 1,
          leadSuitIdx,
          nextWinSeat,
          nextWinSuit,
          nextWinRank,
          trickSuitBarriers,
          ctx,
        );
      } else {
        // Trick complete!
        tricksWon[nextWinSeat]++;
        const emptyBarriers = new Int32Array(4);
        childVec = maxN(
          hands,
          tricksWon,
          remainingTricks - 1,
          nextWinSeat,
          0,
          0,
          nextWinSeat,
          0,
          -1,
          emptyBarriers,
          ctx,
        );
        tricksWon[nextWinSeat]--;
      }
    }

    // Undo move
    hands[seat * 4 + s] ^= rBit;
    trickSuitBarriers[s] = prevBarrier;

    const myUtil = childVec[seat];
    if (bestVec === null || myUtil > bestVal + 1e-12) {
      bestVal = myUtil;
      bestVec = childVec;
    }

    if (ctx.budgetHit || bestVal >= upperBound - 1e-9) break;
  }

  const finalVec =
    bestVec ??
    (ctx.useRolloutLeaf
      ? rolloutLeaf(
          hands,
          tricksWon,
          remainingTricks,
          leadSeat,
          trickPos,
          leadSuitIdx,
          curWinSeat,
          curWinSuit,
          curWinRank,
          ctx,
        )
      : heuristicLeaf(hands, tricksWon, remainingTricks, ctx));

  // Store exact results in TT at trick boundaries
  if (trickPos === 0 && !ctx.budgetHit && !budgetBefore) {
    if (ctx.useZobrist && ctx.ztt !== null) {
      if (ctx.ztt.size < TT_MAX_ENTRIES) {
        ctx.ztt.set(zKey, finalVec);
      }
    } else if (ctx.tt.size < TT_MAX_ENTRIES) {
      ctx.tt.set(ttKey, finalVec);
    }
  }

  return finalVec;
}

// ---------- v28: Zero-Allocation + Depth-Limited ID MaxN + Canonical Zobrist TT ----------

const MAX_PLY = 56;
const EXACT_TT_DEPTH = 99;

interface FastTTEntry {
  readonly vec: Float64Array;
  depth: number;
  bestMove: number; // (suit << 4) | canonRank, or -1
}

interface FastSolverContext {
  readonly trumpIdx: number;
  readonly bids: readonly [number, number, number, number];
  readonly declarer: number | null;
  readonly gameMode: GameMode;
  readonly lambdaAvg: Float64Array;
  readonly lambdaLead: Float64Array;
  readonly leaderSeat: Int32Array;
  readonly fastTT: Map<bigint, FastTTEntry>;
  readonly enableUpperBoundPruning: boolean;
  readonly useRolloutLeaf: boolean;
  readonly disruptionAware: boolean;
  readonly exitCardAware: boolean;
  readonly smartRolloutV30: boolean;
  readonly moveSuitsBuf: Int32Array;
  readonly moveRanksBuf: Int32Array;
  readonly prioritiesBuf: Int32Array;
  readonly barriersBuf: Int32Array;
  readonly tmpVecBuf: Float64Array;
  readonly estExtraBuf: Float64Array;
  readonly totalSuitsBuf: Int32Array;
  maxNodes: number;
  nodesVisited: number;
  budgetHit: boolean;
}

function createFastSolverContext(
  trumpIdx: number,
  bids: readonly [number, number, number, number],
  declarer: number | null,
  gameMode: GameMode,
  lambdaAvg: Float64Array,
  lambdaLead: Float64Array,
  leaderSeat: Int32Array,
  maxNodes: number,
  enableUpperBoundPruning: boolean,
  useRolloutLeaf: boolean,
  disruptionAware: boolean,
  exitCardAware: boolean,
  smartRolloutV30: boolean = false,
): FastSolverContext {
  return {
    trumpIdx,
    bids,
    declarer,
    gameMode,
    lambdaAvg,
    lambdaLead,
    leaderSeat,
    fastTT: new Map<bigint, FastTTEntry>(),
    enableUpperBoundPruning,
    useRolloutLeaf,
    disruptionAware,
    exitCardAware,
    smartRolloutV30,
    moveSuitsBuf: new Int32Array(MAX_PLY * 13),
    moveRanksBuf: new Int32Array(MAX_PLY * 13),
    prioritiesBuf: new Int32Array(MAX_PLY * 13),
    barriersBuf: new Int32Array(MAX_PLY * 4),
    tmpVecBuf: new Float64Array((MAX_PLY + 2) * 4),
    estExtraBuf: new Float64Array(4),
    totalSuitsBuf: new Int32Array(4),
    maxNodes,
    nodesVisited: 0,
    budgetHit: false,
  };
}

function scoresToUtilitiesInto(
  s0: number,
  s1: number,
  s2: number,
  s3: number,
  ctx: FastSolverContext,
  outBuf: Float64Array,
  outOff: number,
): void {
  const total = s0 + s1 + s2 + s3;
  const la = ctx.lambdaAvg;
  const ll = ctx.lambdaLead;
  const ls = ctx.leaderSeat;

  let leadS = ls[0] === 0 ? s0 : ls[0] === 1 ? s1 : ls[0] === 2 ? s2 : ls[0] === 3 ? s3 : 0;
  outBuf[outOff] = s0 - la[0] * ((total - s0) / 3) - ll[0] * leadS;

  leadS = ls[1] === 0 ? s0 : ls[1] === 1 ? s1 : ls[1] === 2 ? s2 : ls[1] === 3 ? s3 : 0;
  outBuf[outOff + 1] = s1 - la[1] * ((total - s1) / 3) - ll[1] * leadS;

  leadS = ls[2] === 0 ? s0 : ls[2] === 1 ? s1 : ls[2] === 2 ? s2 : ls[2] === 3 ? s3 : 0;
  outBuf[outOff + 2] = s2 - la[2] * ((total - s2) / 3) - ll[2] * leadS;

  leadS = ls[3] === 0 ? s0 : ls[3] === 1 ? s1 : ls[3] === 2 ? s2 : ls[3] === 3 ? s3 : 0;
  outBuf[outOff + 3] = s3 - la[3] * ((total - s3) / 3) - ll[3] * leadS;
}

function heuristicLeafInto(
  hands: Int32Array,
  tricksWon: Int32Array,
  remainingTricks: number,
  ctx: FastSolverContext,
  outBuf: Float64Array,
  outOff: number,
): void {
  const estExtra = ctx.estExtraBuf;
  const totalSuits = ctx.totalSuitsBuf;
  for (let s = 0; s < 4; s++) {
    totalSuits[s] = hands[s] | hands[4 + s] | hands[8 + s] | hands[12 + s];
  }

  let sumEst = 0;
  for (let p = 0; p < 4; p++) {
    let e = 0;
    const pBase = p * 4;
    for (let s = 0; s < 4; s++) {
      const m = hands[pBase + s];
      if (m === 0) continue;
      const other = totalSuits[s] & ~m;
      const maxOther = highestRankIdxFromMask(other);
      let bosses = 0;
      if (maxOther < 0) {
        bosses = popcount13(m);
      } else {
        const aboveMask = m & (~((1 << (maxOther + 1)) - 1) & FULL_SUIT_MASK);
        bosses = popcount13(aboveMask);
      }
      if (s === ctx.trumpIdx) {
        e += bosses * 0.95 + (popcount13(m) - bosses) * 0.45;
      } else {
        e += bosses * 0.8 + (popcount13(m) - bosses) * 0.15;
      }
    }
    estExtra[p] = e;
    sumEst += e;
  }

  const invSum = sumEst > 1e-6 ? remainingTricks / sumEst : 0;
  const fallback = Math.floor(remainingTricks / 4);
  const s0 = calculatePlayerScore(
    ctx.bids[0],
    Math.min(13, tricksWon[0] + (sumEst > 1e-6 ? Math.round(estExtra[0] * invSum) : fallback)),
    ctx.gameMode,
  );
  const s1 = calculatePlayerScore(
    ctx.bids[1],
    Math.min(13, tricksWon[1] + (sumEst > 1e-6 ? Math.round(estExtra[1] * invSum) : fallback)),
    ctx.gameMode,
  );
  const s2 = calculatePlayerScore(
    ctx.bids[2],
    Math.min(13, tricksWon[2] + (sumEst > 1e-6 ? Math.round(estExtra[2] * invSum) : fallback)),
    ctx.gameMode,
  );
  const s3 = calculatePlayerScore(
    ctx.bids[3],
    Math.min(13, tricksWon[3] + (sumEst > 1e-6 ? Math.round(estExtra[3] * invSum) : fallback)),
    ctx.gameMode,
  );
  scoresToUtilitiesInto(s0, s1, s2, s3, ctx, outBuf, outOff);
}

function rolloutLeafInto(
  hands: Int32Array,
  tricksWon: Int32Array,
  remainingTricks: number,
  leadSeat: number,
  trickPos: number,
  leadSuitIdx: number,
  curWinSeat: number,
  curWinSuit: number,
  curWinRank: number,
  ctx: FastSolverContext,
  outBuf: Float64Array,
  outOff: number,
): void {
  const scores = rolloutToEnd(
    hands,
    tricksWon,
    remainingTricks,
    leadSeat,
    trickPos,
    leadSuitIdx,
    curWinSeat,
    curWinSuit,
    curWinRank,
    ctx.trumpIdx,
    ctx.bids,
    ctx.declarer,
    ctx.gameMode,
    ctx.disruptionAware,
    ctx.exitCardAware,
    ctx.smartRolloutV30,
  );
  scoresToUtilitiesInto(
    scores[0],
    scores[1],
    scores[2],
    scores[3],
    ctx,
    outBuf,
    outOff,
  );
}

function maxPossibleUtilityFast(
  seat: number,
  tricksWon: Int32Array,
  remainingTricks: number,
  ctx: FastSolverContext,
): number {
  let myBest = 0;
  let oppWorstSum = 0;
  let leadWorst = 0;
  const myLead = ctx.leaderSeat[seat];

  for (let p = 0; p < 4; p++) {
    const bid = ctx.bids[p];
    const won = tricksWon[p];
    const maxW = won + remainingTricks;

    if (p === seat) {
      if (bid === 0) {
        myBest =
          won === 0
            ? calculatePlayerScore(0, 0, ctx.gameMode)
            : calculatePlayerScore(0, maxW, ctx.gameMode);
      } else if (won <= bid && maxW >= bid) {
        myBest = bid * bid + 10;
      } else if (won > bid) {
        myBest = -10 * (won - bid);
      } else {
        myBest = -10 * (bid - maxW);
      }
    } else {
      let worst: number;
      if (bid === 0) {
        if (won === 0) {
          worst =
            remainingTricks > 0
              ? -50
              : calculatePlayerScore(0, 0, ctx.gameMode);
        } else {
          worst = calculatePlayerScore(0, won, ctx.gameMode);
        }
      } else {
        const dLow = Math.abs(bid - won);
        const dHigh = Math.abs(bid - maxW);
        worst = -10 * (dLow > dHigh ? dLow : dHigh);
      }
      oppWorstSum += worst;
      if (p === myLead) {
        leadWorst = worst;
      }
    }
  }

  return (
    myBest -
    ctx.lambdaAvg[seat] * (oppWorstSum / 3) -
    ctx.lambdaLead[seat] * leadWorst
  );
}

function extractRepresentativesInto(
  mySuitMask: number,
  barrierMask: number,
  suitIdx: number,
  outSuit: Int32Array,
  outRank: Int32Array,
  baseOff: number,
  startCount: number,
): number {
  let count = startCount;
  let m = mySuitMask;
  let prevRank = -1;

  while (m !== 0) {
    const lsb = m & -m;
    const r = 31 - Math.clz32(lsb);
    m ^= lsb;

    if (prevRank >= 0) {
      const betweenMask = ((1 << r) - 1) ^ ((1 << (prevRank + 1)) - 1);
      if ((barrierMask & betweenMask) === 0) {
        continue;
      }
    }

    outSuit[baseOff + count] = suitIdx;
    outRank[baseOff + count] = r;
    count++;
    prevRank = r;
  }

  return count;
}

function orderMovesFast(
  baseOff: number,
  count: number,
  suits: Int32Array,
  ranks: Int32Array,
  priorities: Int32Array,
  mode: PlayerMode,
  trickPos: number,
  leadSuitIdx: number,
  curWinSuit: number,
  curWinRank: number,
  trumpIdx: number,
  ttBestSuit: number,
  ttBestRank: number,
): void {
  if (count <= 1) return;

  const seeking = mode === 'SEEKING' || mode === 'SALVAGE_SEEKING';
  for (let i = 0; i < count; i++) {
    const s = suits[baseOff + i];
    const r = ranks[baseOff + i];
    let p = 0;

    if (s === ttBestSuit && r === ttBestRank) {
      p = 10_000;
    } else if (trickPos === 0) {
      if (seeking) {
        p = r * 4 + (s === trumpIdx ? 10 : 0);
      } else {
        p = (13 - r) * 4 + (s === trumpIdx ? -60 : 0);
      }
    } else {
      const wins = cardBeatsCurrent(
        s,
        r,
        curWinSuit,
        curWinRank,
        leadSuitIdx,
        trumpIdx,
      );
      if (seeking) {
        if (wins) {
          p =
            260 +
            (13 - r) * 4 +
            (s === trumpIdx && leadSuitIdx !== trumpIdx ? 6 : 0);
        } else {
          p = 50 + (13 - r) * 4 + (s === trumpIdx ? -30 : 0);
        }
      } else {
        if (!wins) {
          p = 260 + r * 4 + (s === trumpIdx ? -80 : 0);
        } else {
          p = trickPos === 3 ? 50 + r * 4 : 50 + (13 - r) * 4;
        }
      }
    }
    priorities[baseOff + i] = p;
  }

  for (let i = 1; i < count; i++) {
    const ps = priorities[baseOff + i];
    const ss = suits[baseOff + i];
    const rs = ranks[baseOff + i];
    let j = i - 1;
    while (j >= 0 && priorities[baseOff + j] < ps) {
      priorities[baseOff + j + 1] = priorities[baseOff + j];
      suits[baseOff + j + 1] = suits[baseOff + j];
      ranks[baseOff + j + 1] = ranks[baseOff + j];
      j--;
    }
    priorities[baseOff + j + 1] = ps;
    suits[baseOff + j + 1] = ss;
    ranks[baseOff + j + 1] = rs;
  }
}

/**
 * Resolve the unique forced final trick (remainingTricks === 1, trickPos === 0) inline.
 */
function resolveLastTrickInline(
  hands: Int32Array,
  tricksWon: Int32Array,
  leadSeat: number,
  ctx: FastSolverContext,
  outBuf: Float64Array,
  outOff: number,
): void {
  let leadSuitIdx = 0;
  let winSeat = leadSeat;
  let winSuit = 0;
  let winRank = -1;

  for (let pos = 0; pos < 4; pos++) {
    const seat = (leadSeat + pos) & 3;
    const base = seat * 4;
    let s = 0;
    let m = hands[base];
    if (m === 0) {
      s = 1;
      m = hands[base + 1];
      if (m === 0) {
        s = 2;
        m = hands[base + 2];
        if (m === 0) {
          s = 3;
          m = hands[base + 3];
        }
      }
    }
    const r = m === 0 ? 0 : 31 - Math.clz32(m & -m);
    if (pos === 0) {
      leadSuitIdx = s;
      winSeat = seat;
      winSuit = s;
      winRank = r;
    } else if (
      cardBeatsCurrent(s, r, winSuit, winRank, leadSuitIdx, ctx.trumpIdx)
    ) {
      winSeat = seat;
      winSuit = s;
      winRank = r;
    }
  }

  tricksWon[winSeat]++;
  scoresToUtilitiesInto(
    calculatePlayerScore(ctx.bids[0], tricksWon[0], ctx.gameMode),
    calculatePlayerScore(ctx.bids[1], tricksWon[1], ctx.gameMode),
    calculatePlayerScore(ctx.bids[2], tricksWon[2], ctx.gameMode),
    calculatePlayerScore(ctx.bids[3], tricksWon[3], ctx.gameMode),
    ctx,
    outBuf,
    outOff,
  );
  tricksWon[winSeat]--;
}

function storeFastTT(
  ctx: FastSolverContext,
  zKey: bigint,
  outBuf: Float64Array,
  outOff: number,
  storeDepth: number,
  bestMove: number,
): void {
  const existing = ctx.fastTT.get(zKey);
  if (existing === undefined) {
    if (ctx.fastTT.size < TT_MAX_ENTRIES) {
      const v = new Float64Array(4);
      v[0] = outBuf[outOff];
      v[1] = outBuf[outOff + 1];
      v[2] = outBuf[outOff + 2];
      v[3] = outBuf[outOff + 3];
      ctx.fastTT.set(zKey, { vec: v, depth: storeDepth, bestMove });
    }
  } else if (storeDepth > existing.depth) {
    existing.vec[0] = outBuf[outOff];
    existing.vec[1] = outBuf[outOff + 1];
    existing.vec[2] = outBuf[outOff + 2];
    existing.vec[3] = outBuf[outOff + 3];
    existing.depth = storeDepth;
    if (bestMove >= 0) existing.bestMove = bestMove;
  } else if (
    storeDepth === existing.depth &&
    bestMove >= 0 &&
    existing.bestMove < 0
  ) {
    existing.bestMove = bestMove;
  }
}

/**
 * v28: Zero-allocation recursive MaxN with canonical Zobrist TT, depth-limited
 * horizon caching, 1-trick inline base case, and PV best-move ordering.
 */
function maxNFast(
  hands: Int32Array,
  tricksWon: Int32Array,
  remainingTricks: number,
  leadSeat: number,
  trickPos: number,
  leadSuitIdx: number,
  curWinSeat: number,
  curWinSuit: number,
  curWinRank: number,
  barOff: number,
  ply: number,
  tricksDepthLeft: number,
  ctx: FastSolverContext,
  outBuf: Float64Array,
  outOff: number,
): void {
  if (remainingTricks === 0) {
    scoresToUtilitiesInto(
      calculatePlayerScore(ctx.bids[0], tricksWon[0], ctx.gameMode),
      calculatePlayerScore(ctx.bids[1], tricksWon[1], ctx.gameMode),
      calculatePlayerScore(ctx.bids[2], tricksWon[2], ctx.gameMode),
      calculatePlayerScore(ctx.bids[3], tricksWon[3], ctx.gameMode),
      ctx,
      outBuf,
      outOff,
    );
    return;
  }

  ctx.nodesVisited++;

  let zKey = 0n;
  let cached: FastTTEntry | undefined;
  let neededDepth = EXACT_TT_DEPTH;
  let ttBestSuit = -1;
  let ttBestRank = -1;

  if (trickPos === 0) {
    if (remainingTricks === 1) {
      resolveLastTrickInline(hands, tricksWon, leadSeat, ctx, outBuf, outOff);
      return;
    }

    zKey = computeCanonicalZobristHash(hands, leadSeat, tricksWon);
    cached = ctx.fastTT.get(zKey);
    neededDepth =
      tricksDepthLeft >= remainingTricks - 1
        ? EXACT_TT_DEPTH
        : Math.max(0, tricksDepthLeft);

    if (cached !== undefined && cached.depth >= neededDepth) {
      const cv = cached.vec;
      outBuf[outOff] = cv[0];
      outBuf[outOff + 1] = cv[1];
      outBuf[outOff + 2] = cv[2];
      outBuf[outOff + 3] = cv[3];
      return;
    }

    // Horizon cutoff: evaluate rollout/heuristic leaf and cache at depth = 0
    if (tricksDepthLeft <= 0) {
      if (ctx.useRolloutLeaf) {
        rolloutLeafInto(
          hands,
          tricksWon,
          remainingTricks,
          leadSeat,
          0,
          0,
          leadSeat,
          0,
          -1,
          ctx,
          outBuf,
          outOff,
        );
      } else {
        heuristicLeafInto(hands, tricksWon, remainingTricks, ctx, outBuf, outOff);
      }
      ctx.nodesVisited += Math.max(4, remainingTricks * 3);
      if (ctx.nodesVisited >= ctx.maxNodes) {
        ctx.budgetHit = true;
      }
      storeFastTT(ctx, zKey, outBuf, outOff, 0, -1);
      return;
    }

    // Decode PV best move hint from shallower TT entry for move ordering
    if (cached !== undefined && cached.bestMove >= 0) {
      ttBestSuit = cached.bestMove >> 4;
      const targetCanon = cached.bestMove & 0xf;
      let u =
        hands[ttBestSuit] |
        hands[4 + ttBestSuit] |
        hands[8 + ttBestSuit] |
        hands[12 + ttBestSuit];
      let cr = 0;
      while (u !== 0) {
        const lsb = u & -u;
        if (cr === targetCanon) {
          ttBestRank = 31 - Math.clz32(lsb);
          break;
        }
        u ^= lsb;
        cr++;
      }
    }
  }

  if (ctx.nodesVisited >= ctx.maxNodes) {
    ctx.budgetHit = true;
    if (cached !== undefined && cached.depth >= 0) {
      const cv = cached.vec;
      outBuf[outOff] = cv[0];
      outBuf[outOff + 1] = cv[1];
      outBuf[outOff + 2] = cv[2];
      outBuf[outOff + 3] = cv[3];
      return;
    }
    if (ctx.useRolloutLeaf) {
      rolloutLeafInto(
        hands,
        tricksWon,
        remainingTricks,
        leadSeat,
        trickPos,
        leadSuitIdx,
        curWinSeat,
        curWinSuit,
        curWinRank,
        ctx,
        outBuf,
        outOff,
      );
    } else {
      heuristicLeafInto(hands, tricksWon, remainingTricks, ctx, outBuf, outOff);
    }
    return;
  }

  const seat = (leadSeat + trickPos) & 3;
  const moveBase = ply * 13;
  const moveSuits = ctx.moveSuitsBuf;
  const moveRanks = ctx.moveRanksBuf;
  const barriers = ctx.barriersBuf;
  let moveCount = 0;

  if (trickPos > 0 && hands[seat * 4 + leadSuitIdx] !== 0) {
    const myMask = hands[seat * 4 + leadSuitIdx];
    const otherMask =
      (hands[leadSuitIdx] |
        hands[4 + leadSuitIdx] |
        hands[8 + leadSuitIdx] |
        hands[12 + leadSuitIdx]) &
      ~myMask;
    const barrier = otherMask | barriers[barOff + leadSuitIdx];
    moveCount = extractRepresentativesInto(
      myMask,
      barrier,
      leadSuitIdx,
      moveSuits,
      moveRanks,
      moveBase,
      0,
    );
  } else {
    for (let s = 0; s < 4; s++) {
      const myMask = hands[seat * 4 + s];
      if (myMask === 0) continue;
      const otherMask =
        (hands[s] | hands[4 + s] | hands[8 + s] | hands[12 + s]) & ~myMask;
      const barrier = trickPos > 0 ? otherMask | barriers[barOff + s] : otherMask;
      moveCount = extractRepresentativesInto(
        myMask,
        barrier,
        s,
        moveSuits,
        moveRanks,
        moveBase,
        moveCount,
      );
    }
  }

  const mode = getPlayerMode(ctx.bids[seat], tricksWon[seat], remainingTricks);
  orderMovesFast(
    moveBase,
    moveCount,
    moveSuits,
    moveRanks,
    ctx.prioritiesBuf,
    mode,
    trickPos,
    leadSuitIdx,
    curWinSuit,
    curWinRank,
    ctx.trumpIdx,
    ttBestSuit,
    ttBestRank,
  );

  const childOff = (ply + 1) * 4;
  const tmpVec = ctx.tmpVecBuf;
  let hasBest = false;
  let bestVal = -Infinity;
  let bestS = -1;
  let bestR = -1;
  const budgetBefore = ctx.budgetHit;
  const upperBound = ctx.enableUpperBoundPruning
    ? maxPossibleUtilityFast(seat, tricksWon, remainingTricks, ctx)
    : Infinity;

  for (let i = 0; i < moveCount; i++) {
    const s = moveSuits[moveBase + i];
    const r = moveRanks[moveBase + i];
    const rBit = 1 << r;

    hands[seat * 4 + s] ^= rBit;
    const prevBarrier = barriers[barOff + s];
    barriers[barOff + s] = prevBarrier | rBit;

    if (trickPos === 0) {
      maxNFast(
        hands,
        tricksWon,
        remainingTricks,
        leadSeat,
        1,
        s,
        seat,
        s,
        r,
        barOff,
        ply + 1,
        tricksDepthLeft,
        ctx,
        tmpVec,
        childOff,
      );
    } else {
      const wins = cardBeatsCurrent(
        s,
        r,
        curWinSuit,
        curWinRank,
        leadSuitIdx,
        ctx.trumpIdx,
      );
      const nextWinSeat = wins ? seat : curWinSeat;
      const nextWinSuit = wins ? s : curWinSuit;
      const nextWinRank = wins ? r : curWinRank;

      if (trickPos < 3) {
        maxNFast(
          hands,
          tricksWon,
          remainingTricks,
          leadSeat,
          trickPos + 1,
          leadSuitIdx,
          nextWinSeat,
          nextWinSuit,
          nextWinRank,
          barOff,
          ply + 1,
          tricksDepthLeft,
          ctx,
          tmpVec,
          childOff,
        );
      } else {
        tricksWon[nextWinSeat]++;
        const nextBarOff = (ply + 1) * 4;
        barriers[nextBarOff] = 0;
        barriers[nextBarOff + 1] = 0;
        barriers[nextBarOff + 2] = 0;
        barriers[nextBarOff + 3] = 0;
        maxNFast(
          hands,
          tricksWon,
          remainingTricks - 1,
          nextWinSeat,
          0,
          0,
          nextWinSeat,
          0,
          -1,
          nextBarOff,
          ply + 1,
          tricksDepthLeft - 1,
          ctx,
          tmpVec,
          childOff,
        );
        tricksWon[nextWinSeat]--;
      }
    }

    hands[seat * 4 + s] ^= rBit;
    barriers[barOff + s] = prevBarrier;

    const myUtil = tmpVec[childOff + seat];
    if (!hasBest || myUtil > bestVal + 1e-12) {
      hasBest = true;
      bestVal = myUtil;
      bestS = s;
      bestR = r;
      outBuf[outOff] = tmpVec[childOff];
      outBuf[outOff + 1] = tmpVec[childOff + 1];
      outBuf[outOff + 2] = tmpVec[childOff + 2];
      outBuf[outOff + 3] = tmpVec[childOff + 3];
    }

    if (ctx.budgetHit || bestVal >= upperBound - 1e-9) break;
  }

  if (!hasBest) {
    if (ctx.useRolloutLeaf) {
      rolloutLeafInto(
        hands,
        tricksWon,
        remainingTricks,
        leadSeat,
        trickPos,
        leadSuitIdx,
        curWinSeat,
        curWinSuit,
        curWinRank,
        ctx,
        outBuf,
        outOff,
      );
    } else {
      heuristicLeafInto(hands, tricksWon, remainingTricks, ctx, outBuf, outOff);
    }
  }

  if (trickPos === 0 && !ctx.budgetHit && !budgetBefore) {
    let bestMove = -1;
    if (bestS >= 0 && bestR >= 0) {
      const unionS =
        hands[bestS] |
        hands[4 + bestS] |
        hands[8 + bestS] |
        hands[12 + bestS];
      const canonRank = popcount13(unionS & ((1 << bestR) - 1));
      bestMove = (bestS << 4) | canonRank;
    }
    storeFastTT(ctx, zKey, outBuf, outOff, neededDepth, bestMove);
  }
}

/**
 * Exact single-world comparison helper for verifying maxNFast equals legacy maxN
 * on <=4-trick endgames.
 */
export function compareExactWorldUtilities(params: {
  readonly hands: Int32Array;
  readonly tricksWon: Int32Array;
  readonly remainingTricks: number;
  readonly leadSeat: Seat;
  readonly trickPos: number;
  readonly leadSuitIdx: number;
  readonly curWinSeat: Seat;
  readonly curWinSuit: number;
  readonly curWinRank: number;
  readonly initBarriers: Int32Array;
  readonly trumpIdx: number;
  readonly bids: readonly [number, number, number, number];
  readonly declarer: number | null;
  readonly gameMode: GameMode;
  readonly lambdaAvg?: readonly [number, number, number, number];
  readonly lambdaLead?: readonly [number, number, number, number];
  readonly leaderSeat?: readonly [number, number, number, number];
  readonly maxNodes?: number;
}): { legacy: number[]; fast: number[]; legacyNodes: number; fastNodes: number } {
  const la = Float64Array.from(params.lambdaAvg ?? [0.1, 0.1, 0.1, 0.1]);
  const ll = Float64Array.from(params.lambdaLead ?? [0, 0, 0, 0]);
  const ls = Int32Array.from(params.leaderSeat ?? [-1, -1, -1, -1]);
  const maxNodes = params.maxNodes ?? 200_000;

  const legacyCtx: SolverContext = {
    trumpIdx: params.trumpIdx,
    bids: params.bids,
    declarer: params.declarer,
    gameMode: params.gameMode,
    lambdaAvg: la,
    lambdaLead: ll,
    leaderSeat: ls,
    tt: new Map<string, Float64Array>(),
    ztt: new Map<bigint, Float64Array>(),
    useZobrist: true,
    maxNodes,
    enableUpperBoundPruning: true,
    useRolloutLeaf: true,
    disruptionAware: false,
    exitCardAware: false,
    smartRolloutV30: false,
    nodesVisited: 0,
    budgetHit: false,
  };
  const legacyVec = maxN(
    new Int32Array(params.hands),
    new Int32Array(params.tricksWon),
    params.remainingTricks,
    params.leadSeat,
    params.trickPos,
    params.leadSuitIdx,
    params.curWinSeat,
    params.curWinSuit,
    params.curWinRank,
    new Int32Array(params.initBarriers),
    legacyCtx,
  );

  const fastCtx = createFastSolverContext(
    params.trumpIdx,
    params.bids,
    params.declarer,
    params.gameMode,
    la,
    ll,
    ls,
    maxNodes,
    true,
    true,
    false,
    false,
    false,
  );
  fastCtx.barriersBuf[0] = params.initBarriers[0];
  fastCtx.barriersBuf[1] = params.initBarriers[1];
  fastCtx.barriersBuf[2] = params.initBarriers[2];
  fastCtx.barriersBuf[3] = params.initBarriers[3];
  const out = new Float64Array(4);
  maxNFast(
    new Int32Array(params.hands),
    new Int32Array(params.tricksWon),
    params.remainingTricks,
    params.leadSeat,
    params.trickPos,
    params.leadSuitIdx,
    params.curWinSeat,
    params.curWinSuit,
    params.curWinRank,
    0,
    0,
    params.remainingTricks,
    fastCtx,
    out,
    0,
  );

  return {
    legacy: [legacyVec[0], legacyVec[1], legacyVec[2], legacyVec[3]],
    fast: [out[0], out[1], out[2], out[3]],
    legacyNodes: legacyCtx.nodesVisited,
    fastNodes: fastCtx.nodesVisited,
  };
}

/**
 * Regime A: Exact deterministic MaxN endgame solver.
 * Uses multi-world canonical splits and node-budgeted MaxN search, with
 * optional smart rollout leaf evaluation (v13).
 */
export function solveEndgame(
  view: PlayerView,
  legalCards: readonly Card[],
  knowledge: ExactKnowledge,
  worlds: readonly CanonicalWorld[],
  config: AiConfig = BASELINE_AI_CONFIG,
): Card {
  const mySeat = view.mySeat;
  const remainingTricks = 13 - view.completedTricks.length;
  const trumpIdx =
    view.currentTrump !== null && view.currentTrump !== 'NT'
      ? SUIT_RANK[view.currentTrump]
      : -1;
  const gameMode: GameMode = view.gameMode ?? 'down';
  const bids: [number, number, number, number] = [
    view.bids[0] ?? 0,
    view.bids[1] ?? 0,
    view.bids[2] ?? 0,
    view.bids[3] ?? 0,
  ];

  // Precompute utility weights for all 4 seats
  const lambdaAvg = new Float64Array(4);
  const lambdaLead = new Float64Array(4);
  const leaderSeat = new Int32Array(4);
  const settings: GameSettings = view.settings;
  for (let s = 0; s < 4; s++) {
    const w = getUtilityWeights(
      view.scores,
      s as Seat,
      settings,
      view.roundNumber,
      view.isTiebreaker,
      config.activeContractDisruption,
      config.exitCardRolloutAndMatchUtility,
    );
    lambdaAvg[s] = w.lambdaAvg;
    lambdaLead[s] = w.lambdaLead;
    leaderSeat[s] = w.leaderSeat ?? -1;
  }

  // Parse current trick state
  const trickPos = view.currentTrick.length;
  const leadSeat: Seat =
    trickPos > 0 ? view.currentTrick[0].seat : view.currentTurn;
  let leadSuitIdx = 0;
  let curWinSeat: Seat = leadSeat;
  let curWinSuit = 0;
  let curWinRank = -1;
  const initBarriers = new Int32Array(4);

  if (trickPos > 0) {
    const first = view.currentTrick[0];
    leadSuitIdx = SUIT_RANK[first.card.suit];
    curWinSeat = first.seat;
    curWinSuit = leadSuitIdx;
    curWinRank = first.card.rank - 2;
    initBarriers[leadSuitIdx] |= 1 << curWinRank;

    for (let i = 1; i < trickPos; i++) {
      const p = view.currentTrick[i];
      const s = SUIT_RANK[p.card.suit];
      const r = p.card.rank - 2;
      initBarriers[s] |= 1 << r;
      if (
        cardBeatsCurrent(s, r, curWinSuit, curWinRank, leadSuitIdx, trumpIdx)
      ) {
        curWinSeat = p.seat;
        curWinSuit = s;
        curWinRank = r;
      }
    }
  }

  // Deduplicate equivalent root legal cards (sorted ascending by numericId)
  const sortedLegal = [...legalCards].sort((a, b) => a.numericId - b.numericId);
  const rootCandidates: Card[] = [];
  for (let i = 0; i < sortedLegal.length; i++) {
    const card = sortedLegal[i];
    if (rootCandidates.length > 0) {
      const prev = rootCandidates[rootCandidates.length - 1];
      if (prev.suit === card.suit) {
        const sIdx = SUIT_RANK[card.suit];
        const r1 = prev.rank - 2;
        const r2 = card.rank - 2;
        const betweenMask = ((1 << r2) - 1) ^ ((1 << (r1 + 1)) - 1);
        const barrier = knowledge.allUnseenByMeMask[sIdx] | initBarriers[sIdx];
        if ((barrier & betweenMask) === 0) {
          continue;
        }
      }
    }
    rootCandidates.push(card);
  }

  if (rootCandidates.length === 1) {
    return rootCandidates[0];
  }

  let activeWorlds: readonly CanonicalWorld[];
  const useProbSampling =
    config.deterministicWorldSampling || config.gibbsMcmcWorldSampling;
  const customWorldCap =
    config.worldCountOverride !== undefined
      ? Math.max(1, Math.min(64, Math.floor(config.worldCountOverride)))
      : undefined;

  if (useProbSampling) {
    const wCap =
      customWorldCap !== undefined
        ? Math.min(customWorldCap, worlds.length)
        : worlds.length;
    if (remainingTricks <= 4) {
      activeWorlds = worlds.slice(0, Math.min(wCap, 24));
    } else if (remainingTricks === 5) {
      activeWorlds = worlds.slice(
        0,
        Math.min(wCap, Math.max(6, Math.round(wCap * 0.5))),
      );
    } else if (remainingTricks === 6) {
      activeWorlds = worlds.slice(
        0,
        Math.min(wCap, Math.max(4, Math.round(wCap * 0.35))),
      );
    } else {
      activeWorlds = worlds.slice(
        0,
        Math.min(wCap, Math.max(3, Math.round(wCap * 0.25))),
      );
    }
  } else if (customWorldCap !== undefined) {
    activeWorlds = worlds.slice(0, customWorldCap);
  } else if (config.ultraDeepSearch) {
    if (remainingTricks <= 4) activeWorlds = worlds.slice(0, 8);
    else if (remainingTricks === 5) activeWorlds = worlds.slice(0, 6);
    else if (remainingTricks === 6) activeWorlds = worlds.slice(0, 4);
    else activeWorlds = worlds.slice(0, 2);
  } else if (config.deepEndgameRolloutLeaf) {
    if (remainingTricks <= 5) activeWorlds = worlds.slice(0, 5);
    else if (remainingTricks === 6) activeWorlds = worlds.slice(0, 3);
    else activeWorlds = worlds.slice(0, 2);
  } else if (config.multiWorldEndgame) {
    if (remainingTricks <= 5) activeWorlds = worlds.slice(0, 3);
    else if (remainingTricks === 6) activeWorlds = worlds.slice(0, 2);
    else activeWorlds = worlds.slice(0, 1);
  } else {
    activeWorlds = remainingTricks <= 4 ? worlds : worlds.slice(0, 1);
  }

  let activeWeightSum = 0;
  for (let i = 0; i < activeWorlds.length; i++) {
    activeWeightSum += activeWorlds[i].weight;
  }
  const invActiveWeight = activeWeightSum > 0 ? 1.0 / activeWeightSum : 1.0;

  let maxNodesPerWorld: number;
  if (config.endgameNodeBudgetOverride !== undefined) {
    maxNodesPerWorld = Math.max(1_500, Math.floor(config.endgameNodeBudgetOverride));
  } else if (config.ultraDeepSearch) {
    if (remainingTricks <= 4) {
      maxNodesPerWorld = MAX_NODES_ULTRA_4;
    } else if (remainingTricks === 5) {
      maxNodesPerWorld = MAX_NODES_ULTRA_5;
    } else if (remainingTricks === 6) {
      maxNodesPerWorld = MAX_NODES_ULTRA_6;
    } else {
      maxNodesPerWorld = MAX_NODES_ULTRA_7;
    }
  } else if (config.deepEndgameRolloutLeaf) {
    if (remainingTricks <= 4) {
      maxNodesPerWorld = MAX_NODES_DEEP_4;
    } else if (remainingTricks === 5) {
      maxNodesPerWorld = MAX_NODES_DEEP_5;
    } else if (remainingTricks === 6) {
      maxNodesPerWorld = MAX_NODES_DEEP_6;
    } else {
      maxNodesPerWorld = MAX_NODES_7_TRICKS;
    }
  } else if (remainingTricks <= 4) {
    maxNodesPerWorld = MAX_NODES_4_TRICKS;
  } else if (remainingTricks === 5) {
    maxNodesPerWorld =
      config.multiWorldEndgame && activeWorlds.length > 1
        ? MAX_NODES_5_MULTI
        : MAX_NODES_5_TRICKS;
  } else if (remainingTricks === 6) {
    maxNodesPerWorld =
      config.multiWorldEndgame && activeWorlds.length > 1
        ? MAX_NODES_6_MULTI
        : config.deeperMidgameSearch || config.sevenTrickEndgame
          ? MAX_NODES_6_TRICKS
          : MAX_NODES_5_TRICKS;
  } else {
    maxNodesPerWorld = MAX_NODES_7_TRICKS;
  }

  if (config.zobristFastMaxN && config.endgameNodeBudgetOverride === undefined && remainingTricks >= 5) {
    // Convert Zobrist speedup into ~25% deeper search in 5-7 trick endgames
    maxNodesPerWorld = Math.round(maxNodesPerWorld * 1.25);
  }

  if (useProbSampling && config.endgameNodeBudgetOverride === undefined) {
    if (remainingTricks === 5) {
      maxNodesPerWorld = Math.max(
        12_000,
        Math.min(maxNodesPerWorld, Math.round(240_000 / activeWorlds.length)),
      );
    } else if (remainingTricks === 6) {
      maxNodesPerWorld = Math.max(
        12_000,
        Math.min(maxNodesPerWorld, Math.round(160_000 / activeWorlds.length)),
      );
    } else if (remainingTricks >= 7) {
      maxNodesPerWorld = Math.max(
        10_000,
        Math.min(maxNodesPerWorld, Math.round(90_000 / activeWorlds.length)),
      );
    }
  }

  if (
    config.fastCanonicalMaxN &&
    config.endgameNodeBudgetOverride === undefined &&
    remainingTricks >= 5
  ) {
    maxNodesPerWorld = Math.round(maxNodesPerWorld * 1.35);
  }

  const perCandidateMaxNodes = Math.max(
    1_500,
    Math.floor(maxNodesPerWorld / rootCandidates.length),
  );

  const candidateScores = new Float64Array(rootCandidates.length);
  const cvarRolloutV30 = config.cvarAndSmartRolloutV30;
  const myMode = getPlayerMode(bids[mySeat], view.tricksWon[mySeat], remainingTricks);
  const cvarWeight = cvarRolloutV30 ? getCvarWeightForMode(myMode, bids[mySeat]) : 0;
  const useCvarAgg = cvarRolloutV30 && activeWorlds.length > 1 && cvarWeight > 0;
  const cvarWorldWeights = useCvarAgg
    ? Float64Array.from(activeWorlds, (w) => w.weight * invActiveWeight)
    : null;
  const candWorldUtils = useCvarAgg
    ? Array.from(
        { length: rootCandidates.length },
        () => new Float64Array(activeWorlds.length),
      )
    : null;

  if (config.fastIterativeMaxN || config.fastCanonicalMaxN) {
    const enableUB =
      config.multiWorldEndgame ||
      config.deepEndgameRolloutLeaf ||
      config.ultraDeepSearch;
    const useRollout = config.deepEndgameRolloutLeaf || config.ultraDeepSearch;
    const fastCtx = createFastSolverContext(
      trumpIdx,
      bids,
      view.declarer,
      gameMode,
      lambdaAvg,
      lambdaLead,
      leaderSeat,
      remainingTricks <= 4 ? perCandidateMaxNodes : maxNodesPerWorld,
      enableUB,
      useRollout,
      config.smartDisruptionRollout,
      config.exitCardRolloutAndMatchUtility,
      cvarRolloutV30,
    );
    const outVec = new Float64Array(4);
    const worldCandScores = new Float64Array(rootCandidates.length);
    const iterScores = new Float64Array(rootCandidates.length);
    const useId =
      config.fastIterativeMaxN &&
      !config.fastCanonicalMaxN &&
      remainingTricks >= 5;

    const evalRootCandidate = (
      hands: Int32Array,
      tricksWon: Int32Array,
      card: Card,
      depthLimit: number,
    ): number => {
      const s = SUIT_RANK[card.suit];
      const r = card.rank - 2;
      const rBit = 1 << r;

      hands[mySeat * 4 + s] ^= rBit;
      const prevBarrier = fastCtx.barriersBuf[s];
      fastCtx.barriersBuf[s] = prevBarrier | rBit;

      if (trickPos === 0) {
        maxNFast(
          hands,
          tricksWon,
          remainingTricks,
          leadSeat,
          1,
          s,
          mySeat,
          s,
          r,
          0,
          1,
          depthLimit,
          fastCtx,
          outVec,
          0,
        );
      } else {
        const wins = cardBeatsCurrent(
          s,
          r,
          curWinSuit,
          curWinRank,
          leadSuitIdx,
          trumpIdx,
        );
        const nextWinSeat = wins ? mySeat : curWinSeat;
        const nextWinSuit = wins ? s : curWinSuit;
        const nextWinRank = wins ? r : curWinRank;

        if (trickPos < 3) {
          maxNFast(
            hands,
            tricksWon,
            remainingTricks,
            leadSeat,
            trickPos + 1,
            leadSuitIdx,
            nextWinSeat,
            nextWinSuit,
            nextWinRank,
            0,
            1,
            depthLimit,
            fastCtx,
            outVec,
            0,
          );
        } else {
          tricksWon[nextWinSeat]++;
          fastCtx.barriersBuf[4] = 0;
          fastCtx.barriersBuf[5] = 0;
          fastCtx.barriersBuf[6] = 0;
          fastCtx.barriersBuf[7] = 0;
          maxNFast(
            hands,
            tricksWon,
            remainingTricks - 1,
            nextWinSeat,
            0,
            0,
            nextWinSeat,
            0,
            -1,
            4,
            1,
            depthLimit - 1,
            fastCtx,
            outVec,
            0,
          );
          tricksWon[nextWinSeat]--;
        }
      }

      hands[mySeat * 4 + s] ^= rBit;
      fastCtx.barriersBuf[s] = prevBarrier;
      return outVec[mySeat];
    };

    for (let wIdx = 0; wIdx < activeWorlds.length; wIdx++) {
      const world = activeWorlds[wIdx];
      const weight =
        activeWorlds.length === 1 ? 1.0 : world.weight * invActiveWeight;

      fastCtx.fastTT.clear();
      fastCtx.barriersBuf[0] = initBarriers[0];
      fastCtx.barriersBuf[1] = initBarriers[1];
      fastCtx.barriersBuf[2] = initBarriers[2];
      fastCtx.barriersBuf[3] = initBarriers[3];

      const hands = new Int32Array(world.hands);
      const tricksWon = new Int32Array(view.tricksWon);

      if (!useId) {
        fastCtx.maxNodes = perCandidateMaxNodes;
        for (let cIdx = 0; cIdx < rootCandidates.length; cIdx++) {
          fastCtx.budgetHit = false;
          fastCtx.nodesVisited = 0;
          const u = evalRootCandidate(
            hands,
            tricksWon,
            rootCandidates[cIdx],
            remainingTricks,
          );
          if (candWorldUtils !== null) {
            candWorldUtils[cIdx][wIdx] = u;
          } else {
            candidateScores[cIdx] += weight * u;
          }
        }
      } else {
        fastCtx.maxNodes = maxNodesPerWorld;
        fastCtx.budgetHit = false;
        fastCtx.nodesVisited = 0;
        const maxDepth = remainingTricks - 1;
        let hasCommitted = false;

        for (let d = 1; d <= maxDepth; d++) {
          if (d >= 2) {
            const thresh = d >= maxDepth ? 0.7 : 0.55;
            if (fastCtx.nodesVisited > fastCtx.maxNodes * thresh) break;
          }

          for (let cIdx = 0; cIdx < rootCandidates.length; cIdx++) {
            iterScores[cIdx] = evalRootCandidate(
              hands,
              tricksWon,
              rootCandidates[cIdx],
              d,
            );
            if (fastCtx.budgetHit && d >= 2) break;
          }

          if (!fastCtx.budgetHit || !hasCommitted) {
            for (let cIdx = 0; cIdx < rootCandidates.length; cIdx++) {
              worldCandScores[cIdx] = iterScores[cIdx];
            }
            hasCommitted = true;
          }
          if (fastCtx.budgetHit) break;
        }

        for (let cIdx = 0; cIdx < rootCandidates.length; cIdx++) {
          if (candWorldUtils !== null) {
            candWorldUtils[cIdx][wIdx] = worldCandScores[cIdx];
          } else {
            candidateScores[cIdx] += weight * worldCandScores[cIdx];
          }
        }
      }
    }
  } else {
    for (let wIdx = 0; wIdx < activeWorlds.length; wIdx++) {
      const world = activeWorlds[wIdx];
      const weight =
        activeWorlds.length === 1 ? 1.0 : world.weight * invActiveWeight;

      const ctx: SolverContext = {
        trumpIdx,
        bids,
        declarer: view.declarer,
        gameMode,
        lambdaAvg,
        lambdaLead,
        leaderSeat,
        tt: new Map<string, Float64Array>(),
        ztt: config.zobristFastMaxN ? new Map<bigint, Float64Array>() : null,
        useZobrist: config.zobristFastMaxN,
        maxNodes: perCandidateMaxNodes,
        enableUpperBoundPruning:
          config.multiWorldEndgame ||
          config.deepEndgameRolloutLeaf ||
          config.ultraDeepSearch,
        useRolloutLeaf: config.deepEndgameRolloutLeaf || config.ultraDeepSearch,
        disruptionAware: config.smartDisruptionRollout,
        exitCardAware: config.exitCardRolloutAndMatchUtility,
        smartRolloutV30: cvarRolloutV30,
        nodesVisited: 0,
        budgetHit: false,
      };

      const hands = new Int32Array(world.hands);
      const tricksWon = new Int32Array(view.tricksWon);
      const barriers = new Int32Array(initBarriers);

      for (let cIdx = 0; cIdx < rootCandidates.length; cIdx++) {
        const card = rootCandidates[cIdx];
        const s = SUIT_RANK[card.suit];
        const r = card.rank - 2;
        const rBit = 1 << r;

        hands[mySeat * 4 + s] ^= rBit;
        const prevBarrier = barriers[s];
        barriers[s] = prevBarrier | rBit;

        // Reset per-root budget share if needed while keeping total deterministic
        ctx.budgetHit = false;
        ctx.nodesVisited = 0;

        let vec: Float64Array;
        if (trickPos === 0) {
          vec = maxN(
            hands,
            tricksWon,
            remainingTricks,
            leadSeat,
            1,
            s,
            mySeat,
            s,
            r,
            barriers,
            ctx,
          );
        } else {
          const wins = cardBeatsCurrent(
            s,
            r,
            curWinSuit,
            curWinRank,
            leadSuitIdx,
            trumpIdx,
          );
          const nextWinSeat = wins ? mySeat : curWinSeat;
          const nextWinSuit = wins ? s : curWinSuit;
          const nextWinRank = wins ? r : curWinRank;

          if (trickPos < 3) {
            vec = maxN(
              hands,
              tricksWon,
              remainingTricks,
              leadSeat,
              trickPos + 1,
              leadSuitIdx,
              nextWinSeat,
              nextWinSuit,
              nextWinRank,
              barriers,
              ctx,
            );
          } else {
            tricksWon[nextWinSeat]++;
            const emptyBarriers = new Int32Array(4);
            vec = maxN(
              hands,
              tricksWon,
              remainingTricks - 1,
              nextWinSeat,
              0,
              0,
              nextWinSeat,
              0,
              -1,
              emptyBarriers,
              ctx,
            );
            tricksWon[nextWinSeat]--;
          }
        }

        hands[mySeat * 4 + s] ^= rBit;
        barriers[s] = prevBarrier;

        if (candWorldUtils !== null) {
          candWorldUtils[cIdx][wIdx] = vec[mySeat];
        } else {
          candidateScores[cIdx] += weight * vec[mySeat];
        }
      }
    }
  }

  if (candWorldUtils !== null && cvarWorldWeights !== null) {
    for (let cIdx = 0; cIdx < rootCandidates.length; cIdx++) {
      candidateScores[cIdx] = aggregateWorldUtilities(
        candWorldUtils[cIdx],
        cvarWorldWeights,
        activeWorlds.length,
        cvarWeight,
      );
    }
  }

  let bestIdx = 0;
  let bestScore = candidateScores[0];
  for (let i = 1; i < rootCandidates.length; i++) {
    // Strictly greater preserves ascending canonical numericId tie-breaking
    if (candidateScores[i] > bestScore + 1e-12) {
      bestScore = candidateScores[i];
      bestIdx = i;
    }
  }

  return rootCandidates[bestIdx];
}
