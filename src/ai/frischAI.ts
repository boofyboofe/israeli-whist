import {
  SUITS,
  SUIT_RANK,
  calculatePlayerScore,
  type Card,
  type PlayerView,
  type Trump,
} from '../engine';
import { BASELINE_AI_CONFIG, type AiConfig } from './config';
import { popcount13 } from './knowledge';
import {
  computeZeroDanger,
  estimateTrickDistributionFromMasks,
} from './trickEstimator';

function hasRank(mask: number, rank: number): boolean {
  return (mask & (1 << (rank - 2))) !== 0;
}

/**
 * Evaluate how strong a 10-card remaining hand is for an offensive / trump-declaring role,
 * minus a gift penalty for valuable cards passed to the left opponent.
 */
function scoreOffense(
  remMasks: readonly [number, number, number, number],
  d0: Card,
  d1: Card,
  d2: Card,
  nextMinBid: number,
  evAware: boolean = false,
  leadingLate: boolean = false,
): number {
  let bestSuitScore = -Infinity;

  for (let trumpIdx = 0; trumpIdx < 4; trumpIdx++) {
    const tMask = remMasks[trumpIdx];
    const tLen = popcount13(tMask);
    let score = 0;

    // Candidate trump suit strength
    if (tLen >= 4) {
      score += (tLen - 3) * 2.1;
      if (tLen >= 5) score += 1.4;
      if (tLen >= 6) score += 1.2;
    } else {
      score += tLen * 0.4;
    }

    const hasTA = hasRank(tMask, 14);
    const hasTK = hasRank(tMask, 13);
    const hasTQ = hasRank(tMask, 12);
    const hasTJ = hasRank(tMask, 11);
    const hasT10 = hasRank(tMask, 10);

    if (hasTA) score += 1.9;
    if (hasTK) score += tLen >= 2 ? 1.4 : 0.4;
    if (hasTQ) score += tLen >= 3 ? 0.95 : 0.25;
    if (hasTJ) score += tLen >= 4 ? 0.6 : 0.15;
    if (hasT10) score += tLen >= 4 ? 0.3 : 0.05;

    // Solidity bonus for touching top honors
    if (hasTA && hasTK) score += 0.45;
    if (hasTK && hasTQ) score += 0.35;
    if (hasTQ && hasTJ) score += 0.25;

    // Side-suit structure (voids, singletons, aces, protected kings, penalty for awkward middle cards)
    for (let s = 0; s < 4; s++) {
      if (s === trumpIdx) continue;
      const m = remMasks[s];
      const len = popcount13(m);

      if (len === 0) {
        score += 2.2;
        continue;
      }
      if (len === 1) {
        score += 1.1;
        if (hasRank(m, 14)) score += 1.45;
        continue;
      }

      const hasA = hasRank(m, 14);
      const hasK = hasRank(m, 13);
      const hasQ = hasRank(m, 12);

      if (hasA) score += 1.5;
      if (hasK) score += hasA ? 1.0 : 0.75;
      if (hasQ) score += hasA || hasK ? 0.45 : 0.15;

      // Penalize awkward unguarded middle cards (8, 9, 10, J) in 2..3 card side suits
      if (len <= 3 && !hasA && !hasK) {
        const midCount = popcount13(m & 0x3c0); // ranks 8..11 -> bits 6..9
        score -= midCount * 0.28;
      }
    }

    // Scaling when escalating minBid is high
    if (nextMinBid >= 7 && tLen < 5) {
      score -= (nextMinBid - 6) * (evAware ? 1.15 : 0.4);
    }
    if (evAware && nextMinBid >= 7) {
      // Mediocre hands without concentrated top trump honors struggle to reach 7/8
      const topHonors = (hasTA ? 1 : 0) + (hasTK ? 1 : 0) + (hasTQ ? 1 : 0);
      if (topHonors < 2 && tLen <= 5) {
        score -= (nextMinBid - 5) * 0.7;
      }
    }
    if (evAware && leadingLate) {
      // Leading late in match: favor solid top trump honors over risky distribution gambles
      score += (hasTA ? 0.55 : 0) + (hasTK && tLen >= 2 ? 0.4 : 0);
    }

    if (score > bestSuitScore) {
      bestSuitScore = score;
    }
  }

  // Gift penalty for passing high cards or concentrated suits to left opponent
  let giftPenalty = 0;
  const discards = [d0, d1, d2];
  const suitCounts = [0, 0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const c = discards[i];
    suitCounts[SUIT_RANK[c.suit]]++;
    if (c.rank === 14) giftPenalty += 1.4;
    else if (c.rank === 13) giftPenalty += 0.8;
    else if (c.rank === 12) giftPenalty += 0.3;
  }
  for (let s = 0; s < 4; s++) {
    if (suitCounts[s] >= 2) {
      giftPenalty += 0.5;
    }
  }

  return bestSuitScore - giftPenalty;
}

/**
 * Evaluate how strong a 10-card remaining hand is for a 0-bid (+50/+25) strategy.
 * Shedding the 3 most dangerous high cards maximizes this score.
 */
function scoreZero(
  remMasks: readonly [number, number, number, number],
  d0: Card,
  d1: Card,
  d2: Card,
  evAware: boolean = false,
  nextMinBid: number = 5,
  leadingLate: boolean = false,
): number {
  const danger = computeZeroDanger(remMasks, 'NT', {
    isDeclarer: false,
    declarerBid: null,
    predictedMode: 'unknown',
  });

  // Base zero potential inversely proportional to remaining danger
  let score = 11.5 - danger * 3.4;

  if (evAware) {
    // At high minBid (7/8), viable zero-bid escape hands become relatively more valuable
    if (nextMinBid >= 7) {
      score += (nextMinBid - 6) * (danger < 1.2 ? 0.9 : -0.4);
    }
    // Leading late in match: reward low-danger safe hands, penalize shaky zero attempts
    if (leadingLate) {
      score += danger < 0.8 ? 0.8 : -0.7;
    }
  }

  // Reward low cards remaining and penalize any remaining high honors
  for (let s = 0; s < 4; s++) {
    const m = remMasks[s];
    if (m === 0) {
      score += 0.35;
      continue;
    }
    if (hasRank(m, 14)) score -= 2.2;
    if (hasRank(m, 13)) score -= 1.5;
    if (hasRank(m, 12)) score -= 0.85;
    if (hasRank(m, 11)) score -= 0.4;
    if (hasRank(m, 10)) score -= 0.15;

    // Reward low ducking cards (2..6)
    const lowCount = popcount13(m & 0x1f);
    score += lowCount * 0.25;
  }

  // Bonus for shedding high cards to left opponent (encourages them to open)
  const discards = [d0, d1, d2];
  for (let i = 0; i < 3; i++) {
    const r = discards[i].rank;
    if (r === 14) score += 0.8;
    else if (r === 13) score += 0.5;
    else if (r === 12) score += 0.3;
    else if (r === 11) score += 0.15;
  }

  return score;
}

/**
 * Exhaustively evaluates all C(13, 3) = 286 deterministic 3-card discard subsets
 * and selects the subset maximizing max(offenseScore, zeroScore), with ascending
 * canonical numericId tie-breaking.
 */
export function chooseFrischPass(
  view: PlayerView,
  config: AiConfig = BASELINE_AI_CONFIG,
): readonly [Card, Card, Card] {
  const hand = [...view.myHand].sort((a, b) => a.numericId - b.numericId);
  const n = hand.length;
  if (n < 3) {
    throw new Error(`Cannot choose Frisch pass with fewer than 3 cards (got ${n})`);
  }

  const evAware = config.evFrischPassing;
  let leadingLate = false;
  if (evAware) {
    const myScore = view.scores[view.mySeat];
    let bestOpp = -Infinity;
    for (let s = 0; s < 4; s++) {
      if (s === view.mySeat) continue;
      if (view.scores[s] > bestOpp) bestOpp = view.scores[s];
    }
    const inLateMatch =
      view.isTiebreaker ||
      (view.settings.gameEndMode === 'rounds'
        ? view.roundNumber >= Math.max(1, view.settings.targetRounds - 2)
        : Math.max(myScore, bestOpp) >= view.settings.targetScore - 60);
    leadingLate = inLateMatch && myScore - bestOpp >= 20;
  }

  const nextMinBid = view.settings.frischEscalatingMin
    ? Math.min(8, view.minBid + 1)
    : view.minBid;

  // Full hand suit masks
  const fullMasks: [number, number, number, number] = [0, 0, 0, 0];
  const cardSuit = new Int32Array(n);
  const cardBit = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = SUIT_RANK[hand[i].suit];
    const b = 1 << (hand[i].rank - 2);
    cardSuit[i] = s;
    cardBit[i] = b;
    fullMasks[s] |= b;
  }

  const ALL_TRUMPS: readonly Trump[] = [...SUITS, 'NT'];

  interface FrischPacket {
    readonly weight: number;
    readonly masks: readonly [number, number, number, number];
  }

  /** Build 4 deterministic distinct-suit representative 3-card incoming packets from unseen deck cards. */
  const buildRepresentativePackets = (
    myFullMasks: readonly [number, number, number, number],
  ): FrischPacket[] => {
    const unseen: { s: number; r: number }[] = [];
    for (let r = 0; r < 13; r++) {
      const bit = 1 << r;
      for (let s = 0; s < 4; s++) {
        if ((myFullMasks[s] & bit) === 0) {
          unseen.push({ s, r });
        }
      }
    }
    const len = unseen.length;
    if (len < 3) {
      return [{ weight: 1.0, masks: [0, 0, 0, 0] }];
    }
    const makeDistinctPacket = (
      weight: number,
      f0: number,
      f1: number,
      f2: number,
    ): FrischPacket => {
      const m: [number, number, number, number] = [0, 0, 0, 0];
      let usedSuitsMask = 0;
      const usedIdx = new Set<number>();
      const fracs = [f0, f1, f2];
      for (let fi = 0; fi < 3; fi++) {
        const base = Math.max(0, Math.min(len - 1, Math.floor(len * fracs[fi])));
        let chosen = -1;
        for (let d = 0; d < len; d++) {
          const hi = base + d;
          if (hi < len && !usedIdx.has(hi) && (usedSuitsMask & (1 << unseen[hi].s)) === 0) {
            chosen = hi;
            break;
          }
          const lo = base - d;
          if (lo >= 0 && !usedIdx.has(lo) && (usedSuitsMask & (1 << unseen[lo].s)) === 0) {
            chosen = lo;
            break;
          }
        }
        if (chosen < 0) {
          for (let d = 0; d < len; d++) {
            const hi = base + d;
            if (hi < len && !usedIdx.has(hi)) {
              chosen = hi;
              break;
            }
            const lo = base - d;
            if (lo >= 0 && !usedIdx.has(lo)) {
              chosen = lo;
              break;
            }
          }
        }
        if (chosen >= 0) {
          usedIdx.add(chosen);
          usedSuitsMask |= 1 << unseen[chosen].s;
          m[unseen[chosen].s] |= 1 << unseen[chosen].r;
        }
      }
      return { weight, masks: m };
    };
    return [
      // Low/mid trash (opponent keeping strength)
      makeDistinctPacket(0.40, 0.08, 0.22, 0.38),
      // Mid cards
      makeDistinctPacket(0.30, 0.26, 0.48, 0.66),
      // Mixed (1 honor + 2 low/mid)
      makeDistinctPacket(0.20, 0.16, 0.45, 0.84),
      // High honors (opponent shedding for 0-bid)
      makeDistinctPacket(0.10, 0.52, 0.86, 0.96),
    ];
  };

  const bestPositiveBidEv = (
    probs: readonly number[],
    minB: number,
    maxB: number,
  ): { bestEv: number; bestBid: number } => {
    let bestEv = -Infinity;
    let bestBid = minB;
    for (let b = minB; b <= maxB; b++) {
      const makeScore = b * b + 10;
      let ev = 0;
      for (let k = 0; k <= 13; k++) {
        const pk = probs[k];
        if (pk > 0) {
          ev += pk * (k === b ? makeScore : -10 * Math.abs(k - b));
        }
      }
      if (ev > bestEv) {
        bestEv = ev;
        bestBid = b;
      }
    }
    return { bestEv, bestBid };
  };

  const zeroBidEv = (pZero: number, probs: readonly number[]): number => {
    let failTail = 0;
    for (let k = 1; k <= 13; k++) failTail += probs[k];
    let failDown = 0;
    let failUp = 0;
    if (failTail > 1e-12) {
      const inv = 1.0 / failTail;
      for (let k = 1; k <= 13; k++) {
        const w = probs[k] * inv;
        failDown += w * calculatePlayerScore(0, k, 'down');
        failUp += w * calculatePlayerScore(0, k, 'up');
      }
    } else {
      failDown = calculatePlayerScore(0, 1, 'down');
      failUp = calculatePlayerScore(0, 1, 'up');
    }
    const evDown = pZero * calculatePlayerScore(0, 0, 'down') + (1 - pZero) * failDown;
    const evUp = pZero * calculatePlayerScore(0, 0, 'up') + (1 - pZero) * failUp;
    // Conditioned on bidding 0, rounds skew strongly toward Down
    return 0.72 * evDown + 0.28 * evUp;
  };

  const evaluateFrischV31 = (
    fullMasks: readonly [number, number, number, number],
    hand: readonly Card[],
    cardSuit: Int32Array,
    cardBit: Int32Array,
    nextMinBid: number,
    leadingLate: boolean,
    config: AiConfig,
  ): readonly [Card, Card, Card] => {
    const n = hand.length;
    const remMasks: [number, number, number, number] = [0, 0, 0, 0];
    const allSubsets: {
      i: number;
      j: number;
      k: number;
      off: number;
      zero: number;
    }[] = [];

    // Stage 1: score all C(n, 3) subsets quickly to prune to top 24 offense + top 16 zero
    for (let i = 0; i < n - 2; i++) {
      const si = cardSuit[i];
      const bi = cardBit[i];
      for (let j = i + 1; j < n - 1; j++) {
        const sj = cardSuit[j];
        const bj = cardBit[j];
        for (let k = j + 1; k < n; k++) {
          const sk = cardSuit[k];
          const bk = cardBit[k];
          remMasks[0] = fullMasks[0];
          remMasks[1] = fullMasks[1];
          remMasks[2] = fullMasks[2];
          remMasks[3] = fullMasks[3];
          remMasks[si] ^= bi;
          remMasks[sj] ^= bj;
          remMasks[sk] ^= bk;

          allSubsets.push({
            i,
            j,
            k,
            off: scoreOffense(remMasks, hand[i], hand[j], hand[k], nextMinBid, true, leadingLate),
            zero: scoreZero(remMasks, hand[i], hand[j], hand[k], true, nextMinBid, leadingLate),
          });
        }
      }
    }

    const byOff = [...allSubsets].sort((a, b) => {
      if (Math.abs(b.off - a.off) > 1e-12) return b.off - a.off;
      if (a.i !== b.i) return a.i - b.i;
      if (a.j !== b.j) return a.j - b.j;
      return a.k - b.k;
    });
    const byZero = [...allSubsets].sort((a, b) => {
      if (Math.abs(b.zero - a.zero) > 1e-12) return b.zero - a.zero;
      if (a.i !== b.i) return a.i - b.i;
      if (a.j !== b.j) return a.j - b.j;
      return a.k - b.k;
    });

    const chosenKeys = new Set<number>();
    const candidates: { i: number; j: number; k: number }[] = [];
    const addCandidate = (sub: { i: number; j: number; k: number }) => {
      const key = (sub.i << 10) | (sub.j << 5) | sub.k;
      if (!chosenKeys.has(key)) {
        chosenKeys.add(key);
        candidates.push({ i: sub.i, j: sub.j, k: sub.k });
      }
    };
    for (let t = 0; t < Math.min(24, byOff.length); t++) addCandidate(byOff[t]);
    for (let t = 0; t < Math.min(16, byZero.length); t++) addCandidate(byZero[t]);

    // Sort candidates canonically by ascending (i, j, k) for stable tie-breaking
    candidates.sort((a, b) => {
      if (a.i !== b.i) return a.i - b.i;
      if (a.j !== b.j) return a.j - b.j;
      return a.k - b.k;
    });

    const packets = buildRepresentativePackets(fullMasks);
    const compMasks: [number, number, number, number] = [0, 0, 0, 0];
    const openCtx = {
      isDeclarer: true,
      declarerBid: null,
      predictedMode: 'unknown' as const,
      otherBidSum: 0,
      unbidOthers: 3,
      frischCount: view.frischCount + 1,
    };
    const defCtx = {
      isDeclarer: false,
      declarerBid: nextMinBid,
      predictedMode: 'down' as const,
      otherBidSum: nextMinBid,
      unbidOthers: 2,
      frischCount: view.frischCount + 1,
    };

    let bestTotalEv = -Infinity;
    let bestCand = candidates[0];

    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci];
      remMasks[0] = fullMasks[0];
      remMasks[1] = fullMasks[1];
      remMasks[2] = fullMasks[2];
      remMasks[3] = fullMasks[3];
      remMasks[cardSuit[cand.i]] ^= cardBit[cand.i];
      remMasks[cardSuit[cand.j]] ^= cardBit[cand.j];
      remMasks[cardSuit[cand.k]] ^= cardBit[cand.k];

      let expectedEv = 0;
      let zeroShare = 0;

      for (let pi = 0; pi < packets.length; pi++) {
        const pkt = packets[pi];
        compMasks[0] = remMasks[0] | pkt.masks[0];
        compMasks[1] = remMasks[1] | pkt.masks[1];
        compMasks[2] = remMasks[2] | pkt.masks[2];
        compMasks[3] = remMasks[3] | pkt.masks[3];

        // (a) Best opening / declaring contract across 4 suits + NT
        let bestOpenEv = -Infinity;
        let bestOpenBid = nextMinBid;
        for (let ti = 0; ti < ALL_TRUMPS.length; ti++) {
          const dist = estimateTrickDistributionFromMasks(
            compMasks,
            13,
            ALL_TRUMPS[ti],
            openCtx,
            config,
          );
          const { bestEv, bestBid } = bestPositiveBidEv(dist.probs, nextMinBid, 13);
          if (bestEv > bestOpenEv) {
            bestOpenEv = bestEv;
            bestOpenBid = bestBid;
          }
        }
        if (leadingLate && bestOpenBid >= 7) {
          bestOpenEv -= 2.5 * (bestOpenBid - 6);
        }

        // (b) Defending: per-suit max(pos, zero) weighted by unseen suit length
        let defEvSum = 0;
        let wSum = 0;
        let pktZeroFrac = 0;
        for (let si = 0; si < 4; si++) {
          const sw = Math.max(1, 13 - popcount13(compMasks[si]) - 5);
          const dist = estimateTrickDistributionFromMasks(
            compMasks,
            13,
            SUITS[si],
            defCtx,
            config,
          );
          const posEvS = bestPositiveBidEv(dist.probs, 1, 8).bestEv;
          let zEvS = zeroBidEv(dist.pZero, dist.probs);
          if (leadingLate && dist.pZero < 0.72) {
            zEvS -= 3.5;
          }
          defEvSum += sw * (posEvS > zEvS ? posEvS : zEvS);
          wSum += sw;
          if (zEvS > posEvS) {
            pktZeroFrac += sw;
          }
        }
        const bestDefEv = defEvSum / wSum;
        const pktZeroShare = pktZeroFrac / wSum;

        // Blend opener and defender since winning the opening auction isn't guaranteed
        const roleEv =
          bestOpenEv > bestDefEv
            ? 0.85 * bestOpenEv + 0.15 * bestDefEv
            : bestDefEv;

        expectedEv += pkt.weight * roleEv;
        zeroShare += pkt.weight * (bestOpenEv > bestDefEv ? 0 : pktZeroShare);
      }

      // Left-opponent pass adjustment scaled to Israeli Whist point units
      const discards = [hand[cand.i], hand[cand.j], hand[cand.k]];
      const suitCounts = [0, 0, 0, 0];
      let highGift = 0;
      let highDumpBonus = 0;
      for (let d = 0; d < 3; d++) {
        const c = discards[d];
        suitCounts[SUIT_RANK[c.suit]]++;
        if (c.rank === 14) {
          highGift += 2.8;
          highDumpBonus += 1.2;
        } else if (c.rank === 13) {
          highGift += 1.6;
          highDumpBonus += 0.7;
        } else if (c.rank === 12) {
          highGift += 0.6;
          highDumpBonus += 0.3;
        }
      }
      for (let s = 0; s < 4; s++) {
        if (suitCounts[s] >= 2) highGift += 1.0;
      }

      const passAdj =
        zeroShare >= 0.40
          ? highDumpBonus
          : zeroShare * highDumpBonus - (1 - zeroShare) * highGift;
      const totalEv = expectedEv + passAdj;

      if (totalEv > bestTotalEv + 1e-12) {
        bestTotalEv = totalEv;
        bestCand = cand;
      }
    }

    return [hand[bestCand.i], hand[bestCand.j], hand[bestCand.k]];
  };

  if (config.evModelFrischV31) {
    return evaluateFrischV31(
      fullMasks,
      hand,
      cardSuit,
      cardBit,
      nextMinBid,
      leadingLate,
      config,
    );
  }

  let bestScore = -Infinity;
  let bestI = 0;
  let bestJ = 1;
  let bestK = 2;

  const remMasks: [number, number, number, number] = [0, 0, 0, 0];

  for (let i = 0; i < n - 2; i++) {
    const si = cardSuit[i];
    const bi = cardBit[i];
    for (let j = i + 1; j < n - 1; j++) {
      const sj = cardSuit[j];
      const bj = cardBit[j];
      for (let k = j + 1; k < n; k++) {
        const sk = cardSuit[k];
        const bk = cardBit[k];

        remMasks[0] = fullMasks[0];
        remMasks[1] = fullMasks[1];
        remMasks[2] = fullMasks[2];
        remMasks[3] = fullMasks[3];
        remMasks[si] ^= bi;
        remMasks[sj] ^= bj;
        remMasks[sk] ^= bk;

        const off = scoreOffense(
          remMasks,
          hand[i],
          hand[j],
          hand[k],
          nextMinBid,
          evAware,
          leadingLate,
        );
        const zero = scoreZero(
          remMasks,
          hand[i],
          hand[j],
          hand[k],
          evAware,
          nextMinBid,
          leadingLate,
        );
        const total = off > zero ? off : zero;

        // Strictly greater preserves ascending canonical numericId tie-breaking
        if (total > bestScore + 1e-12) {
          bestScore = total;
          bestI = i;
          bestJ = j;
          bestK = k;
        }
      }
    }
  }

  return [hand[bestI], hand[bestJ], hand[bestK]];
}
