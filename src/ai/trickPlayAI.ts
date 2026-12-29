import {
  SUIT_RANK,
  calculatePlayerScore,
  getLegalCards,
  type Card,
  type GameMode,
  type PlayerView,
  type Seat,
  type Suit,
  type Trump,
} from '../engine';
import { buildCanonicalWorlds, buildCardBeliefs } from './beliefs';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import { solveEndgame } from './endgameSolver';
import {
  buildExactKnowledge,
  cloneKnowledgeWithCardPlayed,
  highestRankIdxFromMask,
  lowestRankIdxFromMask,
  popcount13,
} from './knowledge';
import { pickSmartRolloutCard, rolloutToEnd } from './rolloutEngine';
import { aggregateWorldUtilities, getCvarWeightForMode } from './riskAggregation';
import { estimateTrickDistributionFromMasks } from './trickEstimator';
import {
  getPlayerMode,
  getUtilityWeights,
  type ExactKnowledge,
  type PlayerMode,
  type TrickDistribution,
} from './types';

function cardBeats(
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
 * Fast deterministic opponent response policy used inside 1-trick lookahead
 * for tricks 1..8 (Regime B).
 */
function chooseFastOpponentMove(
  hands: Int32Array,
  seat: Seat,
  mode: PlayerMode,
  leadSuitIdx: number,
  curWinSuit: number,
  curWinRank: number,
  trumpIdx: number,
): { suitIdx: number; rankIdx: number } {
  const seeking = mode === 'SEEKING' || mode === 'SALVAGE_SEEKING';
  const followMask = hands[seat * 4 + leadSuitIdx];

  if (followMask !== 0) {
    // Must follow suit
    const canBeatInSuit = curWinSuit === leadSuitIdx;
    if (canBeatInSuit) {
      const aboveMask = followMask & ~((1 << (curWinRank + 1)) - 1);
      const belowMask = followMask & ((1 << curWinRank) - 1);
      if (seeking) {
        if (aboveMask !== 0) {
          return {
            suitIdx: leadSuitIdx,
            rankIdx: lowestRankIdxFromMask(aboveMask),
          };
        }
        return {
          suitIdx: leadSuitIdx,
          rankIdx: lowestRankIdxFromMask(followMask),
        };
      } else {
        // Avoiding: play highest losing card; if forced to win, cheapest winner
        if (belowMask !== 0) {
          return {
            suitIdx: leadSuitIdx,
            rankIdx: highestRankIdxFromMask(belowMask),
          };
        }
        return {
          suitIdx: leadSuitIdx,
          rankIdx: lowestRankIdxFromMask(followMask),
        };
      }
    } else {
      // Already trumped by someone else (leadSuit !== trump): cannot win by following suit
      if (seeking) {
        return {
          suitIdx: leadSuitIdx,
          rankIdx: lowestRankIdxFromMask(followMask),
        };
      }
      // Avoiding: shed highest losing card in lead suit
      return {
        suitIdx: leadSuitIdx,
        rankIdx: highestRankIdxFromMask(followMask),
      };
    }
  }

  // Void in lead suit
  if (seeking) {
    // Try to ruff / over-ruff with cheapest winning trump
    if (trumpIdx >= 0) {
      const tMask = hands[seat * 4 + trumpIdx];
      if (tMask !== 0) {
        if (curWinSuit !== trumpIdx) {
          return {
            suitIdx: trumpIdx,
            rankIdx: lowestRankIdxFromMask(tMask),
          };
        }
        const overTrump = tMask & ~((1 << (curWinRank + 1)) - 1);
        if (overTrump !== 0) {
          return {
            suitIdx: trumpIdx,
            rankIdx: lowestRankIdxFromMask(overTrump),
          };
        }
      }
    }
    // Cannot win: discard lowest non-trump card (or lowest trump if only trumps left)
    let bestSuit = -1;
    let bestRank = 99;
    for (let s = 0; s < 4; s++) {
      if (s === trumpIdx) continue;
      const m = hands[seat * 4 + s];
      if (m === 0) continue;
      const lr = lowestRankIdxFromMask(m);
      if (lr < bestRank) {
        bestRank = lr;
        bestSuit = s;
      }
    }
    if (bestSuit >= 0) {
      return { suitIdx: bestSuit, rankIdx: bestRank };
    }
    const tMask = hands[seat * 4 + trumpIdx];
    return { suitIdx: trumpIdx, rankIdx: lowestRankIdxFromMask(tMask) };
  }

  // Avoiding & void: NEVER ruff if non-trump available; slough highest-danger card
  let bestSloughSuit = -1;
  let bestSloughRank = -1;
  let bestDanger = -Infinity;
  for (let s = 0; s < 4; s++) {
    if (s === trumpIdx) continue;
    const m = hands[seat * 4 + s];
    if (m === 0) continue;
    const hr = highestRankIdxFromMask(m);
    const len = popcount13(m);
    const danger = hr * 3 + (len <= 2 ? 6 : 0);
    if (danger > bestDanger) {
      bestDanger = danger;
      bestSloughSuit = s;
      bestSloughRank = hr;
    }
  }
  if (bestSloughSuit >= 0) {
    return { suitIdx: bestSloughSuit, rankIdx: bestSloughRank };
  }

  // Only trumps left: play highest under-trump if possible, else lowest trump
  const tMask = hands[seat * 4 + trumpIdx];
  if (curWinSuit === trumpIdx) {
    const underTrump = tMask & ((1 << curWinRank) - 1);
    if (underTrump !== 0) {
      return {
        suitIdx: trumpIdx,
        rankIdx: highestRankIdxFromMask(underTrump),
      };
    }
  }
  return { suitIdx: trumpIdx, rankIdx: lowestRankIdxFromMask(tMask) };
}

/**
 * Expected final round score for a player given tricks already won and
 * estimated remaining tricks distribution.
 */
function expectedRemainingScore(
  bid: number,
  tricksAlreadyWon: number,
  dist: TrickDistribution,
  gameMode: GameMode,
  remainingAfterTrick: number,
): number {
  if (bid === 0 && tricksAlreadyWon === 0) {
    const p0 = dist.pZero;
    const makeScore = calculatePlayerScore(0, 0, gameMode);
    let failTail = 0;
    for (let k = 1; k <= remainingAfterTrick; k++) {
      failTail += dist.probs[k];
    }
    let failEV = 0;
    if (failTail > 1e-12) {
      for (let k = 1; k <= remainingAfterTrick; k++) {
        failEV +=
          (dist.probs[k] / failTail) * calculatePlayerScore(0, k, gameMode);
      }
    } else {
      failEV = calculatePlayerScore(0, 1, gameMode);
    }
    return p0 * makeScore + (1 - p0) * failEV;
  }

  let ev = 0;
  for (let k = 0; k <= remainingAfterTrick; k++) {
    const pk = dist.probs[k];
    if (pk > 0) {
      ev += pk * calculatePlayerScore(bid, tricksAlreadyWon + k, gameMode);
    }
  }
  return ev;
}

/**
 * Estimate immediate disruption value when `winner` (an opponent) wins this trick.
 */
function opponentDisruptionScore(
  winner: Seat,
  view: PlayerView,
  remainingBeforeTrick: number,
  gameMode: GameMode,
  lambdaAvg: number,
  lambdaLead: number,
  leaderSeat: Seat | null,
): number {
  if (winner === view.mySeat) return 0;
  const oppBid = view.bids[winner] ?? 0;
  const oppWonBefore = view.tricksWon[winner];
  const oppMode = getPlayerMode(oppBid, oppWonBefore, remainingBeforeTrick);

  let oppDelta = 0;
  if (oppMode === 'AVOIDING_EXACT') {
    if (oppBid === 0) {
      // Busting a 0-bidder is a massive -100 (Down) or -75 (Up) swing!
      oppDelta = -(calculatePlayerScore(0, 0, gameMode) + 50);
    } else {
      oppDelta = -(oppBid * oppBid + 20);
    }
  } else if (oppMode === 'AVOIDING_OVER') {
    oppDelta = -10;
  } else if (oppMode === 'SALVAGE_SEEKING') {
    oppDelta = 10;
  } else {
    // SEEKING
    oppDelta = 6;
  }

  const weight = lambdaAvg / 3 + (winner === leaderSeat ? lambdaLead : 0);
  // Negative oppDelta is GOOD for us
  return -weight * oppDelta;
}

/**
 * Regime B: 1-trick lookahead across {W1, W2, W3} + 4-mode contract-aware
 * tactical & opponent-disruption evaluator for tricks 1..8.
 */
function chooseMidgameCard(
  view: PlayerView,
  legalCards: readonly Card[],
  knowledge: ExactKnowledge,
  config: AiConfig,
): Card {
  const mySeat = view.mySeat;
  const trump: Trump = view.currentTrump ?? 'NT';
  const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];
  const gameMode: GameMode = view.gameMode ?? 'down';
  const remainingTricks = 13 - view.completedTricks.length;
  const myBid = view.bids[mySeat] ?? 0;
  const myWon = view.tricksWon[mySeat];
  const myMode = getPlayerMode(myBid, myWon, remainingTricks);
  const myNeeded = Math.max(0, myBid - myWon);

  const beliefs = buildCardBeliefs(view, knowledge, config);
  const worlds = buildCanonicalWorlds(view, knowledge, beliefs, config);
  const baseUWeights = getUtilityWeights(
    view.scores,
    mySeat,
    view.settings,
    view.roundNumber,
    view.isTiebreaker,
    config.activeContractDisruption,
    config.exitCardRolloutAndMatchUtility,
  );
  const uWeights = config.zeroDefenseAndPressure
    ? {
        ...baseUWeights,
        lambdaLead: baseUWeights.lambdaLead * 1.35 + 0.04,
      }
    : baseUWeights;

  // Identify live 0-bid opponents (bid === 0 && tricksWon === 0) for v3 defense
  const liveZeroOpps: Seat[] = [];
  if (config.zeroDefenseAndPressure) {
    for (let s = 0; s < 4; s++) {
      if (s === mySeat) continue;
      if (view.bids[s] === 0 && view.tricksWon[s] === 0) {
        liveZeroOpps.push(s as Seat);
      }
    }
  }

  // Parse current trick state
  const trickPos = view.currentTrick.length;
  const leadSeat: Seat =
    trickPos > 0 ? view.currentTrick[0].seat : view.currentTurn;
  let leadSuitIdx = 0;
  let curWinSeat: Seat = leadSeat;
  let curWinSuit = 0;
  let curWinRank = -1;
  const trickBarriers = new Int32Array(4);

  if (trickPos > 0) {
    const first = view.currentTrick[0];
    leadSuitIdx = SUIT_RANK[first.card.suit];
    curWinSeat = first.seat;
    curWinSuit = leadSuitIdx;
    curWinRank = first.card.rank - 2;
    trickBarriers[leadSuitIdx] |= 1 << curWinRank;

    for (let i = 1; i < trickPos; i++) {
      const p = view.currentTrick[i];
      const s = SUIT_RANK[p.card.suit];
      const r = p.card.rank - 2;
      trickBarriers[s] |= 1 << r;
      if (cardBeats(s, r, curWinSuit, curWinRank, leadSuitIdx, trumpIdx)) {
        curWinSeat = p.seat;
        curWinSuit = s;
        curWinRank = r;
      }
    }
  }

  // Deduplicate equivalent legal cards (ascending numericId)
  const sortedLegal = [...legalCards].sort((a, b) => a.numericId - b.numericId);
  const candidates: Card[] = [];
  for (let i = 0; i < sortedLegal.length; i++) {
    const card = sortedLegal[i];
    if (candidates.length > 0) {
      const prev = candidates[candidates.length - 1];
      if (prev.suit === card.suit) {
        const sIdx = SUIT_RANK[card.suit];
        const r1 = prev.rank - 2;
        const r2 = card.rank - 2;
        const betweenMask = ((1 << r2) - 1) ^ ((1 << (r1 + 1)) - 1);
        const barrier = knowledge.allUnseenByMeMask[sIdx] | trickBarriers[sIdx];
        if ((barrier & betweenMask) === 0) {
          continue;
        }
      }
    }
    candidates.push(card);
  }

  if (candidates.length === 1) {
    return candidates[0];
  }

  const hasNonTrumpLegal =
    trumpIdx >= 0 && candidates.some((c) => SUIT_RANK[c.suit] !== trumpIdx);
  const isVoidInLead =
    trickPos > 0 && knowledge.knownCardsHeld[mySeat][leadSuitIdx] === 0;

  if (config.pimcMidgameRollouts) {
    const exitCardAware = config.exitCardRolloutAndMatchUtility;
    const cvarRolloutV30 = config.cvarAndSmartRolloutV30;
    const cvarWeight = cvarRolloutV30 ? getCvarWeightForMode(myMode, myBid) : 0;
    const worldWeights = cvarRolloutV30
      ? Float64Array.from(worlds, (w) => w.weight)
      : null;
    const worldUtils = cvarRolloutV30 ? new Float64Array(worlds.length) : null;
    const allBids: [number, number, number, number] = [
      view.bids[0] ?? 0,
      view.bids[1] ?? 0,
      view.bids[2] ?? 0,
      view.bids[3] ?? 0,
    ];
    let bestPimcCard = candidates[0];
    let bestPimcScore = -Infinity;
    const pimcCandStats: {
      card: Card;
      onePlyUtil: number;
      tieBreak: number;
      totalVal: number;
    }[] = [];

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const card = candidates[cIdx];
      const sIdx = SUIT_RANK[card.suit];
      const rIdx = card.rank - 2;
      const rBit = 1 << rIdx;
      const effLeadSuit = trickPos === 0 ? sIdx : leadSuitIdx;
      const beatsCurrent =
        trickPos === 0
          ? true
          : cardBeats(sIdx, rIdx, curWinSuit, curWinRank, leadSuitIdx, trumpIdx);
      const nextWinSeat: Seat =
        trickPos === 0 ? mySeat : beatsCurrent ? mySeat : curWinSeat;
      const nextWinSuit =
        trickPos === 0 ? sIdx : beatsCurrent ? sIdx : curWinSuit;
      const nextWinRank =
        trickPos === 0 ? rIdx : beatsCurrent ? rIdx : curWinRank;

      let weightedUtil = 0;
      const disruptionAware = config.smartDisruptionRollout;
      for (let wIdx = 0; wIdx < worlds.length; wIdx++) {
        const world = worlds[wIdx];
        const simHands = new Int32Array(world.hands);
        simHands[mySeat * 4 + sIdx] ^= rBit;

        let scores: [number, number, number, number];
        if (trickPos < 3) {
          scores = rolloutToEnd(
            simHands,
            view.tricksWon,
            remainingTricks,
            leadSeat,
            trickPos + 1,
            effLeadSuit,
            nextWinSeat,
            nextWinSuit,
            nextWinRank,
            trumpIdx,
            allBids,
            view.declarer,
            gameMode,
            disruptionAware,
            exitCardAware,
            cvarRolloutV30,
          );
        } else {
          const nextWon: [number, number, number, number] = [
            view.tricksWon[0],
            view.tricksWon[1],
            view.tricksWon[2],
            view.tricksWon[3],
          ];
          nextWon[nextWinSeat]++;
          scores = rolloutToEnd(
            simHands,
            nextWon,
            remainingTricks - 1,
            nextWinSeat,
            0,
            0,
            nextWinSeat,
            0,
            -1,
            trumpIdx,
            allBids,
            view.declarer,
            gameMode,
            disruptionAware,
            exitCardAware,
            cvarRolloutV30,
          );
        }

        const myScore = scores[mySeat];
        const avgOpp =
          (scores[0] + scores[1] + scores[2] + scores[3] - myScore) / 3;
        const leadScore =
          uWeights.leaderSeat !== null ? scores[uWeights.leaderSeat] : 0;
        const u =
          myScore -
          uWeights.lambdaAvg * avgOpp -
          uWeights.lambdaLead * leadScore;
        if (worldUtils !== null) {
          worldUtils[wIdx] = u;
        } else {
          weightedUtil += world.weight * u;
        }
      }
      if (worldUtils !== null && worldWeights !== null) {
        weightedUtil = aggregateWorldUtilities(
          worldUtils,
          worldWeights,
          worlds.length,
          cvarWeight,
        );
      }

      // Tiny deterministic tactical tie-breaker (±0.15 scale)
      let tieBreak = 0;
      const seeking = myMode === 'SEEKING' || myMode === 'SALVAGE_SEEKING';
      if (seeking) {
        if (beatsCurrent) {
          tieBreak += 0.08 - card.rank * 0.008;
        } else {
          tieBreak -= card.rank * 0.008;
        }
        if (
          trickPos === 0 &&
          view.declarer === mySeat &&
          sIdx === trumpIdx &&
          !knowledge.trumpExhausted &&
          popcount13(knowledge.knownCardsHeld[mySeat][trumpIdx]) >= 3
        ) {
          tieBreak += 0.06;
        }
      } else {
        if (trickPos > 0) {
          if (!beatsCurrent) {
            tieBreak += card.rank * 0.008;
            if (isVoidInLead && sIdx === trumpIdx && hasNonTrumpLegal) {
              tieBreak -= 0.12;
            }
          } else {
            if (isVoidInLead && sIdx === trumpIdx && hasNonTrumpLegal) {
              tieBreak -= 0.15;
            }
            if (trickPos === 3) {
              // Forced win in 4th seat: dump higher danger card
              tieBreak += card.rank * 0.005;
            } else {
              tieBreak -= card.rank * 0.004;
            }
          }
        } else {
          tieBreak -= card.rank * 0.008;
          if (sIdx === trumpIdx && hasNonTrumpLegal) tieBreak -= 0.08;
          if (knowledge.highestUnseenRank[sIdx] > card.rank) tieBreak += 0.05;
        }
      }

      const totalVal = weightedUtil + tieBreak;
      pimcCandStats.push({ card, onePlyUtil: weightedUtil, tieBreak, totalVal });
      if (totalVal > bestPimcScore + 1e-12) {
        bestPimcScore = totalVal;
        bestPimcCard = card;
      }
    }

    // v18: Deterministic 2-ply PIMC refinement on top-3 close candidates × top-10 worlds
    if (config.ultraDeepSearch && candidates.length >= 2 && remainingTricks >= 2) {
      const topCandidates = [...pimcCandStats]
        .sort((a, b) => {
          if (Math.abs(b.totalVal - a.totalVal) > 1e-12) return b.totalVal - a.totalVal;
          return a.card.numericId - b.card.numericId;
        })
        .filter((c) => bestPimcScore - c.totalVal <= 3.5)
        .slice(0, 3);

      if (topCandidates.length >= 2) {
        const refWorldCap =
          config.deterministicWorldSampling || config.gibbsMcmcWorldSampling
            ? Math.max(10, Math.round(worlds.length * 0.65))
            : 10;
        const refWorlds = worlds.slice(0, Math.min(refWorldCap, worlds.length));
        let refWeightSum = 0;
        for (let i = 0; i < refWorlds.length; i++) refWeightSum += refWorlds[i].weight;
        const invRefW = refWeightSum > 0 ? 1.0 / refWeightSum : 1.0;
        const refWeights = cvarRolloutV30
          ? Float64Array.from(refWorlds, (w) => w.weight * invRefW)
          : null;
        const refUtils = cvarRolloutV30
          ? new Float64Array(refWorlds.length)
          : null;

        let bestRefCard = topCandidates[0].card;
        let bestRefScore = -Infinity;

        for (let tc = 0; tc < topCandidates.length; tc++) {
          const stat = topCandidates[tc];
          const card = stat.card;
          const sIdx = SUIT_RANK[card.suit];
          const rIdx = card.rank - 2;
          const rBit = 1 << rIdx;
          const effLeadSuit = trickPos === 0 ? sIdx : leadSuitIdx;
          const beatsCurrent =
            trickPos === 0
              ? true
              : cardBeats(sIdx, rIdx, curWinSuit, curWinRank, leadSuitIdx, trumpIdx);
          const initWinSeat: Seat =
            trickPos === 0 ? mySeat : beatsCurrent ? mySeat : curWinSeat;
          const initWinSuit =
            trickPos === 0 ? sIdx : beatsCurrent ? sIdx : curWinSuit;
          const initWinRank =
            trickPos === 0 ? rIdx : beatsCurrent ? rIdx : curWinRank;

          let twoPlyUtil = 0;
          for (let wi = 0; wi < refWorlds.length; wi++) {
            const world = refWorlds[wi];
            const simHands = new Int32Array(world.hands);
            simHands[mySeat * 4 + sIdx] ^= rBit;
            const wonAfterT1: [number, number, number, number] = [
              view.tricksWon[0],
              view.tricksWon[1],
              view.tricksWon[2],
              view.tricksWon[3],
            ];

            // Finish trick t via smart rollout opponents
            let wSeat1: Seat = initWinSeat;
            let wSuit1 = initWinSuit;
            let wRank1 = initWinRank;
            for (let pos = trickPos + 1; pos < 4; pos++) {
              const oppSeat = ((leadSeat + pos) & 3) as Seat;
              const oppMode = getPlayerMode(
                allBids[oppSeat],
                wonAfterT1[oppSeat],
                remainingTricks,
              );
              const oppMove = pickSmartRolloutCard(
                simHands,
                oppSeat,
                pos,
                effLeadSuit,
                wSuit1,
                wRank1,
                trumpIdx,
                oppMode,
                oppSeat === view.declarer,
                remainingTricks,
                config.smartDisruptionRollout,
                allBids,
                wonAfterT1,
                wSeat1,
                exitCardAware,
                cvarRolloutV30,
              );
              simHands[oppSeat * 4 + oppMove.s] ^= 1 << oppMove.r;
              if (
                cardBeats(
                  oppMove.s,
                  oppMove.r,
                  wSuit1,
                  wRank1,
                  effLeadSuit,
                  trumpIdx,
                )
              ) {
                wSeat1 = oppSeat;
                wSuit1 = oppMove.s;
                wRank1 = oppMove.r;
              }
            }
            wonAfterT1[wSeat1]++;

            // Start trick t+1
            const rem2 = remainingTricks - 1;
            const lead2: Seat = wSeat1;
            const myPos2 = (mySeat - lead2 + 4) & 3;
            let leadSuit2 = 0;
            let wSeat2: Seat = lead2;
            let wSuit2 = 0;
            let wRank2 = -1;

            for (let pos = 0; pos < myPos2; pos++) {
              const oppSeat = ((lead2 + pos) & 3) as Seat;
              const oppMode = getPlayerMode(
                allBids[oppSeat],
                wonAfterT1[oppSeat],
                rem2,
              );
              const oppMove = pickSmartRolloutCard(
                simHands,
                oppSeat,
                pos,
                leadSuit2,
                wSuit2,
                wRank2,
                trumpIdx,
                oppMode,
                oppSeat === view.declarer,
                rem2,
                config.smartDisruptionRollout,
                allBids,
                wonAfterT1,
                wSeat2,
                exitCardAware,
                cvarRolloutV30,
              );
              simHands[oppSeat * 4 + oppMove.s] ^= 1 << oppMove.r;
              if (pos === 0) {
                leadSuit2 = oppMove.s;
                wSeat2 = oppSeat;
                wSuit2 = oppMove.s;
                wRank2 = oppMove.r;
              } else if (
                cardBeats(oppMove.s, oppMove.r, wSuit2, wRank2, leadSuit2, trumpIdx)
              ) {
                wSeat2 = oppSeat;
                wSuit2 = oppMove.s;
                wRank2 = oppMove.r;
              }
            }

            const myMode2 = getPlayerMode(allBids[mySeat], wonAfterT1[mySeat], rem2);
            const myMoves2 = pickTwoPlyMyMoves(
              simHands,
              mySeat,
              myPos2,
              leadSuit2,
              wSuit2,
              wRank2,
              trumpIdx,
              myMode2,
            );

            let bestWUtil = -Infinity;
            for (let mi = 0; mi < myMoves2.length; mi++) {
              const mv = myMoves2[mi];
              const branchHands = new Int32Array(simHands);
              branchHands[mySeat * 4 + mv.s] ^= 1 << mv.r;
              const effLead2 = myPos2 === 0 ? mv.s : leadSuit2;
              const beats2 =
                myPos2 === 0
                  ? true
                  : cardBeats(mv.s, mv.r, wSuit2, wRank2, leadSuit2, trumpIdx);
              const nwSeat2: Seat = myPos2 === 0 ? mySeat : beats2 ? mySeat : wSeat2;
              const nwSuit2 = myPos2 === 0 ? mv.s : beats2 ? mv.s : wSuit2;
              const nwRank2 = myPos2 === 0 ? mv.r : beats2 ? mv.r : wRank2;

              let scores: [number, number, number, number];
              if (myPos2 < 3) {
                scores = rolloutToEnd(
                  branchHands,
                  wonAfterT1,
                  rem2,
                  lead2,
                  myPos2 + 1,
                  effLead2,
                  nwSeat2,
                  nwSuit2,
                  nwRank2,
                  trumpIdx,
                  allBids,
                  view.declarer,
                  gameMode,
                  config.smartDisruptionRollout,
                  exitCardAware,
                  cvarRolloutV30,
                );
              } else {
                const wonAfterT2: [number, number, number, number] = [
                  wonAfterT1[0],
                  wonAfterT1[1],
                  wonAfterT1[2],
                  wonAfterT1[3],
                ];
                wonAfterT2[nwSeat2]++;
                scores = rolloutToEnd(
                  branchHands,
                  wonAfterT2,
                  rem2 - 1,
                  nwSeat2,
                  0,
                  0,
                  nwSeat2,
                  0,
                  -1,
                  trumpIdx,
                  allBids,
                  view.declarer,
                  gameMode,
                  config.smartDisruptionRollout,
                  exitCardAware,
                  cvarRolloutV30,
                );
              }

              const myS = scores[mySeat];
              const avgOpp = (scores[0] + scores[1] + scores[2] + scores[3] - myS) / 3;
              const leadS = uWeights.leaderSeat !== null ? scores[uWeights.leaderSeat] : 0;
              const u = myS - uWeights.lambdaAvg * avgOpp - uWeights.lambdaLead * leadS;
              if (u > bestWUtil) bestWUtil = u;
            }

            if (bestWUtil === -Infinity) bestWUtil = stat.onePlyUtil;
            if (refUtils !== null) {
              refUtils[wi] = bestWUtil;
            } else {
              twoPlyUtil += world.weight * invRefW * bestWUtil;
            }
          }
          if (refUtils !== null && refWeights !== null) {
            twoPlyUtil = aggregateWorldUtilities(
              refUtils,
              refWeights,
              refWorlds.length,
              cvarWeight,
            );
          }

          const blended = 0.6 * twoPlyUtil + 0.4 * stat.onePlyUtil + stat.tieBreak;
          if (blended > bestRefScore + 1e-12) {
            bestRefScore = blended;
            bestRefCard = card;
          }
        }

        return bestRefCard;
      }
    }

    return bestPimcCard;
  }

  let bestCard = candidates[0];
  let bestTotalScore = -Infinity;

  for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
    const card = candidates[cIdx];
    const sIdx = SUIT_RANK[card.suit];
    const rIdx = card.rank - 2;
    const rBit = 1 << rIdx;
    const effLeadSuit = trickPos === 0 ? sIdx : leadSuitIdx;

    // Immediate tactical properties of playing `card`
    const beatsCurrent =
      trickPos === 0
        ? true
        : cardBeats(sIdx, rIdx, curWinSuit, curWinRank, leadSuitIdx, trumpIdx);

    let weightedVal = 0;

    for (let wIdx = 0; wIdx < worlds.length; wIdx++) {
      const world = worlds[wIdx];
      const simHands = new Int32Array(world.hands);
      simHands[mySeat * 4 + sIdx] ^= rBit;

      let winSeat: Seat = trickPos === 0 ? mySeat : beatsCurrent ? mySeat : curWinSeat;
      let winSuit = trickPos === 0 ? sIdx : beatsCurrent ? sIdx : curWinSuit;
      let winRank = trickPos === 0 ? rIdx : beatsCurrent ? rIdx : curWinRank;

      let postKnowledge: ExactKnowledge = cloneKnowledgeWithCardPlayed(
        knowledge,
        mySeat,
        sIdx,
        rIdx,
        effLeadSuit,
        trumpIdx,
      );

      // Simulate remaining seats in this trick
      for (let pos = trickPos + 1; pos < 4; pos++) {
        const oppSeat = ((leadSeat + pos) & 3) as Seat;
        const oppBid = view.bids[oppSeat] ?? 0;
        const oppMode = getPlayerMode(
          oppBid,
          view.tricksWon[oppSeat],
          remainingTricks,
        );
        const oppMove = chooseFastOpponentMove(
          simHands,
          oppSeat,
          oppMode,
          effLeadSuit,
          winSuit,
          winRank,
          trumpIdx,
        );
        simHands[oppSeat * 4 + oppMove.suitIdx] ^= 1 << oppMove.rankIdx;
        postKnowledge = cloneKnowledgeWithCardPlayed(
          postKnowledge,
          oppSeat,
          oppMove.suitIdx,
          oppMove.rankIdx,
          effLeadSuit,
          trumpIdx,
        );

        if (
          cardBeats(
            oppMove.suitIdx,
            oppMove.rankIdx,
            winSuit,
            winRank,
            effLeadSuit,
            trumpIdx,
          )
        ) {
          winSeat = oppSeat;
          winSuit = oppMove.suitIdx;
          winRank = oppMove.rankIdx;
        }
      }

      const iWon = winSeat === mySeat;
      const newMyWon = myWon + (iWon ? 1 : 0);
      const myPostMasks: [number, number, number, number] = [
        simHands[mySeat * 4],
        simHands[mySeat * 4 + 1],
        simHands[mySeat * 4 + 2],
        simHands[mySeat * 4 + 3],
      ];

      const postDist = estimateTrickDistributionFromMasks(
        myPostMasks,
        view.myHand.length - 1,
        trump,
        {
          isDeclarer: view.declarer === mySeat,
          declarerBid:
            view.declarer !== null ? (view.bids[view.declarer] ?? null) : null,
          predictedMode: gameMode,
          knowledge: postKnowledge,
          remainingTricks: remainingTricks - 1,
          leadingNow: iWon,
        },
        config,
      );

      let evalScore = expectedRemainingScore(
        myBid,
        newMyWon,
        postDist,
        gameMode,
        remainingTricks - 1,
      );

      // Opponent disruption value
      evalScore += opponentDisruptionScore(
        winSeat,
        view,
        remainingTricks,
        gameMode,
        uWeights.lambdaAvg,
        uWeights.lambdaLead,
        uWeights.leaderSeat,
      );

      // v3: Explicit zero-bid bust & anti-rescue tactics
      if (config.zeroDefenseAndPressure && liveZeroOpps.length > 0) {
        const winIsLiveZero = liveZeroOpps.includes(winSeat);
        if (winIsLiveZero) {
          // Huge swing: 0-bidder drops from +25/+50 to -50
          evalScore += gameMode === 'down' ? 6.5 : 4.5;
          if (winSeat === uWeights.leaderSeat) {
            evalScore += 3.5;
          }
        }
        // Anti-rescue: if a live 0-bidder is currently winning and we overtake them
        if (
          trickPos > 0 &&
          liveZeroOpps.includes(curWinSeat) &&
          iWon &&
          myMode !== 'SEEKING' &&
          myMode !== 'SALVAGE_SEEKING'
        ) {
          evalScore -= 5.0;
        }
        // Lead pressure: leading low in a suit where live 0-bidder is not known void
        if (trickPos === 0 && card.rank <= 6) {
          for (let z = 0; z < liveZeroOpps.length; z++) {
            const zSeat = liveZeroOpps[z];
            if (!knowledge.knownVoids[zSeat][sIdx]) {
              evalScore += 1.4;
              break;
            }
          }
        }
      }

      // v4: Midgame lead-control bonus
      if (config.deeperMidgameSearch) {
        if (myMode === 'SEEKING' || myMode === 'SALVAGE_SEEKING') {
          if (iWon) evalScore += 0.65;
        } else if (!iWon) {
          evalScore += 0.75;
        }
      }

      // 4-Mode calibrated tactical adjustments
      if (myMode === 'SEEKING') {
        if (iWon) {
          // Prefer cheapest winning card (preserve high honors)
          evalScore -= card.rank * 0.14;
          if (isVoidInLead && sIdx === trumpIdx) {
            // Over-ruffing / ruffing to win is valuable
            evalScore += 2.5;
          }
          // Cash boss winners immediately when we need every remaining trick
          if (myNeeded >= remainingTricks) {
            evalScore += 3.0;
          }
        } else {
          // Losing the trick: don't waste high cards unless shedding excess winners
          if (postDist.mu > myNeeded + 0.85) {
            evalScore += card.rank * 0.08;
          } else {
            evalScore -= card.rank * 0.22;
          }
          // Strongly penalize useless under-ruffing
          if (isVoidInLead && sIdx === trumpIdx) {
            evalScore -= 4.5;
          }
        }
        // Declarer trump-drawing bonus when leading early with trump length
        if (
          trickPos === 0 &&
          view.declarer === mySeat &&
          sIdx === trumpIdx &&
          !knowledge.trumpExhausted &&
          popcount13(knowledge.knownCardsHeld[mySeat][trumpIdx]) >= 3
        ) {
          evalScore += 0.9;
        }
      } else if (myMode === 'SALVAGE_SEEKING') {
        // Every trick won is +10!
        if (iWon) {
          evalScore += 2.0 - card.rank * 0.08;
          if (isVoidInLead && sIdx === trumpIdx) {
            evalScore += 2.5;
          }
        } else {
          evalScore -= card.rank * 0.18;
          if (isVoidInLead && sIdx === trumpIdx) {
            evalScore -= 4.0;
          }
        }
      } else {
        // AVOIDING_EXACT or AVOIDING_OVER
        if (!iWon) {
          // Ducking with the HIGHEST losing card sheds danger (only when following/void, not leading)
          if (trickPos > 0) {
            evalScore += card.rank * 0.35;
          }
          if (isVoidInLead) {
            if (sIdx === trumpIdx && hasNonTrumpLegal) {
              // Never ruff (or waste non-slough) when we can slough a dangerous side card
              evalScore -= 8.0;
            } else if (sIdx !== trumpIdx) {
              // Sloughing dangerous high cards (especially short-suit Aces/Kings)
              const suitLen = popcount13(knowledge.knownCardsHeld[mySeat][sIdx]);
              if (card.rank === 14) evalScore += suitLen <= 2 ? 7.5 : 5.0;
              else if (card.rank === 13) evalScore += suitLen <= 2 ? 5.0 : 3.2;
              else if (card.rank === 12) evalScore += suitLen <= 2 ? 3.0 : 1.8;
              else if (card.rank === 11) evalScore += 1.0;
            }
          }
        } else {
          // Forced to win: heavy penalty if we voluntarily ruffed when non-trump was available
          if (isVoidInLead && sIdx === trumpIdx && hasNonTrumpLegal) {
            evalScore -= 25.0;
          }
          evalScore -= card.rank * 0.1;
        }

        // When forced to lead while avoiding, prefer lowest card in a suit where
        // SEEKING opponents hold higher cards and are not void
        if (trickPos === 0) {
          evalScore -= card.rank * 0.4;
          if (sIdx === trumpIdx && hasNonTrumpLegal) {
            evalScore -= 2.5;
          }
          if (knowledge.highestUnseenRank[sIdx] > card.rank) {
            evalScore += 2.0;
          }
        }
      }

      // v7: 2-trick lookahead inside the current canonical world
      if (config.midgameTwoPly && remainingTricks >= 2) {
        const scoreAfter2 = simulateSecondTrickScore(
          simHands,
          winSeat,
          mySeat,
          myBid,
          newMyWon,
          myMode,
          view,
          trump,
          trumpIdx,
          gameMode,
          remainingTricks - 1,
          postKnowledge,
          config,
          uWeights,
        );
        evalScore = 0.55 * scoreAfter2 + 0.45 * evalScore;
      }

      weightedVal += world.weight * evalScore;
    }

    if (weightedVal > bestTotalScore + 1e-12) {
      bestTotalScore = weightedVal;
      bestCard = card;
    }
  }

  return bestCard;
}

/**
 * Pick up to 3 representative deterministic cards for 2-ply midgame lookahead.
 */
function pickTwoPlyMyMoves(
  hands: Int32Array,
  mySeat: Seat,
  trickPos: number,
  leadSuitIdx: number,
  curWinSuit: number,
  curWinRank: number,
  trumpIdx: number,
  myMode: PlayerMode,
): { s: number; r: number }[] {
  const base = mySeat * 4;
  const moves: { s: number; r: number }[] = [];
  const pushUnique = (s: number, r: number) => {
    if (s < 0 || r < 0) return;
    for (let i = 0; i < moves.length; i++) {
      if (moves[i].s === s && moves[i].r === r) return;
    }
    moves.push({ s, r });
  };

  if (trickPos > 0 && hands[base + leadSuitIdx] !== 0) {
    const mask = hands[base + leadSuitIdx];
    const lo = lowestRankIdxFromMask(mask);
    const hi = highestRankIdxFromMask(mask);
    pushUnique(leadSuitIdx, lo);
    if (curWinSuit === leadSuitIdx) {
      const above = mask & ~((1 << (curWinRank + 1)) - 1);
      if (above !== 0) {
        pushUnique(leadSuitIdx, lowestRankIdxFromMask(above));
      }
      const below = mask & ((1 << curWinRank) - 1);
      if (below !== 0) {
        pushUnique(leadSuitIdx, highestRankIdxFromMask(below));
      }
    }
    if (moves.length < 3) pushUnique(leadSuitIdx, hi);
    return moves;
  }

  // Leading or void: pick up to 3 diverse extremes (cheapest trump, highest non-trump, lowest non-trump)
  if (trumpIdx >= 0 && hands[base + trumpIdx] !== 0) {
    const tm = hands[base + trumpIdx];
    pushUnique(trumpIdx, lowestRankIdxFromMask(tm));
    if (trickPos === 0 && (myMode === 'SEEKING' || myMode === 'SALVAGE_SEEKING')) {
      pushUnique(trumpIdx, highestRankIdxFromMask(tm));
    }
  }
  let hiS = -1;
  let hiR = -1;
  let loS = -1;
  let loR = 99;
  for (let s = 0; s < 4; s++) {
    if (s === trumpIdx) continue;
    const m = hands[base + s];
    if (m === 0) continue;
    const h = highestRankIdxFromMask(m);
    const l = lowestRankIdxFromMask(m);
    if (h > hiR) {
      hiR = h;
      hiS = s;
    }
    if (l < loR) {
      loR = l;
      loS = s;
    }
  }
  pushUnique(hiS, hiR);
  if (moves.length < 3) pushUnique(loS, loR);
  if (moves.length === 0 && trumpIdx >= 0 && hands[base + trumpIdx] !== 0) {
    pushUnique(trumpIdx, lowestRankIdxFromMask(hands[base + trumpIdx]));
  }
  return moves.slice(0, 3);
}

/**
 * Simulate trick t+1 deterministically for v7-midgame-2ply.
 */
function simulateSecondTrickScore(
  handsAfterT1: Int32Array,
  leadSeat: Seat,
  mySeat: Seat,
  myBid: number,
  myWonAfterT1: number,
  myModeAfterT1: PlayerMode,
  view: PlayerView,
  trump: Trump,
  trumpIdx: number,
  gameMode: GameMode,
  remBeforeT2: number,
  knowledgeAfterT1: ExactKnowledge,
  config: AiConfig,
  uWeights: { lambdaAvg: number; lambdaLead: number; leaderSeat: Seat | null },
): number {
  const myPos = (mySeat - leadSeat + 4) & 3;
  const simBase = new Int32Array(handsAfterT1);

  let leadSuitIdx = 0;
  let curWinSeat: Seat = leadSeat;
  let curWinSuit = 0;
  let curWinRank = -1;

  // Play opponents before mySeat in trick t+1
  for (let pos = 0; pos < myPos; pos++) {
    const oppSeat = ((leadSeat + pos) & 3) as Seat;
    const oppBid = view.bids[oppSeat] ?? 0;
    const oppMode = getPlayerMode(oppBid, view.tricksWon[oppSeat], remBeforeT2);
    const move =
      pos === 0
        ? pickTwoPlyLead(simBase, oppSeat, oppMode, trumpIdx)
        : chooseFastOpponentMove(
            simBase,
            oppSeat,
            oppMode,
            leadSuitIdx,
            curWinSuit,
            curWinRank,
            trumpIdx,
          );
    simBase[oppSeat * 4 + move.suitIdx] ^= 1 << move.rankIdx;
    if (pos === 0) {
      leadSuitIdx = move.suitIdx;
      curWinSeat = oppSeat;
      curWinSuit = move.suitIdx;
      curWinRank = move.rankIdx;
    } else if (
      cardBeats(move.suitIdx, move.rankIdx, curWinSuit, curWinRank, leadSuitIdx, trumpIdx)
    ) {
      curWinSeat = oppSeat;
      curWinSuit = move.suitIdx;
      curWinRank = move.rankIdx;
    }
  }

  const myMoves = pickTwoPlyMyMoves(
    simBase,
    mySeat,
    myPos,
    leadSuitIdx,
    curWinSuit,
    curWinRank,
    trumpIdx,
    myModeAfterT1,
  );
  if (myMoves.length === 0) {
    return 0;
  }

  let bestScore = -Infinity;
  for (let mIdx = 0; mIdx < myMoves.length; mIdx++) {
    const myMove = myMoves[mIdx];
    const sim = new Int32Array(simBase);
    sim[mySeat * 4 + myMove.s] ^= 1 << myMove.r;

    const effLead = myPos === 0 ? myMove.s : leadSuitIdx;
    let wSeat: Seat =
      myPos === 0
        ? mySeat
        : cardBeats(myMove.s, myMove.r, curWinSuit, curWinRank, leadSuitIdx, trumpIdx)
          ? mySeat
          : curWinSeat;
    let wSuit = myPos === 0 || wSeat === mySeat ? myMove.s : curWinSuit;
    let wRank = myPos === 0 || wSeat === mySeat ? myMove.r : curWinRank;

    let postK = cloneKnowledgeWithCardPlayed(
      knowledgeAfterT1,
      mySeat,
      myMove.s,
      myMove.r,
      effLead,
      trumpIdx,
    );

    for (let pos = myPos + 1; pos < 4; pos++) {
      const oppSeat = ((leadSeat + pos) & 3) as Seat;
      const oppBid = view.bids[oppSeat] ?? 0;
      const oppMode = getPlayerMode(oppBid, view.tricksWon[oppSeat], remBeforeT2);
      const oppMove = chooseFastOpponentMove(
        sim,
        oppSeat,
        oppMode,
        effLead,
        wSuit,
        wRank,
        trumpIdx,
      );
      sim[oppSeat * 4 + oppMove.suitIdx] ^= 1 << oppMove.rankIdx;
      postK = cloneKnowledgeWithCardPlayed(
        postK,
        oppSeat,
        oppMove.suitIdx,
        oppMove.rankIdx,
        effLead,
        trumpIdx,
      );
      if (
        cardBeats(oppMove.suitIdx, oppMove.rankIdx, wSuit, wRank, effLead, trumpIdx)
      ) {
        wSeat = oppSeat;
        wSuit = oppMove.suitIdx;
        wRank = oppMove.rankIdx;
      }
    }

    const iWon2 = wSeat === mySeat;
    const myMasks2: [number, number, number, number] = [
      sim[mySeat * 4],
      sim[mySeat * 4 + 1],
      sim[mySeat * 4 + 2],
      sim[mySeat * 4 + 3],
    ];
    const dist2 = estimateTrickDistributionFromMasks(
      myMasks2,
      Math.max(0, remBeforeT2 - 1),
      trump,
      {
        isDeclarer: view.declarer === mySeat,
        declarerBid:
          view.declarer !== null ? (view.bids[view.declarer] ?? null) : null,
        predictedMode: gameMode,
        knowledge: postK,
        remainingTricks: Math.max(0, remBeforeT2 - 1),
        leadingNow: iWon2,
      },
      config,
    );

    let sc = expectedRemainingScore(
      myBid,
      myWonAfterT1 + (iWon2 ? 1 : 0),
      dist2,
      gameMode,
      Math.max(0, remBeforeT2 - 1),
    );
    sc += opponentDisruptionScore(
      wSeat,
      view,
      remBeforeT2,
      gameMode,
      uWeights.lambdaAvg,
      uWeights.lambdaLead,
      uWeights.leaderSeat,
    );
    if (sc > bestScore) {
      bestScore = sc;
    }
  }

  return bestScore;
}

function pickTwoPlyLead(
  hands: Int32Array,
  seat: Seat,
  mode: PlayerMode,
  trumpIdx: number,
): { suitIdx: number; rankIdx: number } {
  const base = seat * 4;
  const seeking = mode === 'SEEKING' || mode === 'SALVAGE_SEEKING';
  let bestS = 0;
  let bestR = 0;
  let bestMetric = seeking ? -1 : 99;
  for (let s = 0; s < 4; s++) {
    const m = hands[base + s];
    if (m === 0) continue;
    if (seeking) {
      const hi = highestRankIdxFromMask(m);
      const metric = hi + (s === trumpIdx ? 2 : 0);
      if (metric > bestMetric) {
        bestMetric = metric;
        bestS = s;
        bestR = hi;
      }
    } else {
      const lo = lowestRankIdxFromMask(m);
      const metric = lo + (s === trumpIdx ? 4 : 0);
      if (metric < bestMetric) {
        bestMetric = metric;
        bestS = s;
        bestR = lo;
      }
    }
  }
  return { suitIdx: bestS, rankIdx: bestR };
}

/**
 * Main trick-play AI entry point.
 * Always returns a strictly legal Card from getLegalCards(view.myHand, leadSuit).
 */
export function chooseCard(
  view: PlayerView,
  config: AiConfig = BASELINE_AI_CONFIG,
): Card {
  const leadSuit: Suit | null =
    view.currentTrick.length > 0 ? view.currentTrick[0].card.suit : null;
  const legalCards = getLegalCards(view.myHand, leadSuit);

  if (legalCards.length === 0) {
    throw new Error(
      `No legal cards available for seat ${view.mySeat} in trick ${view.trickIndex}`,
    );
  }

  // Instant deterministic short-circuit when only 1 legal card exists
  if (legalCards.length === 1) {
    return legalCards[0];
  }

  const knowledge = buildExactKnowledge(view);
  const remainingTricks = 13 - view.completedTricks.length;
  const endgameThreshold =
    config.endgameTricksOverride !== undefined
      ? Math.max(1, Math.min(8, Math.floor(config.endgameTricksOverride)))
      : config.ultraDeepSearch || config.sevenTrickEndgame
        ? 7
        : config.deeperMidgameSearch
          ? 6
          : 5;

  if (remainingTricks <= endgameThreshold) {
    const beliefs = buildCardBeliefs(view, knowledge, config);
    const worlds = buildCanonicalWorlds(view, knowledge, beliefs, config);
    return solveEndgame(view, legalCards, knowledge, worlds, config);
  }

  return chooseMidgameCard(view, legalCards, knowledge, config);
}
