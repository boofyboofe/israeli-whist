import {
  SUIT_RANK,
  nextSeat,
  type Card,
  type PlayerView,
  type Seat,
  type Suit,
} from '../engine';
import type { ExactKnowledge, SuitMasks, VoidTable } from './types';

export const FULL_SUIT_MASK = 0x1fff; // 13 bits set (ranks 2..14)

export const INDEX_TO_SUIT: readonly [Suit, Suit, Suit, Suit] = [
  'clubs',
  'diamonds',
  'hearts',
  'spades',
];

/** Precomputed popcount table for 13-bit masks (0..8191). */
const POPCOUNT_13 = new Uint8Array(8192);
for (let i = 1; i < 8192; i++) {
  POPCOUNT_13[i] = POPCOUNT_13[i >> 1] + (i & 1);
}

export function cardToSuitIdx(card: Card): number {
  return SUIT_RANK[card.suit];
}

export function cardToRankIdx(card: Card): number {
  return card.rank - 2;
}

export function cardToRankBit(card: Card): number {
  return 1 << (card.rank - 2);
}

export function numericIdToSuitIdx(numericId: number): number {
  return (numericId / 13) | 0;
}

export function numericIdToRankIdx(numericId: number): number {
  return numericId % 13;
}

export function suitRankToNumericId(suitIdx: number, rankIdx: number): number {
  return suitIdx * 13 + rankIdx;
}

export function popcount13(mask: number): number {
  return POPCOUNT_13[mask & FULL_SUIT_MASK];
}

export function countSuitMasks(masks: SuitMasks): number {
  return (
    POPCOUNT_13[masks[0] & FULL_SUIT_MASK] +
    POPCOUNT_13[masks[1] & FULL_SUIT_MASK] +
    POPCOUNT_13[masks[2] & FULL_SUIT_MASK] +
    POPCOUNT_13[masks[3] & FULL_SUIT_MASK]
  );
}

/** Returns highest rank (2..14) present in mask, or 0 if mask is empty. */
export function highestRankFromMask(mask: number): number {
  const m = mask & FULL_SUIT_MASK;
  if (m === 0) return 0;
  return 2 + (31 - Math.clz32(m));
}

/** Returns lowest rank index (0..12) present in mask, or -1 if mask is empty. */
export function lowestRankIdxFromMask(mask: number): number {
  const m = mask & FULL_SUIT_MASK;
  if (m === 0) return -1;
  return 31 - Math.clz32(m & -m);
}

/** Returns highest rank index (0..12) present in mask, or -1 if mask is empty. */
export function highestRankIdxFromMask(mask: number): number {
  const m = mask & FULL_SUIT_MASK;
  if (m === 0) return -1;
  return 31 - Math.clz32(m);
}

function emptySuitMasks(): SuitMasks {
  return [0, 0, 0, 0];
}

/**
 * Layer 1: Exact deductive card tracking from strictly public PlayerView information.
 * Tracks played cards, detected voids (completed + current tricks), legal memory of
 * own Frisch pass, and runs fixed-point constraint propagation.
 */
export function buildExactKnowledge(view: PlayerView): ExactKnowledge {
  const mySeat = view.mySeat;
  const playedMask: SuitMasks = emptySuitMasks();
  const knownVoids: VoidTable = [
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
  ];
  const knownCardsHeld: [SuitMasks, SuitMasks, SuitMasks, SuitMasks] = [
    emptySuitMasks(),
    emptySuitMasks(),
    emptySuitMasks(),
    emptySuitMasks(),
  ];

  // 1. Scan completedTricks for played cards and voids
  for (let t = 0; t < view.completedTricks.length; t++) {
    const plays = view.completedTricks[t].plays;
    if (plays.length === 0) continue;
    const leadSuitIdx = SUIT_RANK[plays[0].card.suit];
    for (let i = 0; i < plays.length; i++) {
      const play = plays[i];
      const sIdx = SUIT_RANK[play.card.suit];
      const rBit = 1 << (play.card.rank - 2);
      playedMask[sIdx] |= rBit;
      if (sIdx !== leadSuitIdx) {
        knownVoids[play.seat][leadSuitIdx] = true;
      }
    }
  }

  // 2. Scan currentTrick for played cards and voids
  if (view.currentTrick.length > 0) {
    const leadSuitIdx = SUIT_RANK[view.currentTrick[0].card.suit];
    for (let i = 0; i < view.currentTrick.length; i++) {
      const play = view.currentTrick[i];
      const sIdx = SUIT_RANK[play.card.suit];
      const rBit = 1 << (play.card.rank - 2);
      playedMask[sIdx] |= rBit;
      if (sIdx !== leadSuitIdx) {
        knownVoids[play.seat][leadSuitIdx] = true;
      }
    }
  }

  // 3. Populate myHand
  for (let i = 0; i < view.myHand.length; i++) {
    const card = view.myHand[i];
    knownCardsHeld[mySeat][SUIT_RANK[card.suit]] |= 1 << (card.rank - 2);
  }
  for (let s = 0; s < 4; s++) {
    if (knownCardsHeld[mySeat][s] === 0) {
      knownVoids[mySeat][s] = true;
    }
  }

  const cardsRemaining: [number, number, number, number] = [
    view.handCounts[0],
    view.handCounts[1],
    view.handCounts[2],
    view.handCounts[3],
  ];
  cardsRemaining[mySeat] = view.myHand.length;

  // 4. Legal memory of own latest Frisch pass to left neighbor (with all 5 guards)
  if (view.phase !== 'frisch_passing' && view.frischPassedByMe.length > 0) {
    const leftSeat = nextSeat(mySeat);
    let knownCountLeft = countSuitMasks(knownCardsHeld[leftSeat]);
    for (let i = 0; i < view.frischPassedByMe.length; i++) {
      const c = view.frischPassedByMe[i];
      const sIdx = SUIT_RANK[c.suit];
      const rBit = 1 << (c.rank - 2);
      if (
        (playedMask[sIdx] & rBit) === 0 &&
        (knownCardsHeld[mySeat][sIdx] & rBit) === 0 &&
        (knownCardsHeld[leftSeat][sIdx] & rBit) === 0 &&
        !knownVoids[leftSeat][sIdx] &&
        knownCountLeft < cardsRemaining[leftSeat]
      ) {
        knownCardsHeld[leftSeat][sIdx] |= rBit;
        knownCountLeft++;
      }
    }
  }

  const unknownSlots: [number, number, number, number] = [0, 0, 0, 0];
  for (let p = 0; p < 4; p++) {
    if (p === mySeat) {
      unknownSlots[p] = 0;
    } else {
      const held = countSuitMasks(knownCardsHeld[p]);
      unknownSlots[p] = Math.max(0, cardsRemaining[p] - held);
    }
  }

  const unseenMask: SuitMasks = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    const accounted =
      playedMask[s] |
      knownCardsHeld[0][s] |
      knownCardsHeld[1][s] |
      knownCardsHeld[2][s] |
      knownCardsHeld[3][s];
    unseenMask[s] = FULL_SUIT_MASK & ~accounted;
  }

  // 5. Fixed-point constraint propagation (max 12 iterations)
  for (let iter = 0; iter < 12; iter++) {
    let changed = false;

    // Mark zero-slot players void in any suit where they hold no known cards
    for (let p = 0; p < 4; p++) {
      if (p === mySeat || unknownSlots[p] > 0) continue;
      for (let s = 0; s < 4; s++) {
        if (knownCardsHeld[p][s] === 0 && !knownVoids[p][s]) {
          knownVoids[p][s] = true;
          changed = true;
        }
      }
    }

    // Rule A: Unique-holder rule per suit
    for (let s = 0; s < 4; s++) {
      const mask = unseenMask[s];
      if (mask === 0) continue;
      let eligibleSeat = -1;
      let eligibleCount = 0;
      for (let p = 0; p < 4; p++) {
        if (p === mySeat) continue;
        if (unknownSlots[p] > 0 && !knownVoids[p][s]) {
          eligibleSeat = p;
          eligibleCount++;
        }
      }
      if (eligibleCount === 1 && eligibleSeat !== -1) {
        const cnt = popcount13(mask);
        if (cnt <= unknownSlots[eligibleSeat]) {
          knownCardsHeld[eligibleSeat][s] |= mask;
          unknownSlots[eligibleSeat] -= cnt;
          unseenMask[s] = 0;
          changed = true;
        }
      }
    }

    // Rule B: Exact-capacity rule per opponent
    for (let p = 0; p < 4; p++) {
      if (p === mySeat || unknownSlots[p] <= 0) continue;
      let eligibleCards = 0;
      for (let s = 0; s < 4; s++) {
        if (!knownVoids[p][s]) {
          eligibleCards += popcount13(unseenMask[s]);
        }
      }
      if (eligibleCards === unknownSlots[p] && eligibleCards > 0) {
        for (let s = 0; s < 4; s++) {
          if (!knownVoids[p][s] && unseenMask[s] !== 0) {
            knownCardsHeld[p][s] |= unseenMask[s];
            unseenMask[s] = 0;
          }
        }
        unknownSlots[p] = 0;
        changed = true;
      }
    }

    if (!changed) break;
  }

  // 6. Derived lookups
  const allUnseenByMeMask: SuitMasks = [0, 0, 0, 0];
  const unseenCount: [number, number, number, number] = [0, 0, 0, 0];
  const highestUnseenRank: [number, number, number, number] = [0, 0, 0, 0];

  for (let s = 0; s < 4; s++) {
    const m = FULL_SUIT_MASK & ~playedMask[s] & ~knownCardsHeld[mySeat][s];
    allUnseenByMeMask[s] = m;
    unseenCount[s] = popcount13(m);
    highestUnseenRank[s] = highestRankFromMask(m);
  }

  const trumpExhausted =
    view.currentTrump !== null &&
    view.currentTrump !== 'NT' &&
    unseenCount[SUIT_RANK[view.currentTrump]] === 0;

  return {
    mySeat,
    playedMask,
    knownVoids,
    cardsRemaining,
    knownCardsHeld,
    unknownSlots,
    unseenMask,
    allUnseenByMeMask,
    unseenCount,
    highestUnseenRank,
    trumpExhausted,
  };
}

/**
 * Returns a copy of ExactKnowledge updated with one played card (used in lookahead).
 */
export function cloneKnowledgeWithCardPlayed(
  base: ExactKnowledge,
  seat: Seat,
  suitIdx: number,
  rankIdx: number,
  leadSuitIdx: number,
  trumpIdx = -1,
): ExactKnowledge {
  const rBit = 1 << rankIdx;
  const playedMask: SuitMasks = [
    base.playedMask[0],
    base.playedMask[1],
    base.playedMask[2],
    base.playedMask[3],
  ];
  playedMask[suitIdx] |= rBit;

  const knownVoids: VoidTable = [
    [...base.knownVoids[0]] as [boolean, boolean, boolean, boolean],
    [...base.knownVoids[1]] as [boolean, boolean, boolean, boolean],
    [...base.knownVoids[2]] as [boolean, boolean, boolean, boolean],
    [...base.knownVoids[3]] as [boolean, boolean, boolean, boolean],
  ];
  if (suitIdx !== leadSuitIdx) {
    knownVoids[seat][leadSuitIdx] = true;
  }

  const knownCardsHeld: [SuitMasks, SuitMasks, SuitMasks, SuitMasks] = [
    [...base.knownCardsHeld[0]] as SuitMasks,
    [...base.knownCardsHeld[1]] as SuitMasks,
    [...base.knownCardsHeld[2]] as SuitMasks,
    [...base.knownCardsHeld[3]] as SuitMasks,
  ];
  const wasKnown = (knownCardsHeld[seat][suitIdx] & rBit) !== 0;
  knownCardsHeld[seat][suitIdx] &= ~rBit;

  const cardsRemaining: [number, number, number, number] = [
    base.cardsRemaining[0],
    base.cardsRemaining[1],
    base.cardsRemaining[2],
    base.cardsRemaining[3],
  ];
  cardsRemaining[seat] = Math.max(0, cardsRemaining[seat] - 1);

  const unknownSlots: [number, number, number, number] = [
    base.unknownSlots[0],
    base.unknownSlots[1],
    base.unknownSlots[2],
    base.unknownSlots[3],
  ];
  if (!wasKnown && seat !== base.mySeat) {
    unknownSlots[seat] = Math.max(0, unknownSlots[seat] - 1);
  }

  const unseenMask: SuitMasks = [
    base.unseenMask[0],
    base.unseenMask[1],
    base.unseenMask[2],
    base.unseenMask[3],
  ];
  unseenMask[suitIdx] &= ~rBit;

  const allUnseenByMeMask: SuitMasks = [0, 0, 0, 0];
  const unseenCount: [number, number, number, number] = [0, 0, 0, 0];
  const highestUnseenRank: [number, number, number, number] = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    const m =
      FULL_SUIT_MASK & ~playedMask[s] & ~knownCardsHeld[base.mySeat][s];
    allUnseenByMeMask[s] = m;
    unseenCount[s] = popcount13(m);
    highestUnseenRank[s] = highestRankFromMask(m);
  }

  const trumpExhausted =
    trumpIdx >= 0 ? unseenCount[trumpIdx] === 0 : base.trumpExhausted;

  return {
    mySeat: base.mySeat,
    playedMask,
    knownVoids,
    cardsRemaining,
    knownCardsHeld,
    unknownSlots,
    unseenMask,
    allUnseenByMeMask,
    unseenCount,
    highestUnseenRank,
    trumpExhausted,
  };
}
