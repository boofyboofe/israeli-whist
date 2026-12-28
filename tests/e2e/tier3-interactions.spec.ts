import { expect, test } from '@playwright/test';
import {
  ALL_SEATS,
  ALL_SUITS,
  SUIT_RANK,
  WhistPage,
  expectedPlayerScore,
} from './helpers/whistPage';

test.describe('Tier 3 — Pairwise Cross-Feature Interactions', () => {
  test('T3-01: suitHierarchyEnabled = true × changeTrump (same-count stronger suit legal, weaker suit blocked)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    const { currentTrump, currentHighBid } = await wp.seekNonSpadesContractTurn({
      startSeed: 1,
      maxAttempts: 30,
      settings: { suitHierarchyEnabled: true },
    });

    await wp.ensureChangeTrumpTab();

    // Spades is strictly stronger than clubs/diamonds/hearts -> same-count Spades MUST be enabled
    expect(
      await wp.isBidPairActionable(currentHighBid, 'spades'),
      `With suitHierarchyEnabled=true, (${currentHighBid}, spades) must beat ${currentHighBid} ${currentTrump}`,
    ).toBe(true);

    // Strictly weaker OTHER suits at the same level MUST be blocked
    for (const suit of ALL_SUITS) {
      if (suit === currentTrump) continue;
      if (SUIT_RANK[suit] < SUIT_RANK[currentTrump]) {
        expect(
          await wp.isBidPairActionable(currentHighBid, suit),
          `(${currentHighBid}, ${suit}) must be blocked over ${currentHighBid} ${currentTrump}`,
        ).toBe(false);
      }
    }

    // Execute same-level Spades overcall and verify trump changes & other bids reset
    await wp.changeTrumpBid(currentHighBid, 'spades');
    const nextPrompt = await wp.waitForHumanAction();
    if (nextPrompt === 'trick_play') {
      expect(await wp.getHudTrump()).toBe('spades');
      expect(await wp.getSeatBid(0)).toBe(currentHighBid);
    } else {
      // An AI overcalled our Spades bid — assert concrete post-overcall reset invariants (Inv #4)
      expect(nextPrompt).toBe('bidding_contract');
      const trumpAfter = await wp.getHudTrump();
      expect(trumpAfter).not.toBeNull();
      expect(trumpAfter).not.toBe('spades');
      expect(await wp.getSeatBid(0)).toBeNull();
      const bidsAfter = await wp.getAllSeatBids();
      const numsAfter = bidsAfter.filter((b): b is number => b !== null);
      expect(numsAfter.length).toBeGreaterThan(0);
      expect(Math.max(...numsAfter)).toBeGreaterThanOrEqual(currentHighBid);
    }
  });

  test('T3-02: frischEscalatingMin (true vs false) × Frisch (same seed comparison)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Run 1: frischEscalatingMin = true (default)
    // Seek a frischSeed where Seat 0 gets bidding_opening post-Frisch (minBid = 6),
    // guaranteeing that in Run 2 (minBid = 5) either Seat 0 sees 5-spades enabled OR an AI opens at exactly 5.
    let frischSeed: number | null = null;
    let passedCards: [string, string, string] | null = null;

    for (let seed = 1; seed <= 40; seed++) {
      await wp.startNewGame({
        seed,
        fast: true,
        settings: { frischEscalatingMin: true },
      });
      let hitFrisch = false;
      for (let sub = 0; sub < 3; sub++) {
        const prompt = await wp.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await wp.passOpeningBid();
          continue;
        }
        if (prompt === 'frisch_passing') {
          hitFrisch = true;
          break;
        }
        break;
      }
      if (!hitFrisch) continue;

      const passed = await wp.completeFrischPass();
      const postFrischPrompt1 = await wp.waitForHumanAction();
      if (postFrischPrompt1 === 'bidding_opening') {
        frischSeed = seed;
        passedCards = passed;
        // Escalated minBid = 6: 5-spades must be blocked, 6-spades enabled, 6-NT blocked, 7-NT enabled
        expect(await wp.isBidPairActionable(5, 'spades')).toBe(false);
        expect(await wp.isBidPairActionable(6, 'spades')).toBe(true);
        expect(await wp.isBidPairActionable(6, 'NT')).toBe(false);
        expect(await wp.isBidPairActionable(7, 'NT')).toBe(true);
        break;
      }
    }

    expect(
      frischSeed,
      'Expected to find a seed reaching post-Frisch bidding_opening for Seat 0',
    ).not.toBeNull();
    expect(passedCards).not.toBeNull();

    // Run 2: EXACT SAME seed with frischEscalatingMin = false and identical 3 passed cards
    await wp.startNewGame({
      seed: frischSeed!,
      fast: true,
      settings: { frischEscalatingMin: false },
    });

    let reachedFrisch = false;
    for (let sub = 0; sub < 3; sub++) {
      const prompt = await wp.waitForHumanAction();
      if (prompt === 'bidding_opening') {
        await wp.passOpeningBid();
        continue;
      }
      if (prompt === 'frisch_passing') {
        reachedFrisch = true;
        break;
      }
      break;
    }
    expect(reachedFrisch, `Same frischSeed=${frischSeed} must deterministically trigger Frisch`).toBe(
      true,
    );

    await wp.completeFrischPass(passedCards!);
    const postFrischPrompt2 = await wp.waitForHumanAction();
    if (postFrischPrompt2 === 'bidding_opening') {
      // Fixed minBid = 5: 5-spades MUST be enabled, NT still min 7
      expect(await wp.isBidPairActionable(5, 'spades')).toBe(true);
      expect(await wp.isBidPairActionable(6, 'NT')).toBe(false);
      expect(await wp.isBidPairActionable(7, 'NT')).toBe(true);
    } else {
      // Non-vacuous & reset-safe (RULES.md §3.ג / Invariant #4):
      // In Run 1 (minBid = 6) on the exact same seed & passed cards, all preceding AIs passed
      // so Seat 0 saw bidding_opening; entering bidding_contract in Run 2 deterministically
      // proves a preceding AI opened at 5. If a subsequent AI legally overcalled with
      // changeTrump(6+), the 5 opener's bid was reset to null, so we assert an active trump
      // and max remaining bid >= 5 rather than requiring 5 to still be present in bids2.
      expect(postFrischPrompt2).toBe('bidding_contract');
      const hudTrump = await wp.getHudTrump();
      expect(hudTrump).not.toBeNull();
      const bids2 = await wp.getAllSeatBids();
      const nonNull2 = bids2.filter((b): b is number => b !== null);
      expect(nonNull2.length).toBeGreaterThanOrEqual(1);
      expect(Math.max(...nonNull2)).toBeGreaterThanOrEqual(5);
    }
  });

  test('T3-03: Rule of 13 × changeTrump (4th bidder CAN changeTrump even when Rule of 13 applies — Inv #6)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    const { currentTrump, currentHighBid, forbidden } = await wp.seekFourthBidderRuleOf13({
      startSeed: 1,
      maxAttempts: 35,
      requireForbiddenInRange: true,
    });

    // Under keepTrump, forbidden bid is blocked and notice is visible
    await wp.ensureKeepTrumpTab();
    expect(await wp.isRuleOf13NoticeVisible()).toBe(true);
    expect(await wp.isControlBlockedOrAbsent(wp.byTestId(`bid-num-${forbidden}`))).toBe(true);

    // Switch to changeTrump: legal overcalls MUST be enabled (Rule of 13 does NOT block changeTrump)
    await wp.ensureChangeTrumpTab();
    const enabledChanges = await wp.getEnabledChangeBids();
    expect(
      enabledChanges.length,
      `4th bidder must still have legal changeTrump options over ${currentHighBid} ${currentTrump}`,
    ).toBeGreaterThan(0);

    // Prefer an overcall at the forbidden count if legal, otherwise pick the lowest legal overcall
    const overcall =
      enabledChanges.find((c) => c.tricks === forbidden) ?? enabledChanges[0];
    await wp.changeTrumpBid(overcall.tricks, overcall.trump);

    // Executing changeTrump resets the other 3 bids and continues bidding (or completes all 3 AI re-bids to trick_play)
    const nextPrompt = await wp.waitForHumanAction();
    if (nextPrompt === 'trick_play') {
      expect(await wp.getHudTrump()).toBe(overcall.trump);
      expect(await wp.getSeatBid(0)).toBe(overcall.tricks);
    } else {
      expect(nextPrompt).toBe('bidding_contract');
      const trumpAfter = await wp.getHudTrump();
      expect(trumpAfter).not.toBeNull();
      expect(trumpAfter).not.toBe(overcall.trump);
      expect(await wp.getSeatBid(0)).toBeNull();
    }
  });

  test('T3-04: gameEndMode = "score" × targetScore (low target 15 ends game once a unique leader reaches >= 15)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    const targetScore = 15;
    await wp.startNewGame({
      seed: 304,
      fast: true,
      settings: { gameEndMode: 'score', targetScore },
    });

    const rounds = await wp.playFullGame({ maxRounds: 10 });
    expect(rounds.length).toBeGreaterThanOrEqual(1);

    const lastRound = rounds[rounds.length - 1];
    const maxScore = Math.max(...lastRound.scoresAfter);
    expect(maxScore, `Final max score must be >= targetScore (${targetScore})`).toBeGreaterThanOrEqual(
      targetScore,
    );

    // Must not have continued past an earlier round that already had a unique leader >= targetScore
    for (let i = 0; i < rounds.length - 1; i++) {
      const scores = rounds[i].scoresAfter;
      const top = Math.max(...scores);
      const topCount = scores.filter((s) => s === top).length;
      const shouldHaveEnded = top >= targetScore && topCount === 1;
      expect(
        shouldHaveEnded,
        `Game continued after round ${i + 1} despite unique leader at ${top} >= ${targetScore}`,
      ).toBe(false);
    }

    await expect(wp.byTestId('game-over-modal')).toBeVisible();
  });

  test('T3-05: keepTrump high bid × Up mode vs keepTrump 0-bid × Down mode', async ({ page }) => {
    const wp = new WhistPage(page);

    // Part A: Steer an Up round (sum > 13) using high keepTrump bid
    let observedUp = false;
    for (const seed of [305, 306, 307, 308]) {
      await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });
      const res = await wp.playThroughCurrentRound({ bidPolicy: 'high_up' });
      const sum = res.bids[0] + res.bids[1] + res.bids[2] + res.bids[3];
      if (sum > 13) {
        expect(res.gameMode).toBe('up');
        observedUp = true;
        break;
      }
    }
    expect(observedUp, 'Expected to steer an Up (sum > 13) round').toBe(true);

    // Part B: Steer a Down round (sum < 13) using 0-bid keepTrump
    let observedDown = false;
    for (const seed of [305, 306, 307, 308, 309, 310]) {
      await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });
      const res = await wp.playThroughCurrentRound({ bidPolicy: 'zero_if_legal' });
      const sum = res.bids[0] + res.bids[1] + res.bids[2] + res.bids[3];
      if (sum < 13) {
        expect(res.gameMode).toBe('down');
        observedDown = true;
        break;
      }
    }
    expect(observedDown, 'Expected to steer a Down (sum < 13) round').toBe(true);
  });

  test('T3-06: Up/Down mode × 0-bid scoring (+25 in Up vs +50 in Down)', async ({ page }) => {
    const wp = new WhistPage(page);

    let verifiedZeroDownSuccess = false;
    let verifiedZeroUpSuccess = false;

    // Phase 1: zero_if_legal + lowest cards — do NOT break on a busted 0-bid; require successful 0-bid scoring
    for (const seed of [311, 312, 313, 314, 315, 316, 317, 318, 319, 321]) {
      await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });
      const res = await wp.playThroughCurrentRound({
        bidPolicy: 'zero_if_legal',
        cardPolicy: 'lowest',
      });
      expect(res.gameMode).not.toBeNull();

      for (const seat of ALL_SEATS) {
        const expected = expectedPlayerScore(res.bids[seat], res.tricksWon[seat], res.gameMode!);
        expect(res.deltas[seat]).toBe(expected);

        if (res.bids[seat] === 0 && res.tricksWon[seat] === 0) {
          if (res.gameMode === 'down') {
            expect(res.deltas[seat]).toBe(50);
            verifiedZeroDownSuccess = true;
          } else {
            expect(res.deltas[seat]).toBe(25);
            verifiedZeroUpSuccess = true;
          }
        }
      }
      if (verifiedZeroDownSuccess) break;
    }

    // Phase 2: If Up 0-bid success was not yet observed, probe high_up rounds where weak AIs may bid 0
    if (!verifiedZeroUpSuccess) {
      for (const seed of [322, 323, 324, 325]) {
        await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });
        const res = await wp.playThroughCurrentRound({
          bidPolicy: 'high_up',
          cardPolicy: 'highest',
        });
        expect(res.gameMode).not.toBeNull();
        for (const seat of ALL_SEATS) {
          const expected = expectedPlayerScore(res.bids[seat], res.tricksWon[seat], res.gameMode!);
          expect(res.deltas[seat]).toBe(expected);
          if (res.bids[seat] === 0 && res.tricksWon[seat] === 0 && res.gameMode === 'up') {
            expect(res.deltas[seat]).toBe(25);
            verifiedZeroUpSuccess = true;
          }
        }
        if (verifiedZeroUpSuccess) break;
      }
    }

    expect(
      verifiedZeroDownSuccess || verifiedZeroUpSuccess,
      'Expected to observe and verify at least one successful 0-bid (+50 Down or +25 Up) without vacuous early exit on busts',
    ).toBe(true);
  });

  test('T3-07: UI toggles (4-color, CRT, sound, speed) & modals × Mid-round state persistence', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 320, fast: true, settings: { targetRounds: 1 } });

    let toggledMidRound = false;
    const res = await wp.playThroughCurrentRound({
      onTrickPlay: async (p, trickNumber) => {
        if (trickNumber === 3 && !toggledMidRound) {
          const handBefore = await p.getHandCardIds();
          const bidsBefore = await p.getAllSeatBids();
          const tricksBefore = await p.getAllSeatTricks();
          const trumpBefore = await p.getHudTrump();

          // Toggle all 4 HUD settings (toggle speed twice to restore fast mode) and open/close both modals mid-trick
          await p.toggleHudButton('btn-toggle-4color');
          await p.toggleHudButton('btn-toggle-crt');
          await p.toggleHudButton('btn-toggle-sound');
          await p.toggleHudButton('btn-speed-toggle');
          await p.toggleHudButton('btn-speed-toggle');

          await p.openScoreboard();
          await p.closeScoreboard();
          await p.openRules();
          await p.closeRules();

          // Verify 100% mid-round state persistence
          expect(await p.getHandCardIds()).toEqual(handBefore);
          expect(await p.getAllSeatBids()).toEqual(bidsBefore);
          expect(await p.getAllSeatTricks()).toEqual(tricksBefore);
          expect(await p.getHudTrump()).toBe(trumpBefore);

          toggledMidRound = true;
        }
        return false;
      },
    });

    expect(toggledMidRound).toBe(true);
    const totalTricks =
      res.tricksWon[0] + res.tricksWon[1] + res.tricksWon[2] + res.tricksWon[3];
    expect(totalTricks).toBe(13);
  });
});
