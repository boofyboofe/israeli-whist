import { expect, test } from '@playwright/test';
import {
  ALL_SEATS,
  WhistPage,
  attachErrorCollectors,
  expectedPlayerScore,
} from './helpers/whistPage';

test.describe('Tier 4 — Complete End-to-End Playable Scenarios', () => {
  test('T4-01: Full 1-round game (targetRounds = 1) from Start -> Bidding -> 13 Tricks -> Scoring -> Game Over -> Play Again', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({
      seed: 42,
      fast: true,
      settings: { gameEndMode: 'rounds', targetRounds: 1 },
    });

    const rounds = await wp.playFullGame({ maxRounds: 3 });
    expect(rounds.length).toBeGreaterThanOrEqual(1);

    for (const r of rounds) {
      expect(r.gameMode).not.toBeNull();
      const totalTricks = r.tricksWon[0] + r.tricksWon[1] + r.tricksWon[2] + r.tricksWon[3];
      expect(totalTricks).toBe(13);
      for (const seat of ALL_SEATS) {
        expect(r.deltas[seat]).toBe(
          expectedPlayerScore(r.bids[seat], r.tricksWon[seat], r.gameMode!),
        );
      }
    }

    // Final game-over state must have a unique strictly highest leader (RULES.md §1 tiebreaker invariant)
    const finalScores = rounds[rounds.length - 1].scoresAfter;
    const maxScore = Math.max(...finalScores);
    const topLeaders = finalScores.filter((s) => s === maxScore);
    expect(topLeaders.length, 'Game over must have a single unique winner').toBe(1);

    await expect(wp.byTestId('game-over-modal')).toBeVisible();
    await wp.clickPlayAgain();

    const afterReset = await wp.waitForHumanAction();
    if (afterReset === 'start_screen') {
      await expect(wp.byTestId('start-screen')).toBeVisible();
    } else {
      expect(await wp.getAllSeatScores()).toEqual([0, 0, 0, 0]);
      expect(await wp.getHudRoundNumber()).toBe(1);
    }
  });

  test('T4-02: Full 2-round game (targetRounds = 2) verifying cumulative scores and scoreboard history', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    await wp.startNewGame({
      seed: 202,
      fast: true,
      settings: { gameEndMode: 'rounds', targetRounds: 2 },
    });

    // Round 1
    const r1 = await wp.playThroughCurrentRound();
    expect(r1.terminal).toBe('round_summary');
    expect(r1.gameMode).not.toBeNull();
    for (const seat of ALL_SEATS) {
      expect(r1.deltas[seat]).toBe(
        expectedPlayerScore(r1.bids[seat], r1.tricksWon[seat], r1.gameMode!),
      );
    }

    await wp.advanceNextRound();
    await expect
      .poll(() => wp.getHudRoundNumber())
      .toBe(2);

    // Open scoreboard at start of Round 2 and verify it renders cleanly
    await wp.openScoreboard();
    await expect(wp.byTestId('scoreboard-modal')).toBeVisible();
    await wp.closeScoreboard();

    // Round 2 (plus any tiebreaker if tied after Round 2)
    const remainingRounds = await wp.playFullGame({ maxRounds: 4 });
    expect(remainingRounds.length).toBeGreaterThanOrEqual(1);

    const r2 = remainingRounds[0];
    expect(r2.gameMode).not.toBeNull();
    for (const seat of ALL_SEATS) {
      const expectedR2Delta = expectedPlayerScore(r2.bids[seat], r2.tricksWon[seat], r2.gameMode!);
      expect(r2.deltas[seat]).toBe(expectedR2Delta);
      expect(r2.scoresAfter[seat]).toBe(r1.deltas[seat] + expectedR2Delta);
    }

    await expect(wp.byTestId('game-over-modal')).toBeVisible();
  });

  test('T4-03: Full Score-Mode game (gameEndMode = "score", targetScore = 25) to completion', async ({
    page,
  }) => {
    const wp = new WhistPage(page);
    const targetScore = 25;
    await wp.startNewGame({
      seed: 303,
      fast: true,
      settings: { gameEndMode: 'score', targetScore },
    });

    const rounds = await wp.playFullGame({ maxRounds: 12 });
    expect(rounds.length).toBeGreaterThanOrEqual(1);

    for (const r of rounds) {
      expect(r.gameMode).not.toBeNull();
      for (const seat of ALL_SEATS) {
        expect(r.deltas[seat]).toBe(
          expectedPlayerScore(r.bids[seat], r.tricksWon[seat], r.gameMode!),
        );
      }
    }

    const finalScores = rounds[rounds.length - 1].scoresAfter;
    const maxScore = Math.max(...finalScores);
    expect(maxScore).toBeGreaterThanOrEqual(targetScore);
    expect(finalScores.filter((s) => s === maxScore).length).toBe(1);
    await expect(wp.byTestId('game-over-modal')).toBeVisible();
  });

  test('T4-04: Deterministic replay verification (Zero-Randomness AI & Seeded PRNG)', async ({
    browser,
    baseURL,
  }) => {
    const runDeterministicSession = async () => {
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      const wp = new WhistPage(page);

      try {
        await wp.startNewGame({
          seed: 777,
          fast: true,
          settings: { gameEndMode: 'rounds', targetRounds: 1 },
        });
        await expect
          .poll(async () => (await wp.getHandCardIds()).length, {
            message: 'Expected 13 cards to be dealt before snapshotting initial hand',
          })
          .toBe(13);
        const initialHand = await wp.getHandCardIds();
        const result = await wp.playThroughCurrentRound({
          bidPolicy: 'pass_then_lowest',
          cardPolicy: 'lowest',
        });

        return {
          initialHand,
          trump: result.trump,
          bids: [...result.bids],
          gameMode: result.gameMode,
          tricksWon: [...result.tricksWon],
          deltas: [...result.deltas],
          scoresAfter: [...result.scoresAfter],
        };
      } finally {
        await context.close();
      }
    };

    const run1 = await runDeterministicSession();
    const run2 = await runDeterministicSession();

    expect(run2, 'Identical seed + identical human policy must yield bit-for-bit identical AI decisions and outcome').toEqual(
      run1,
    );
  });

  test('T4-05: Zero console errors, zero uncaught page errors, and zero failed network requests across full session', async ({
    page,
  }) => {
    const errors = attachErrorCollectors(page);
    const wp = new WhistPage(page);

    await wp.startNewGame({
      seed: 405,
      fast: true,
      settings: { gameEndMode: 'rounds', targetRounds: 1 },
    });

    // Exercise HUD toggles & modals during active play
    await wp.waitForHumanAction();
    await wp.toggleHudButton('btn-toggle-4color');
    await wp.toggleHudButton('btn-toggle-crt');
    await wp.toggleHudButton('btn-toggle-sound');
    await wp.toggleHudButton('btn-speed-toggle');
    await wp.toggleHudButton('btn-speed-toggle');
    await wp.openScoreboard();
    await wp.closeScoreboard();
    await wp.openRules();
    await wp.closeRules();

    // Play full game to completion
    await wp.playFullGame({ maxRounds: 3 });
    await expect(wp.byTestId('game-over-modal')).toBeVisible();

    errors.assertZeroErrors();
  });
});
