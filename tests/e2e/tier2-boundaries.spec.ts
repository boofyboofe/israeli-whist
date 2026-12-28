import { expect, test } from '@playwright/test';
import {
  ALL_SEATS,
  ALL_SUITS,
  WhistPage,
  assertNoBoundingBoxOverlap,
  assertNoHorizontalOverflow,
  assertVisibleWithinViewport,
  computeLegalHandCards,
  deduceLeadSuit,
  expectedPlayerScore,
} from './helpers/whistPage';
import type { Suit } from './helpers/whistPage';

test.describe('Tier 2 — Boundary, Edge & Corner Cases', () => {
  test('T2-01: Target rounds / target score boundary inputs (min 1, invalid 0 / negative / empty rejected or clamped)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.goto({ seed: 201, fast: true });

    // Invalid rounds inputs: 0, -5, empty -> must either clamp to >= 1 or disable start-game-btn
    await wp.selectEndMode('rounds');
    for (const invalidVal of ['0', '-5', '']) {
      await wp.setNumericSetting('setting-target-rounds', invalidVal);
      const roundsInput = await wp.resolveNumericInput('setting-target-rounds');
      await roundsInput.blur();
      const currentVal = await wp.getNumericSettingValue('setting-target-rounds');
      const parsed = Number.parseInt(currentVal, 10);
      const startActionable = await wp.isControlActionable(wp.byTestId('start-game-btn'));
      const clampedToPositive = !Number.isNaN(parsed) && parsed >= 1;
      expect(
        clampedToPositive || !startActionable,
        `Invalid targetRounds="${invalidVal}" must either clamp to >= 1 or disable start-game-btn (got value="${currentVal}", actionable=${String(startActionable)})`,
      ).toBe(true);
    }

    // Valid minimum targetRounds = 1
    await wp.setNumericSetting('setting-target-rounds', 1);
    expect(await wp.isControlActionable(wp.byTestId('start-game-btn'))).toBe(true);

    // Invalid score inputs: 0, -10, empty
    await wp.selectEndMode('score');
    for (const invalidVal of ['0', '-10', '']) {
      await wp.setNumericSetting('setting-target-score', invalidVal);
      const scoreInput = await wp.resolveNumericInput('setting-target-score');
      await scoreInput.blur();
      const currentVal = await wp.getNumericSettingValue('setting-target-score');
      const parsed = Number.parseInt(currentVal, 10);
      const startActionable = await wp.isControlActionable(wp.byTestId('start-game-btn'));
      const clampedToPositive = !Number.isNaN(parsed) && parsed >= 1;
      expect(
        clampedToPositive || !startActionable,
        `Invalid targetScore="${invalidVal}" must either clamp to >= 1 or disable start-game-btn (got value="${currentVal}", actionable=${String(startActionable)})`,
      ).toBe(true);
    }

    // Valid low targetScore = 10 starts cleanly
    await wp.setNumericSetting('setting-target-score', 10);
    await wp.startGame();
    await expect(wp.byTestId('top-hud')).toBeVisible();
  });

  test('T2-02: Full 52-card conservation & valid ranks/suits across a round', async ({ page }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({ seed: 202, fast: true, settings: { targetRounds: 1 } });

    const seenInHand = new Set<string>();
    const playedByHuman = new Set<string>();
    const observedOpponentCards = new Set<string>();

    const result = await wp.playThroughCurrentRound({
      onTrickPlay: async (p, trickNumber) => {
        // Snapshot post-Frisch / post-redeal hand at Trick 1 before Seat 0 plays
        if (trickNumber === 1) {
          const trickStartHand = await p.getHandCards();
          expect(trickStartHand.length).toBe(13);
          for (const card of trickStartHand) {
            expect(ALL_SUITS).toContain(card.suit);
            expect(card.rank).toBeGreaterThanOrEqual(2);
            expect(card.rank).toBeLessThanOrEqual(14);
            expect(seenInHand.has(card.id), `Duplicate card in Seat 0 hand: ${card.id}`).toBe(false);
            seenInHand.add(card.id);
          }
        }

        const trickCards = await p.getTrickCards();
        for (const seat of [1, 2, 3] as const) {
          const card = trickCards[seat];
          if (card) {
            expect(ALL_SUITS).toContain(card.suit);
            expect(card.rank).toBeGreaterThanOrEqual(2);
            expect(card.rank).toBeLessThanOrEqual(14);
            expect(
              seenInHand.has(card.id),
              `Opponent played card ${card.id} that belongs to Seat 0's trick-play hand`,
            ).toBe(false);
            expect(
              observedOpponentCards.has(card.id),
              `Opponent played duplicate card ${card.id} across tricks`,
            ).toBe(false);
            observedOpponentCards.add(card.id);
          }
        }
        const chosen = await p.playLegalCard('lowest');
        expect(
          playedByHuman.has(chosen.id),
          `Seat 0 played duplicate card ${chosen.id}`,
        ).toBe(false);
        expect(
          seenInHand.has(chosen.id),
          `Seat 0 played card ${chosen.id} not present in Trick 1 hand snapshot`,
        ).toBe(true);
        playedByHuman.add(chosen.id);
        return true;
      },
    });

    expect(seenInHand.size).toBe(13);
    expect(playedByHuman.size).toBe(13);
    const totalTricks =
      result.tricksWon[0] + result.tricksWon[1] + result.tricksWon[2] + result.tricksWon[3];
    expect(totalTricks).toBe(13);
  });

  test('T2-03: suitHierarchyEnabled = false blocks same-count suit overcall but ALLOWS same-count NT (Inv #2 & #3)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Seek a contract turn where currentTrump is a regular suit (not NT) with suitHierarchyEnabled = false
    let foundTrump: Suit | null = null;
    let foundHighBid = 0;

    for (let seed = 1; seed <= 30; seed++) {
      await wp.startNewGame({
        seed,
        fast: true,
        settings: { suitHierarchyEnabled: false },
      });
      for (let sub = 0; sub < 4; sub++) {
        const prompt = await wp.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await wp.passOpeningBid();
          continue;
        }
        if (prompt === 'bidding_contract') {
          const t = await wp.getHudTrump();
          const bids = await wp.getAllSeatBids();
          const nums = bids.filter((b): b is number => b !== null);
          if (t && t !== 'NT' && nums.length > 0) {
            foundTrump = t;
            foundHighBid = Math.max(...nums);
          }
        }
        break;
      }
      if (foundTrump !== null) break;
    }

    expect(foundTrump, 'Expected to find a regular-suit contract turn').not.toBeNull();
    await wp.ensureChangeTrumpTab();

    // Inv #3: ALL 3 other suits at currentHighBid MUST be blocked when suitHierarchyEnabled === false
    for (const suit of ALL_SUITS) {
      if (suit === foundTrump) continue;
      expect(
        await wp.isBidPairActionable(foundHighBid, suit),
        `With suitHierarchyEnabled=false, (${foundHighBid}, ${suit}) must be blocked over ${foundHighBid} ${foundTrump}`,
      ).toBe(false);
    }

    // Inv #2 & #7: NT beats any suit at the same count iff count >= 7; otherwise 7-NT is enabled
    if (foundHighBid >= 7) {
      expect(
        await wp.isBidPairActionable(foundHighBid, 'NT'),
        `(${foundHighBid}, NT) must be enabled over ${foundHighBid} ${foundTrump}`,
      ).toBe(true);
    } else {
      expect(await wp.isBidPairActionable(foundHighBid, 'NT')).toBe(false);
      expect(await wp.isBidPairActionable(7, 'NT')).toBe(true);
    }
  });

  test('T2-04: NT floor strictly enforces max(7, minBid) in both openBid and changeTrump (Inv #7)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Part A: Opening bid NT floor
    await wp.seekOpeningBidTurn({ startSeed: 1, maxAttempts: 20 });
    expect(await wp.isBidPairActionable(5, 'NT')).toBe(false);
    expect(await wp.isBidPairActionable(6, 'NT')).toBe(false);
    expect(await wp.isBidPairActionable(7, 'NT')).toBe(true);

    // Part B: Contract changeTrump NT floor when currentHighBid is 5 or 6
    let foundLowSuitContract = false;
    for (let seed = 1; seed <= 30; seed++) {
      await wp.startNewGame({ seed, fast: true });
      for (let sub = 0; sub < 4; sub++) {
        const prompt = await wp.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await wp.passOpeningBid();
          continue;
        }
        if (prompt === 'bidding_contract') {
          const trump = await wp.getHudTrump();
          const bids = await wp.getAllSeatBids();
          const nums = bids.filter((b): b is number => b !== null);
          const high = nums.length > 0 ? Math.max(...nums) : 0;
          if (trump && trump !== 'NT' && high <= 6) {
            foundLowSuitContract = true;
          }
        }
        break;
      }
      if (foundLowSuitContract) break;
    }

    expect(foundLowSuitContract, 'Expected to find a contract turn with highBid <= 6').toBe(true);
    await wp.ensureChangeTrumpTab();
    expect(await wp.isBidPairActionable(5, 'NT')).toBe(false);
    expect(await wp.isBidPairActionable(6, 'NT')).toBe(false);
    expect(await wp.isBidPairActionable(7, 'NT')).toBe(true);
  });

  test('T2-05: Frisch card selection boundary (cannot confirm < 3, 4th card capped, deselecting disables confirm)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.seekFrischState({ startSeed: 1, maxAttempts: 40 });

    const hand = await wp.getHandCardIds();
    expect(hand.length).toBe(13);
    const confirmBtn = wp.byTestId('btn-confirm-frisch');

    // Select 2 cards -> confirm still disabled
    await wp.selectFrischCard(hand[0]);
    await wp.selectFrischCard(hand[1]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(false);

    // Select 3rd card -> confirm enabled
    await wp.selectFrischCard(hand[2]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(true);

    // Click a 4th card -> selection must stay capped at 3 (confirm still enabled)
    await wp.selectFrischCard(hand[3]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(true);

    // Deselect 1 of the originally selected cards -> drops to 2 and confirm becomes disabled
    await wp.selectFrischCard(hand[0]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(false);

    // Re-select card 0 -> 3 selected again -> confirm succeeds
    await wp.selectFrischCard(hand[0]);
    expect(await wp.isControlActionable(confirmBtn)).toBe(true);
    await wp.confirmFrischPass();
  });

  test('T2-06: keepTrump with bid > currentHighBid does NOT steal declarer or reset bids (Inv #5)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Seek a 4th-bidder contract turn where all 3 AIs have already bid and highBid <= 11.
    // Because Seat 0 is 4th bidder, keepTrump(higherKeep) MUST immediately enter trick_play
    // with NO AI able to overcall afterwards — eliminating any vacuous fallback branch.
    let currentTrump: string | null = null;
    let currentHighBid = 0;
    let aiBidsBefore: [number, number, number] = [0, 0, 0];

    for (let seed = 1; seed <= 35; seed++) {
      await wp.startNewGame({ seed, fast: true });
      for (let sub = 0; sub < 5; sub++) {
        const prompt = await wp.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await wp.passOpeningBid();
          continue;
        }
        if (prompt === 'frisch_passing') {
          await wp.completeFrischPass();
          continue;
        }
        if (prompt === 'bidding_contract') {
          const trump = await wp.getHudTrump();
          const bids = await wp.getAllSeatBids();
          if (trump && bids[1] !== null && bids[2] !== null && bids[3] !== null) {
            const high = Math.max(bids[1], bids[2], bids[3]);
            if (high >= 5 && high <= 11) {
              currentTrump = trump;
              currentHighBid = high;
              aiBidsBefore = [bids[1], bids[2], bids[3]];
            }
          }
        }
        break;
      }
      if (currentTrump !== null) break;
    }

    expect(
      currentTrump,
      'Expected to find a 4th-bidder contract turn with highBid in 5..11',
    ).not.toBeNull();

    const enabledKeep = await wp.getEnabledKeepBids();
    const higherKeep = enabledKeep.find((n) => n > currentHighBid);
    expect(
      higherKeep,
      `Expected a legal keepTrump bid > ${currentHighBid} in [${enabledKeep.join(', ')}]`,
    ).toBeDefined();

    await wp.keepTrumpBid(higherKeep!);

    // Unconditionally assert transition to trick_play with trump, AI bids, and AI declarer lead preserved
    const nextPrompt = await wp.waitForHumanAction();
    expect(
      nextPrompt,
      '4th-bidder keepTrump > currentHighBid must end bidding immediately without resetting AI bids',
    ).toBe('trick_play');
    expect(await wp.getHudTrump()).toBe(currentTrump);

    const bidsAtTrick1 = await wp.getAllSeatBids();
    expect(bidsAtTrick1[0]).toBe(higherKeep);
    expect(bidsAtTrick1[1]).toBe(aiBidsBefore[0]);
    expect(bidsAtTrick1[2]).toBe(aiBidsBefore[1]);
    expect(bidsAtTrick1[3]).toBe(aiBidsBefore[2]);

    // Because Seat 0 did NOT become declarer, an AI leads Trick 1 (at least 1 opponent card on table)
    const trickCards = await wp.getTrickCards();
    const opponentCardsOnTable = ([1, 2, 3] as const).filter((s) => trickCards[s] !== null).length;
    expect(
      opponentCardsOnTable,
      'AI declarer (not Seat 0) must lead Trick 1 after keepTrump > currentHighBid',
    ).toBeGreaterThan(0);
  });

  test('T2-07: Rule of 13 boundary: exact block for 4th bidder when sum <= 13 and no block when Rule of 13 does not apply (Inv #6)', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Part A: When 4th bidder faces sum(other3) <= 13, strictly 13 - sum is blocked and all other 13 values are enabled
    const state = await wp.seekFourthBidderRuleOf13({
      startSeed: 1,
      maxAttempts: 35,
      requireForbiddenInRange: true,
    });
    expect(state.forbidden).toBeGreaterThanOrEqual(0);
    expect(state.forbidden).toBeLessThanOrEqual(13);
    const enabled = await wp.getEnabledKeepBids();
    expect(enabled).not.toContain(state.forbidden);
    expect(enabled.length).toBe(13);
    expect(await wp.isRuleOf13NoticeVisible()).toBe(true);

    // Part B: Verify Rule of 13 does NOT block any keepTrump bid (all 14 values 0..13 enabled,
    // rule-of-13-notice hidden) when fewer than 3 opponents have bid (or when sum(other3) > 13).
    // Play Round 1 of a 2-round game so dealer rotates clockwise in Round 2, placing Seat 0 as a non-4th bidder.
    await wp.startNewGame({ seed: 207, fast: true, settings: { targetRounds: 2 } });
    let observedNoBlock = false;

    const checkNoBlockIfApplicable = async (p: WhistPage): Promise<boolean> => {
      if (observedNoBlock) return false;
      const bids = await p.getAllSeatBids();
      const nonNullOpponents = [bids[1], bids[2], bids[3]].filter((b): b is number => b !== null);
      const otherSum = nonNullOpponents.reduce((acc, v) => acc + v, 0);
      const ruleDoesNotApply = nonNullOpponents.length < 3 || otherSum > 13;
      if (ruleDoesNotApply) {
        const allEnabled = await p.getEnabledKeepBids();
        expect(allEnabled.length).toBe(14);
        expect(await p.isRuleOf13NoticeVisible()).toBe(false);
        observedNoBlock = true;
      }
      return false;
    };

    const r1 = await wp.playThroughCurrentRound({
      onContractBid: checkNoBlockIfApplicable,
    });
    if (!observedNoBlock && r1.terminal === 'round_summary') {
      await wp.advanceNextRound();
      for (let sub = 0; sub < 6 && !observedNoBlock; sub++) {
        const prompt = await wp.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await wp.passOpeningBid();
          continue;
        }
        if (prompt === 'frisch_passing') {
          await wp.completeFrischPass();
          continue;
        }
        if (prompt === 'bidding_contract') {
          await checkNoBlockIfApplicable(wp);
          if (!observedNoBlock) {
            const opts = await wp.getEnabledKeepBids();
            await wp.keepTrumpBid(opts[0]);
          }
          continue;
        }
        break;
      }
    }

    expect(
      observedNoBlock,
      'Expected to observe and verify non-blocking keepTrump (all 14 values enabled, notice hidden) when Rule of 13 does not apply',
    ).toBe(true);
  });

  test('T2-08: Follow-suit enforcement: off-suit cards blocked when holding leadSuit; void allows any card', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    let verifiedFollowSuitBlock = false;
    let verifiedVoidFreedom = false;

    for (const seed of [11, 22, 33, 44]) {
      await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });

      await wp.playThroughCurrentRound({
        onTrickPlay: async (p) => {
          const hand = await p.getHandCards();
          const trickCards = await p.getTrickCards();
          const leadSuit = deduceLeadSuit(trickCards);
          const { legal, illegal } = computeLegalHandCards(hand, leadSuit);

          if (leadSuit !== null && illegal.length > 0 && !verifiedFollowSuitBlock) {
            // Every illegal card must be disabled/unplayable
            for (const badCard of illegal) {
              const loc = p.page.locator(
                `[data-testid="player-hand"] [data-testid="${badCard.testId}"]`,
              );
              expect(
                await p.isCardPlayable(loc),
                `Off-suit card ${badCard.id} must NOT be playable when holding leadSuit=${leadSuit}`,
              ).toBe(false);
            }
            // Every legal card must be playable
            for (const goodCard of legal) {
              const loc = p.page.locator(
                `[data-testid="player-hand"] [data-testid="${goodCard.testId}"]`,
              );
              expect(
                await p.isCardPlayable(loc),
                `Matching-suit card ${goodCard.id} MUST be playable for leadSuit=${leadSuit}`,
              ).toBe(true);
            }
            verifiedFollowSuitBlock = true;
          }

          if (leadSuit !== null && illegal.length === 0 && hand.length > 1 && !verifiedVoidFreedom) {
            const hasLeadSuit = hand.some((c) => c.suit === leadSuit);
            if (!hasLeadSuit) {
              // Void in leadSuit -> every card in hand must be playable
              const playable = await p.getPlayableCards();
              expect(playable.length).toBe(hand.length);
              verifiedVoidFreedom = true;
            }
          }

          return false;
        },
      });

      if (verifiedFollowSuitBlock && verifiedVoidFreedom) break;
    }

    expect(
      verifiedFollowSuitBlock,
      'Expected to observe and verify follow-suit blocking during trick play',
    ).toBe(true);
    expect(
      verifiedVoidFreedom,
      'Expected to observe and verify void-suit freedom during trick play',
    ).toBe(true);
  });

  test('T2-09: 0-bid scoring boundary: 0-bid success (+50 Down / +25 Up) and 0-bid failure (-50 + 10*(k-1))', async ({
    page,
  }) => {
    const wp = new WhistPage(page);

    // Round A: Seat 0 bids 0 and plays lowest legal cards to observe 0-bid success (+50 Down / +25 Up)
    let observedZeroSuccess = false;
    let observedHumanZeroBidA = false;
    for (const seed of [209, 215, 216, 217, 218, 219, 222, 223]) {
      await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });
      const roundA = await wp.playThroughCurrentRound({
        bidPolicy: 'zero_if_legal',
        cardPolicy: 'lowest',
      });
      expect(roundA.gameMode).not.toBeNull();
      for (const seat of ALL_SEATS) {
        expect(roundA.deltas[seat]).toBe(
          expectedPlayerScore(roundA.bids[seat], roundA.tricksWon[seat], roundA.gameMode!),
        );
      }
      if (roundA.bids[0] === 0) {
        observedHumanZeroBidA = true;
      }
      for (const seat of ALL_SEATS) {
        if (roundA.bids[seat] === 0 && roundA.tricksWon[seat] === 0) {
          expect(roundA.deltas[seat]).toBe(roundA.gameMode === 'down' ? 50 : 25);
          observedZeroSuccess = true;
        }
      }
      if (observedZeroSuccess && observedHumanZeroBidA) break;
    }
    expect(observedHumanZeroBidA, 'Expected Seat 0 to place an explicit 0-bid in Round A').toBe(true);
    expect(
      observedZeroSuccess,
      'Expected to observe at least one successful 0-bid (+50 Down / +25 Up) in Round A',
    ).toBe(true);

    // Round B: Seat 0 bids 0 and plays highest legal cards to force a 0-bid bust (k >= 1)
    let observedZeroBust = false;
    for (const seed of [210, 211, 212, 213, 214, 224, 225]) {
      await wp.startNewGame({ seed, fast: true, settings: { targetRounds: 1 } });
      const roundB = await wp.playThroughCurrentRound({
        bidPolicy: 'zero_if_legal',
        cardPolicy: 'highest',
      });
      expect(roundB.gameMode).not.toBeNull();
      for (const seat of ALL_SEATS) {
        expect(roundB.deltas[seat]).toBe(
          expectedPlayerScore(roundB.bids[seat], roundB.tricksWon[seat], roundB.gameMode!),
        );
      }
      if (roundB.bids[0] === 0 && roundB.tricksWon[0] >= 1) {
        expect(roundB.bids[0]).toBe(0);
        expect(roundB.deltas[0]).toBe(-50 + 10 * (roundB.tricksWon[0] - 1));
        observedZeroBust = true;
        break;
      }
    }

    expect(
      observedZeroBust,
      'Expected Seat 0 bidding 0 and playing highest cards to trigger a 0-bid bust (-50 + 10*(k-1))',
    ).toBe(true);
  });

  test('T2-10: Mobile viewport (390x844) responsive layout & zero horizontal overflow / zero overlap', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const wp = new WhistPage(page);

    // Start screen on mobile
    await wp.goto({ seed: 220, fast: true });
    await assertNoHorizontalOverflow(page, 390);
    await assertVisibleWithinViewport(wp.byTestId('start-game-btn'), 390, 'start-game-btn');

    await wp.configureSettings({ targetRounds: 1 });
    await wp.startGame();

    // Bidding / active table on mobile
    await wp.waitForHumanAction();
    await assertNoHorizontalOverflow(page, 390);
    await assertNoBoundingBoxOverlap(
      wp.byTestId('top-hud'),
      wp.byTestId('player-hand'),
      'top-hud',
      'player-hand',
    );
    await assertNoBoundingBoxOverlap(
      wp.byTestId('top-hud'),
      wp.byTestId('trick-area'),
      'top-hud',
      'trick-area',
    );

    // Complete 1 round and check terminal modal on mobile
    const res = await wp.playThroughCurrentRound();
    await assertNoHorizontalOverflow(page, 390);
    const modalId = res.terminal === 'game_over' ? 'game-over-modal' : 'round-summary-modal';
    await assertVisibleWithinViewport(wp.byTestId(modalId), 390, modalId);
  });

  test('T2-11: Tablet viewport (768x1024) responsive layout & zero overlap', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const wp = new WhistPage(page);

    await wp.goto({ seed: 221, fast: true });
    await assertNoHorizontalOverflow(page, 768);
    await wp.configureSettings({ targetRounds: 1 });
    await wp.startGame();

    await wp.waitForHumanAction();
    await assertNoHorizontalOverflow(page, 768);

    await assertNoBoundingBoxOverlap(
      wp.byTestId('top-hud'),
      wp.byTestId('trick-area'),
      'top-hud',
      'trick-area',
    );
    await assertNoBoundingBoxOverlap(
      wp.byTestId('top-hud'),
      wp.byTestId('player-hand'),
      'top-hud',
      'player-hand',
    );
    for (const seat of ALL_SEATS) {
      await assertNoBoundingBoxOverlap(
        wp.byTestId('top-hud'),
        wp.byTestId(`player-seat-${seat}`),
        'top-hud',
        `player-seat-${seat}`,
      );
    }

    const res = await wp.playThroughCurrentRound();
    await assertNoHorizontalOverflow(page, 768);
    const modalId = res.terminal === 'game_over' ? 'game-over-modal' : 'round-summary-modal';
    await assertVisibleWithinViewport(wp.byTestId(modalId), 768, modalId);
  });
});
