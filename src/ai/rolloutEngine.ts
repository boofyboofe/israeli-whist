import { calculatePlayerScore, type GameMode, type Seat } from '../engine';
import {
  highestRankIdxFromMask,
  lowestRankIdxFromMask,
  popcount13,
} from './knowledge';
import { getPlayerMode, type PlayerMode } from './types';

export function cardBeatsBit(
  suitIdx: number,
  rankIdx: number,
  curWinSuit: number,
  curWinRank: number,
  leadSuitIdx: number,
  trumpIdx: number,
): boolean {
  if (suitIdx === curWinSuit) return rankIdx > curWinRank;
  if (suitIdx === trumpIdx && curWinSuit !== trumpIdx) return true;
  if (curWinSuit === trumpIdx) return false;
  return suitIdx === leadSuitIdx && curWinSuit !== leadSuitIdx;
}

/**
 * Smart deterministic card policy for full-round PIMC rollouts,
 * rollout bidding, and MaxN leaf evaluations.
 * Includes:
 * - Third hand high / second hand low for SEEKING
 * - Boss-card cashing and declarer trump-drawing on lead
 * - Forced-win highest-card dumping in 4th seat for AVOIDING
 * - Safe low lead selection for AVOIDING
 */
export function pickSmartRolloutCard(
  hands: Int32Array,
  seat: Seat,
  trickPos: number,
  leadSuitIdx: number,
  curWinSuit: number,
  curWinRank: number,
  trumpIdx: number,
  mode: PlayerMode,
  isDeclarer: boolean,
  remainingTricks: number,
  disruptionAware: boolean = false,
  bids?: readonly [number, number, number, number],
  won?: ArrayLike<number>,
  curWinSeat: number = -1,
  exitCardAware: boolean = false,
  smartRolloutV30: boolean = false,
): { s: number; r: number } {
  const base = seat * 4;
  const seeking = mode === 'SEEKING' || mode === 'SALVAGE_SEEKING';

  // Detect live 0-bidder opponents (bid === 0 && won === 0) when disruptionAware is enabled
  let hasLiveZeroOpp = false;
  let curWinIsLiveZero = false;
  let z0 = false;
  let z1 = false;
  let z2 = false;
  let z3 = false;
  if (disruptionAware && bids !== undefined && won !== undefined) {
    if (seat !== 0 && bids[0] === 0 && won[0] === 0) {
      z0 = true;
      hasLiveZeroOpp = true;
    }
    if (seat !== 1 && bids[1] === 0 && won[1] === 0) {
      z1 = true;
      hasLiveZeroOpp = true;
    }
    if (seat !== 2 && bids[2] === 0 && won[2] === 0) {
      z2 = true;
      hasLiveZeroOpp = true;
    }
    if (seat !== 3 && bids[3] === 0 && won[3] === 0) {
      z3 = true;
      hasLiveZeroOpp = true;
    }
    if (curWinSeat >= 0) {
      curWinIsLiveZero =
        (curWinSeat === 0 && z0) ||
        (curWinSeat === 1 && z1) ||
        (curWinSeat === 2 && z2) ||
        (curWinSeat === 3 && z3);
    }
  }

  // Leading
  if (trickPos === 0) {
    // Compute opponents' combined suit masks for boss detection
    const oppMasks0 =
      (seat === 0 ? 0 : hands[0]) |
      (seat === 1 ? 0 : hands[4]) |
      (seat === 2 ? 0 : hands[8]) |
      (seat === 3 ? 0 : hands[12]);
    const oppMasks1 =
      (seat === 0 ? 0 : hands[1]) |
      (seat === 1 ? 0 : hands[5]) |
      (seat === 2 ? 0 : hands[9]) |
      (seat === 3 ? 0 : hands[13]);
    const oppMasks2 =
      (seat === 0 ? 0 : hands[2]) |
      (seat === 1 ? 0 : hands[6]) |
      (seat === 2 ? 0 : hands[10]) |
      (seat === 3 ? 0 : hands[14]);
    const oppMasks3 =
      (seat === 0 ? 0 : hands[3]) |
      (seat === 1 ? 0 : hands[7]) |
      (seat === 2 ? 0 : hands[11]) |
      (seat === 3 ? 0 : hands[15]);
    const oppSuits = [oppMasks0, oppMasks1, oppMasks2, oppMasks3];

    if (seeking) {
      const myNeeded =
        bids !== undefined && won !== undefined
          ? bids[seat] - won[seat]
          : 2;

      // 1. Declarer/strong trump draw if holding >= 2 trumps and opponents still have trumps
      if (
        trumpIdx >= 0 &&
        isDeclarer &&
        oppSuits[trumpIdx] !== 0 &&
        popcount13(hands[base + trumpIdx]) >= 2
      ) {
        const tm = hands[base + trumpIdx];
        const tHi = highestRankIdxFromMask(tm);
        const oppTHi = highestRankIdxFromMask(oppSuits[trumpIdx]);
        // v30: refrain from drawing trumps into opponent master trump when needing only 1 trick
        const v30Block = smartRolloutV30 && myNeeded === 1 && tHi < oppTHi;
        if (!v30Block && (tHi > oppTHi || popcount13(tm) >= 4)) {
          return { s: trumpIdx, r: tHi };
        }
      }

      // 2. Cash any boss card (strictly above all opponents in suit)
      const holdNonTrumpBossForExit =
        exitCardAware &&
        myNeeded === 1 &&
        remainingTricks >= 3 &&
        trumpIdx >= 0 &&
        oppSuits[trumpIdx] !== 0;
      let bestBossS = -1;
      let bestBossR = -1;
      let bestBossScore = -Infinity;
      for (let s = 0; s < 4; s++) {
        const m = hands[base + s];
        if (m === 0) continue;
        // v21: avoid prematurely cashing a non-trump boss when needing only 1 trick and opponents hold trumps
        if (holdNonTrumpBossForExit && s !== trumpIdx) continue;
        const hi = highestRankIdxFromMask(m);
        const oppHi = highestRankIdxFromMask(oppSuits[s]);
        if (hi > oppHi && oppSuits[s] !== 0) {
          let sc = (s === trumpIdx ? 2 : 0) + (oppHi >= 0 ? 1 : 0) + hi * 0.1;
          // v30: penalize cashing a non-trump boss if an opponent is void in s and holds trump
          if (smartRolloutV30 && trumpIdx >= 0 && s !== trumpIdx) {
            for (let opp = 0; opp < 4; opp++) {
              if (opp === seat) continue;
              if (hands[opp * 4 + s] === 0 && hands[opp * 4 + trumpIdx] !== 0) {
                sc -= 3.5;
                break;
              }
            }
          }
          if (sc > bestBossScore) {
            bestBossScore = sc;
            bestBossS = s;
            bestBossR = hi;
          }
        }
      }
      if (bestBossS >= 0) {
        return { s: bestBossS, r: bestBossR };
      }

      // 2b. v17: SEEKING without a boss — attack a live 0-bidder with a low card they can be forced to win
      if (hasLiveZeroOpp) {
        let atkS = -1;
        let atkR = -1;
        let bestAtk = -Infinity;
        for (let s = 0; s < 4; s++) {
          if (s === trumpIdx) continue;
          const m = hands[base + s];
          if (m === 0) continue;
          const lo = lowestRankIdxFromMask(m);
          if (lo > 6) continue;
          const zMask =
            (z0 ? hands[s] : 0) |
            (z1 ? hands[4 + s] : 0) |
            (z2 ? hands[8 + s] : 0) |
            (z3 ? hands[12 + s] : 0);
          if (zMask === 0) continue;
          const zHi = highestRankIdxFromMask(zMask);
          const atkScore = (zHi > lo ? 12 : 4) - lo;
          if (atkScore > bestAtk) {
            bestAtk = atkScore;
            atkS = s;
            atkR = lo;
          }
        }
        if (atkS >= 0) {
          return { s: atkS, r: atkR };
        }
      }

      // 3. Fallback: lead highest card from strongest/longest non-trump suit (or trump)
      let bestS = -1;
      let bestR = -1;
      let bestMetric = -Infinity;
      for (let s = 0; s < 4; s++) {
        const m = hands[base + s];
        if (m === 0) continue;
        const hi = highestRankIdxFromMask(m);
        const len = popcount13(m);
        const metric = hi * 0.6 + len * 1.2 + (s === trumpIdx ? 0.5 : 0);
        if (metric > bestMetric) {
          bestMetric = metric;
          bestS = s;
          bestR = hi;
        }
      }
      return { s: bestS, r: bestR };
    } else {
      // AVOIDING lead: lowest card in a non-trump suit where opponents hold higher cards
      let bestS = -1;
      let bestR = 99;
      let bestMetric = Infinity;
      for (let s = 0; s < 4; s++) {
        const m = hands[base + s];
        if (m === 0) continue;
        const lo = lowestRankIdxFromMask(m);
        const hi = highestRankIdxFromMask(m);
        const oppHi = highestRankIdxFromMask(oppSuits[s]);
        const safeBonus = oppHi > lo ? -8 : oppSuits[s] === 0 ? 12 : 4;
        // v21: prefer a true exit suit where opponents hold higher cards and we do NOT hold the boss
        const exitBonus = exitCardAware
          ? oppHi > lo && hi <= oppHi
            ? -4
            : hi > oppHi
              ? 4
              : 0
          : 0;
        const trumpPen = s === trumpIdx ? 10 : 0;
        let zeroAtkBonus = 0;
        if (hasLiveZeroOpp && s !== trumpIdx) {
          const zMask =
            (z0 ? hands[s] : 0) |
            (z1 ? hands[4 + s] : 0) |
            (z2 ? hands[8 + s] : 0) |
            (z3 ? hands[12 + s] : 0);
          if (zMask !== 0) {
            zeroAtkBonus = highestRankIdxFromMask(zMask) > lo ? -5 : -2;
          }
        }
        const metric = lo + safeBonus + exitBonus + trumpPen + zeroAtkBonus;
        if (metric < bestMetric) {
          bestMetric = metric;
          bestS = s;
          bestR = lo;
        }
      }
      return { s: bestS, r: bestR };
    }
  }

  // Following suit
  const followMask = hands[base + leadSuitIdx];
  if (followMask !== 0) {
    if (curWinSuit === leadSuitIdx) {
      const aboveMask = followMask & ~((1 << (curWinRank + 1)) - 1);
      const belowMask = followMask & ((1 << curWinRank) - 1);

      if (seeking) {
        if (aboveMask !== 0) {
          if (trickPos === 3) {
            // 4th seat: cheapest winner
            return { s: leadSuitIdx, r: lowestRankIdxFromMask(aboveMask) };
          }
          if (trickPos === 2) {
            // 3rd hand high when current winner is below Queen (rankIdx 10)
            if (curWinRank < 10) {
              return { s: leadSuitIdx, r: highestRankIdxFromMask(aboveMask) };
            }
            return { s: leadSuitIdx, r: lowestRankIdxFromMask(aboveMask) };
          }
          // 2nd seat (trickPos === 1): second hand low unless cheap winner
          const cheapest = lowestRankIdxFromMask(aboveMask);
          if (
            curWinRank <= 6 &&
            cheapest >= 11 &&
            popcount13(followMask) >= 2 &&
            remainingTricks > 2
          ) {
            return { s: leadSuitIdx, r: lowestRankIdxFromMask(followMask) };
          }
          return { s: leadSuitIdx, r: cheapest };
        }
        return { s: leadSuitIdx, r: lowestRankIdxFromMask(followMask) };
      } else {
        // AVOIDING
        if (belowMask !== 0) {
          // v17: When a live 0-bidder is currently winning, play highest losing card (never rescue!)
          return { s: leadSuitIdx, r: highestRankIdxFromMask(belowMask) };
        }
        // Forced to win: in 4th seat (or guaranteed win), dump HIGHEST card to shed future danger!
        // v17: if overtaking a live 0-bidder in 2nd/3rd seat, still duck low if anyone behind can overtake
        if (trickPos === 3) {
          return {
            s: leadSuitIdx,
            r: curWinIsLiveZero
              ? lowestRankIdxFromMask(followMask)
              : highestRankIdxFromMask(followMask),
          };
        }
        // In 2nd/3rd seat, check if even our lowest beats all remaining seats in leadSuitIdx
        const lo = lowestRankIdxFromMask(followMask);
        let maxRemRank = -1;
        const leadSeat = (seat - trickPos + 4) & 3;
        for (let pos = trickPos + 1; pos < 4; pos++) {
          const remSeat = (leadSeat + pos) & 3;
          const remMask = hands[remSeat * 4 + leadSuitIdx];
          if (remMask !== 0) {
            const rh = highestRankIdxFromMask(remMask);
            if (rh > maxRemRank) maxRemRank = rh;
          }
        }
        const canBeOvertaken = maxRemRank > lo;
        if (smartRolloutV30 && canBeOvertaken && !curWinIsLiveZero) {
          // v30: Unblock by shedding the HIGHEST card still strictly below maxRemRank
          const underRemMask = followMask & ((1 << maxRemRank) - 1);
          if (underRemMask !== 0) {
            return {
              s: leadSuitIdx,
              r: highestRankIdxFromMask(underRemMask),
            };
          }
        }
        return {
          s: leadSuitIdx,
          r:
            canBeOvertaken || curWinIsLiveZero
              ? lo
              : highestRankIdxFromMask(followMask),
        };
      }
    } else {
      // Already trumped (and leadSuitIdx !== trumpIdx): cannot win by following suit
      return {
        s: leadSuitIdx,
        r: seeking
          ? lowestRankIdxFromMask(followMask)
          : highestRankIdxFromMask(followMask),
      };
    }
  }

  // Void in lead suit
  if (seeking) {
    if (trumpIdx >= 0) {
      const tMask = hands[base + trumpIdx];
      if (tMask !== 0) {
        if (curWinSuit !== trumpIdx) {
          return { s: trumpIdx, r: lowestRankIdxFromMask(tMask) };
        }
        const overTrump = tMask & ~((1 << (curWinRank + 1)) - 1);
        if (overTrump !== 0) {
          return { s: trumpIdx, r: lowestRankIdxFromMask(overTrump) };
        }
      }
    }
    // Discard lowest non-trump card (v30: preserve guarded K / guarded Q when honor-free loser exists)
    let bestSuit = -1;
    let bestRank = 99;
    let bestDiscardCost = Infinity;
    for (let s = 0; s < 4; s++) {
      if (s === trumpIdx) continue;
      const m = hands[base + s];
      if (m === 0) continue;
      const lr = lowestRankIdxFromMask(m);
      let cost = lr;
      if (smartRolloutV30) {
        const len = popcount13(m);
        const hasA = (m & (1 << 12)) !== 0;
        const hasK = (m & (1 << 11)) !== 0;
        const hasQ = (m & (1 << 10)) !== 0;
        if (len === 2 && hasK && !hasA) cost += 15;
        else if (len === 3 && hasQ && !hasA && !hasK) cost += 10;
      }
      if (cost < bestDiscardCost) {
        bestDiscardCost = cost;
        bestRank = lr;
        bestSuit = s;
      }
    }
    if (bestSuit >= 0) return { s: bestSuit, r: bestRank };
    return { s: trumpIdx, r: lowestRankIdxFromMask(hands[base + trumpIdx]) };
  }

  // AVOIDING & void: never ruff if non-trump available; slough highest-danger non-trump
  let bestSloughS = -1;
  let bestSloughR = -1;
  let bestDanger = -Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === trumpIdx) continue;
    const m = hands[base + s];
    if (m === 0) continue;
    const hr = highestRankIdxFromMask(m);
    const len = popcount13(m);
    const danger = hr * 3 + (len <= 2 ? 6 : 0);
    if (danger > bestDanger) {
      bestDanger = danger;
      bestSloughS = s;
      bestSloughR = hr;
    }
  }
  if (bestSloughS >= 0) {
    return { s: bestSloughS, r: bestSloughR };
  }

  // Only trumps left
  const tm = hands[base + trumpIdx];
  if (curWinSuit === trumpIdx) {
    const underTrump = tm & ((1 << curWinRank) - 1);
    if (underTrump !== 0) {
      return { s: trumpIdx, r: highestRankIdxFromMask(underTrump) };
    }
  }
  // Forced to win with trump in 4th seat -> dump highest trump (unless rescuing live 0-bidder)
  return {
    s: trumpIdx,
    r:
      trickPos === 3 && !curWinIsLiveZero
        ? highestRankIdxFromMask(tm)
        : lowestRankIdxFromMask(tm),
  };
}

/**
 * Pure deterministic full-round rollout returning final tricksWon [w0, w1, w2, w3].
 */
export function rolloutTricksWon(
  sourceHands: Int32Array,
  sourceTricksWon: ArrayLike<number>,
  remainingTricksInit: number,
  leadSeatInit: number,
  trickPosInit: number,
  leadSuitInit: number,
  curWinSeatInit: number,
  curWinSuitInit: number,
  curWinRankInit: number,
  trumpIdx: number,
  bids: readonly [number, number, number, number],
  declarer: number | null,
  disruptionAware: boolean = false,
  exitCardAware: boolean = false,
  smartRolloutV30: boolean = false,
): [number, number, number, number] {
  const hands = new Int32Array(sourceHands);
  const won: [number, number, number, number] = [
    sourceTricksWon[0],
    sourceTricksWon[1],
    sourceTricksWon[2],
    sourceTricksWon[3],
  ];

  let rem = remainingTricksInit;
  let leadSeat = leadSeatInit;
  let trickPos = trickPosInit;
  let leadSuit = leadSuitInit;
  let winSeat = curWinSeatInit;
  let winSuit = curWinSuitInit;
  let winRank = curWinRankInit;

  // Finish in-progress trick first if needed
  if (trickPos > 0 && rem > 0) {
    for (let pos = trickPos; pos < 4; pos++) {
      const seat = ((leadSeat + pos) & 3) as Seat;
      const mode = getPlayerMode(bids[seat], won[seat], rem);
      const move = pickSmartRolloutCard(
        hands,
        seat,
        pos,
        leadSuit,
        winSuit,
        winRank,
        trumpIdx,
        mode,
        seat === declarer,
        rem,
        disruptionAware,
        bids,
        won,
        winSeat,
        exitCardAware,
        smartRolloutV30,
      );
      hands[seat * 4 + move.s] ^= 1 << move.r;
      if (
        cardBeatsBit(move.s, move.r, winSuit, winRank, leadSuit, trumpIdx)
      ) {
        winSeat = seat;
        winSuit = move.s;
        winRank = move.r;
      }
    }
    won[winSeat]++;
    leadSeat = winSeat;
    rem--;
  }

  // Play all remaining full tricks
  while (rem > 0) {
    let curLeadSuit = 0;
    let curWinSeat = leadSeat;
    let curWinSuit = 0;
    let curWinRank = -1;

    for (let pos = 0; pos < 4; pos++) {
      const seat = ((leadSeat + pos) & 3) as Seat;
      const mode = getPlayerMode(bids[seat], won[seat], rem);
      const move = pickSmartRolloutCard(
        hands,
        seat,
        pos,
        curLeadSuit,
        curWinSuit,
        curWinRank,
        trumpIdx,
        mode,
        seat === declarer,
        rem,
        disruptionAware,
        bids,
        won,
        curWinSeat,
        exitCardAware,
        smartRolloutV30,
      );
      hands[seat * 4 + move.s] ^= 1 << move.r;
      if (pos === 0) {
        curLeadSuit = move.s;
        curWinSeat = seat;
        curWinSuit = move.s;
        curWinRank = move.r;
      } else if (
        cardBeatsBit(
          move.s,
          move.r,
          curWinSuit,
          curWinRank,
          curLeadSuit,
          trumpIdx,
        )
      ) {
        curWinSeat = seat;
        curWinSuit = move.s;
        curWinRank = move.r;
      }
    }

    won[curWinSeat]++;
    leadSeat = curWinSeat;
    rem--;
  }

  return won;
}

/**
 * Pure deterministic full-round rollout from any mid-trick or start-of-trick state
 * down to Trick 13. Returns exact final round scores [s0, s1, s2, s3].
 */
export function rolloutToEnd(
  sourceHands: Int32Array,
  sourceTricksWon: ArrayLike<number>,
  remainingTricksInit: number,
  leadSeatInit: number,
  trickPosInit: number,
  leadSuitInit: number,
  curWinSeatInit: number,
  curWinSuitInit: number,
  curWinRankInit: number,
  trumpIdx: number,
  bids: readonly [number, number, number, number],
  declarer: number | null,
  gameMode: GameMode,
  disruptionAware: boolean = false,
  exitCardAware: boolean = false,
  smartRolloutV30: boolean = false,
): [number, number, number, number] {
  const won = rolloutTricksWon(
    sourceHands,
    sourceTricksWon,
    remainingTricksInit,
    leadSeatInit,
    trickPosInit,
    leadSuitInit,
    curWinSeatInit,
    curWinSuitInit,
    curWinRankInit,
    trumpIdx,
    bids,
    declarer,
    disruptionAware,
    exitCardAware,
    smartRolloutV30,
  );

  return [
    calculatePlayerScore(bids[0], won[0], gameMode),
    calculatePlayerScore(bids[1], won[1], gameMode),
    calculatePlayerScore(bids[2], won[2], gameMode),
    calculatePlayerScore(bids[3], won[3], gameMode),
  ];
}
