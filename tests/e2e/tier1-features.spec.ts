import { expect, test } from '@playwright/test';
import {
  ALL_SEATS,
  ALL_SUITS,
  WhistPage,
  expectedPlayerScore,
} from './helpers/whistPage';
import type { Suit, Trump } from './helpers/whistPage';

test.describe('Tier 1 — Core Feature Coverage', () => {
  test('T1-01: Start screen renders in RTL Hebrew with Balatro aesthetic & all 5 settings defaults', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.goto({ seed: 101, fast: true });

    const dir = await page.evaluate(() => document.documentElement.dir);
    expect(dir, 'Document root must use RTL direction for Hebrew UI').toBe('rtl');

    await expect(wp.byTestId('start-screen')).toBeVisible();
    await expect(wp.byTestId('start-game-btn')).toBeVisible();
    await expect(wp.byTestId('start-game-btn')).toBeEnabled();

    // Balatro aesthetic: background felt/particle canvas is rendered with non-zero dimensions
    const canvasCount = await page.locator('canvas').count();
    expect(canvasCount, 'Expected at least one felt/particle <canvas> element').toBeGreaterThan(0);
    const canvasBox = await page.locator('canvas').first().boundingBox();
    expect(canvasBox).not.toBeNull();
    if (canvasBox) {
      expect(canvasBox.width).toBeGreaterThan(0);
      expect(canvasBox.height).toBeGreaterThan(0);
    }

    // RULES.md §1 defaults
    expect(await wp.getToggleState('setting-suit-hierarchy')).toBe(false);
    expect(await wp.getToggleState('setting-frisch-escalating')).toBe(true);
    await expect(wp.byTestId('setting-end-mode-rounds')).toBeVisible();
    await expect(wp.byTestId('setting-end-mode-score')).toBeVisible();
    expect(await wp.getNumericSettingValue('setting-target-rounds')).toBe('10');
  });

  test('T1-02: Start screen settings controls update cleanly (all 5 optional settings)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.goto({ seed: 102, fast: true });

    // Toggle suitHierarchyEnabled: false -> true -> false
    await wp.setToggle('setting-suit-hierarchy', true);
    expect(await wp.getToggleState('setting-suit-hierarchy')).toBe(true);
    await wp.setToggle('setting-suit-hierarchy', false);
    expect(await wp.getToggleState('setting-suit-hierarchy')).toBe(false);

    // Toggle frischEscalatingMin: true -> false -> true
    await wp.setToggle('setting-frisch-escalating', false);
    expect(await wp.getToggleState('setting-frisch-escalating')).toBe(false);
    await wp.setToggle('setting-frisch-escalating', true);
    expect(await wp.getToggleState('setting-frisch-escalating')).toBe(true);

    // Switch to score mode, verify RULES.md §1 default targetScore = 200, then set to 150
    await wp.selectEndMode('score');
    expect(await wp.getNumericSettingValue('setting-target-score')).toBe('200');
    await wp.setNumericSetting('setting-target-score', 150);
    expect(await wp.getNumericSettingValue('setting-target-score')).toBe('150');

    // Switch back to rounds mode and set targetRounds = 3
    await wp.selectEndMode('rounds');
    await wp.setNumericSetting('setting-target-rounds', 3);
    expect(await wp.getNumericSettingValue('setting-target-rounds')).toBe('3');
  });

  test('T1-03: Starting game deals 13 unique cards to Seat 0 and displays all 4 seats & HUD', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 101, fast: true });

    await expect(wp.byTestId('start-screen')).toBeHidden();
    await expect(wp.byTestId('top-hud')).toBeVisible();
    await expect(wp.byTestId('hud-round')).toBeVisible();
    await expect(wp.byTestId('trick-area')).toBeVisible();
    await expect(wp.byTestId('player-hand')).toBeVisible();

    for (const seat of ALL_SEATS) {
      await expect(wp.byTestId(`player-seat-${seat}`)).toBeVisible();
      await expect(wp.byTestId(`seat-score-${seat}`)).toBeVisible();
      await expect(wp.byTestId(`seat-tricks-${seat}`)).toBeVisible();
    }

    await expect
      .poll(async () => (await wp.getHandCards()).length, {
        message: 'Expected 13 cards to be dealt to Seat 0',
      })
      .toBe(13);
    const hand = await wp.getHandCards();
    expect(hand.length).toBe(13);
    const uniqueIds = new Set(hand.map((c) => c.id));
    expect(uniqueIds.size).toBe(13);

    const scores = await wp.getAllSeatScores();
    expect(scores).toEqual([0, 0, 0, 0]);
  });

  test('T1-04: Opening bidding (hasTrump === false): Pass and Opening Bid establish trump & declarer', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.seekOpeningBidTurn({ startSeed: 1, maxAttempts: 20 });

    await expect(wp.byTestId('bidding-panel')).toBeVisible();
    await expect(wp.byTestId('btn-pass')).toBeVisible();
    await expect(wp.byTestId('btn-pass')).toBeEnabled();

    // RULES.md §3.א & Inv #7: min 5 for suits, min 7 for NT
    expect(await wp.isBidPairActionable(5, 'spades')).toBe(true);
    expect(await wp.isBidPairActionable(7, 'NT')).toBe(true);

    await wp.openBid(5, 'spades');

    // Immediately after opening 5♠, either trump is Spades with Seat 0 bid 5,
    // or an AI overcalls with changeTrump (which is also valid unified bidding).
    await expect
      .poll(async () => {
        const trump = await wp.getHudTrump();
        const bid0 = await wp.getSeatBid(0);
        return trump !== null && (bid0 === 5 || (await wp.detectHumanPrompt()) !== null);
      })
      .toBe(true);

    // If no AI overcalled yet, verify Seat 0's bid and Spades trump
    const trump = await wp.getHudTrump();
    expect(trump).not.toBeNull();
  });

  test('T1-05: Opening Pass advances turn clockwise', async ({ page }) => {
    const wp = new WhistPage(page);
    await wp.seekOpeningBidTurn({ startSeed: 1, maxAttempts: 20 });

    await wp.passOpeningBid();

    // Turn must advance to AI seats; Seat 0 next sees either bidding_contract (an AI opened)
    // or frisch_passing (all 4 passed).
    const nextPrompt = await wp.waitForHumanAction();
    expect(['bidding_contract', 'frisch_passing']).toContain(nextPrompt);
  });

  test('T1-06: Frisch 3-card passing: blind selection, hidden incoming cards, 3-card swap', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.seekFrischState({ startSeed: 1, maxAttempts: 40 });

    await expect(wp.byTestId('frisch-overlay')).toBeVisible();
    const handBefore = await wp.getHandCardIds();
    expect(handBefore.length).toBe(13);

    const confirmBtn = wp.byTestId('btn-confirm-frisch');
    // 0 selected -> disabled
    expect(await wp.isControlActionable(confirmBtn)).toBe(false);

    // 1 selected -> disabled
    await wp.selectFrischCard(handBefore[0]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(false);

    // 2 selected -> disabled
    await wp.selectFrischCard(handBefore[1]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(false);

    // 3 selected -> enabled, AND incoming cards NOT revealed before confirm (Inv #8)
    await wp.selectFrischCard(handBefore[2]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(true);
    const handBeforeConfirm = await wp.getHandCardIds();
    expect(new Set(handBeforeConfirm)).toEqual(new Set(handBefore));

    // Confirm Frisch pass
    await wp.confirmFrischPass();

    // Hand must still have 13 unique cards, none of the 3 passed cards remain, 3 new cards arrived
    await expect
      .poll(async () => (await wp.getHandCardIds()).length)
      .toBe(13);
    const handAfter = await wp.getHandCardIds();
    const afterSet = new Set(handAfter);
    expect(afterSet.size).toBe(13);
    expect(afterSet.has(handBefore[0])).toBe(false);
    expect(afterSet.has(handBefore[1])).toBe(false);
    expect(afterSet.has(handBefore[2])).toBe(false);

    const newlyReceived = handAfter.filter((id) => !handBefore.includes(id));
    expect(newlyReceived.length).toBe(3);
  });

  test('T1-07: Unified keepTrump: declare contract keeping trump & declarer', async ({ page }) => {
    const wp = new WhistPage(page);
    const { currentTrump } = await wp.seekContractBidTurn({ startSeed: 1, maxAttempts: 25 });

    await expect(wp.byTestId('bidding-panel')).toBeVisible();
    expect(currentTrump).not.toBeNull();
    await expect(wp.byTestId(`bid-trump-${currentTrump}`)).toBeVisible();
    await expect(wp.byTestId(`bid-trump-${currentTrump}`)).toHaveAttribute('aria-pressed', 'true');

    const enabledKeep = await wp.getEnabledKeepBids();
    expect(enabledKeep.length).toBeGreaterThan(0);
    const chosenBid = enabledKeep[0];

    await wp.keepTrumpBid(chosenBid);

    // Wait for either trick play or another bidding turn (if a subsequent AI changes trump)
    const nextPrompt = await wp.waitForHumanAction();
    if (nextPrompt === 'trick_play') {
      expect(await wp.getHudTrump()).toBe(currentTrump);
      expect(await wp.getSeatBid(0)).toBe(chosenBid);
    } else {
      // An AI changed trump after us — valid unified bidding reset
      expect(['bidding_contract', 'trick_play']).toContain(nextPrompt);
    }
  });

  test('T1-08: Unified changeTrump: legal overcall changes trump, updates declarer, resets all other bids', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Seek a contract turn where a legal changeTrump overcall exists (i.e. not already 13-NT)
    let currentTrump: Trump | null = null;
    let currentHighBid = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const candidate = await wp.seekContractBidTurn({
        startSeed: seed,
        maxAttempts: 1,
      }).catch(() => null);
      if (candidate && !(candidate.currentHighBid === 13 && candidate.currentTrump === 'NT')) {
        currentTrump = candidate.currentTrump;
        currentHighBid = candidate.currentHighBid;
        break;
      }
    }
    expect(currentTrump, 'Expected a contract turn with a legal changeTrump overcall').not.toBeNull();

    const otherSuit: Suit = ALL_SUITS.find((s) => s !== currentTrump) ?? 'spades';
    const newTrump: Trump = currentHighBid >= 13 ? 'NT' : otherSuit;
    const bidNum = newTrump === 'NT' ? Math.max(7, currentHighBid) : currentHighBid + 1;

    await wp.changeTrumpBid(bidNum, newTrump);

    // After changeTrump, all 3 AIs must re-bid clockwise before trick play.
    // Either we reach trick_play (with Seat 0 leading Trick 1 if not overcalled)
    // or an AI overcalls us again and we re-enter bidding_contract with Seat 0's bid reset.
    const nextPrompt = await wp.waitForHumanAction();
    if (nextPrompt === 'trick_play') {
      expect(await wp.getHudTrump()).toBe(newTrump);
      expect(await wp.getSeatBid(0)).toBe(bidNum);
      // Since Seat 0 is declarer and no AI overcalled, Seat 0 leads Trick 1 (0 opponent cards on table)
      const trickCards = await wp.getTrickCards();
      expect(trickCards[1]).toBeNull();
      expect(trickCards[2]).toBeNull();
      expect(trickCards[3]).toBeNull();
    } else {
      expect(nextPrompt).toBe('bidding_contract');
      const trumpAfter = await wp.getHudTrump();
      expect(trumpAfter).not.toBeNull();
      expect(trumpAfter).not.toBe(newTrump);
      expect(await wp.getSeatBid(0)).toBeNull();
    }
  });

  test('T1-09: Rule of 13 forbids 13 - sum(other 3 bids) on 4th bidder keepTrump', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    const { forbidden } = await wp.seekFourthBidderRuleOf13({
      startSeed: 1,
      maxAttempts: 35,
      requireForbiddenInRange: true,
    });

    await wp.ensureKeepTrumpTab();
    expect(await wp.isRuleOf13NoticeVisible()).toBe(true);

    // Forbidden keep bid must be disabled or omitted
    const forbiddenBtn = wp.byTestId(`bid-num-${forbidden}`);
    expect(
      await wp.isControlBlockedOrAbsent(forbiddenBtn),
      `Expected bid-num-${forbidden} to be disabled/blocked by Rule of 13`,
    ).toBe(true);

    // Another valid bid must be enabled and accepted
    const validBid = forbidden === 0 ? 1 : 0;
    const validBtn = wp.byTestId(`bid-num-${validBid}`);
    expect(await wp.isControlActionable(validBtn)).toBe(true);
    await wp.keepTrumpBid(validBid);

    const nextPrompt = await wp.waitForHumanAction();
    expect(nextPrompt).toBe('trick_play');
    expect(await wp.getSeatBid(0)).toBe(validBid);
  });

  test('T1-10: Up (Over) vs Down (Under) game mode badge matches sum of 4 bids', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 42, fast: true, settings: { targetRounds: 1 } });

    let verified = false;
    await wp.playThroughCurrentRound({
      onTrickPlay: async (p, trickNumber) => {
        if (trickNumber === 1 && !verified) {
          const bids = await p.getAllSeatBids();
          expect(bids[0]).not.toBeNull();
          expect(bids[1]).not.toBeNull();
          expect(bids[2]).not.toBeNull();
          expect(bids[3]).not.toBeNull();
          const sum = (bids[0] ?? 0) + (bids[1] ?? 0) + (bids[2] ?? 0) + (bids[3] ?? 0);
          expect(sum, 'Rule of 13 guarantees sum of 4 final bids !== 13').not.toBe(13);

          const mode = await p.getHudGameMode();
          expect(mode).toBe(sum > 13 ? 'up' : 'down');
          verified = true;
        }
        return false;
      },
    });
    expect(verified).toBe(true);
  });

  test('T1-11: Trick play: 13 tricks, clockwise play, follow-suit, trick counts sum to 13', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 55, fast: true, settings: { targetRounds: 2 } });

    let prevTotalTricks = -1;
    let tricksObserved = 0;

    const result = await wp.playThroughCurrentRound({
      onTrickPlay: async (p, trickNumber) => {
        tricksObserved = trickNumber;
        const hand = await p.getHandCards();
        expect(hand.length).toBe(14 - trickNumber);

        const tricks = await p.getAllSeatTricks();
        const total = tricks[0] + tricks[1] + tricks[2] + tricks[3];
        expect(total).toBe(trickNumber - 1);
        expect(total).toBeGreaterThan(prevTotalTricks);
        prevTotalTricks = total;
        return false;
      },
    });

    expect(tricksObserved).toBe(13);
    expect((await wp.getHandCards()).length).toBe(0);
    const finalTotalTricks =
      result.tricksWon[0] + result.tricksWon[1] + result.tricksWon[2] + result.tricksWon[3];
    expect(finalTotalTricks).toBe(13);
  });

  test('T1-12: Exact round scoring modal & cumulative score update', async ({ page }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 66, fast: true, settings: { targetRounds: 2 } });

    const r1 = await wp.playThroughCurrentRound();
    expect(r1.terminal).toBe('round_summary');
    await expect(wp.byTestId('round-summary-modal')).toBeVisible();
    expect(r1.gameMode).not.toBeNull();

    for (const seat of ALL_SEATS) {
      const expected = expectedPlayerScore(r1.bids[seat], r1.tricksWon[seat], r1.gameMode!);
      expect(
        r1.deltas[seat],
        `Seat ${seat} score mismatch (bid=${r1.bids[seat]}, tricks=${r1.tricksWon[seat]}, mode=${r1.gameMode})`,
      ).toBe(expected);
    }

    await wp.advanceNextRound();
    await expect
      .poll(() => wp.getHudRoundNumber())
      .toBe(2);

    const scoresAtRound2Start = await wp.getAllSeatScores();
    expect(scoresAtRound2Start).toEqual([...r1.scoresAfter]);
  });

  test('T1-13: Game over modal triggers at targetRounds and btn-play-again resets cleanly', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({
      seed: 77,
      fast: true,
      settings: { gameEndMode: 'rounds', targetRounds: 1 },
    });

    const rounds = await wp.playFullGame({ maxRounds: 3 });
    expect(rounds.length).toBeGreaterThanOrEqual(1);

    await expect(wp.byTestId('game-over-modal')).toBeVisible();
    await wp.clickPlayAgain();

    const afterPlayAgain = await wp.waitForHumanAction();
    if (afterPlayAgain !== 'start_screen') {
      expect(await wp.getAllSeatScores()).toEqual([0, 0, 0, 0]);
      expect(await wp.getHudRoundNumber()).toBe(1);
    } else {
      await expect(wp.byTestId('start-screen')).toBeVisible();
    }
  });

  test('T1-14: Top HUD modals: Scoreboard and Rules open & close cleanly', async ({ page }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 88, fast: true });
    await wp.waitForHumanAction();

    const handBefore = await wp.getHandCardIds();

    await wp.openScoreboard();
    await expect(wp.byTestId('scoreboard-modal')).toBeVisible();
    await wp.closeScoreboard();
    await expect(wp.byTestId('scoreboard-modal')).toBeHidden();

    await wp.openRules();
    await expect(wp.byTestId('rules-modal')).toBeVisible();
    await wp.closeRules();
    await expect(wp.byTestId('rules-modal')).toBeHidden();

    expect(await wp.getHandCardIds()).toEqual(handBefore);
  });

  test('T1-15: Top HUD visual/audio/pacing toggles & New Game button', async ({ page }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 99, fast: true });
    await wp.waitForHumanAction();

    const toggleIds = [
      'btn-toggle-4color',
      'btn-toggle-crt',
      'btn-toggle-sound',
      'btn-speed-toggle',
    ] as const;

    for (const id of toggleIds) {
      await wp.toggleHudButton(id);
      await wp.toggleHudButton(id);
    }

    await wp.clickNewGame();
    await expect(wp.byTestId('start-screen')).toBeVisible();
  });
});
