import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  getPlayerView,
  type GameState,
  type Seat,
} from '../../src/engine';
import { computeAiAction } from '../../src/ai';

describe('AI Performance & Self-Play Calibration Benchmark', () => {
  it('meets latency budget (p95 < 400ms, max < 1500ms per decision) and rational contract-make rate across 20 full 4-AI rounds', () => {
    const latenciesMs: number[] = [];
    let totalContracts = 0;
    let contractsMade = 0;
    let zeroContracts = 0;
    let zeroContractsMade = 0;

    for (let r = 0; r < 20; r++) {
      let state: GameState = createGame(
        {
          suitHierarchyEnabled: r % 2 === 1,
          frischEscalatingMin: r % 4 < 2,
          gameEndMode: 'rounds',
          targetRounds: 1,
        },
        20000 + r * 97,
      );

      while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
        if (state.phase === 'frisch_passing') {
          for (let s = 0; s < 4; s++) {
            const seat = s as Seat;
            const view = getPlayerView(state, seat);
            if (!view.hasCommittedFrisch[seat]) {
              const t0 = performance.now();
              const action = computeAiAction(view);
              latenciesMs.push(performance.now() - t0);
              state = applyAction(state, action);
            }
          }
        } else {
          const view = getPlayerView(state, state.currentTurn);
          const t0 = performance.now();
          const action = computeAiAction(view);
          latenciesMs.push(performance.now() - t0);
          state = applyAction(state, action);
        }
      }

      const breakdown = state.lastRoundBreakdown;
      if (breakdown !== null) {
        for (let s = 0; s < 4; s++) {
          totalContracts++;
          const made = breakdown.bids[s] === breakdown.tricksWon[s];
          if (made) contractsMade++;
          if (breakdown.bids[s] === 0) {
            zeroContracts++;
            if (made) zeroContractsMade++;
          }
        }
      }
    }

    latenciesMs.sort((a, b) => a - b);
    const count = latenciesMs.length;
    const p50 = latenciesMs[Math.floor(count * 0.5)];
    const p95 = latenciesMs[Math.floor(count * 0.95)];
    const max = latenciesMs[count - 1];
    const makeRate = totalContracts > 0 ? contractsMade / totalContracts : 0;
    const zeroMakeRate =
      zeroContracts > 0 ? zeroContractsMade / zeroContracts : 1;

    // Report metrics to stdout for benchmark visibility
    console.log(
      `[AI Benchmark] decisions=${count} p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms | makeRate=${(makeRate * 100).toFixed(1)}% (${contractsMade}/${totalContracts}) | zeroMakeRate=${(zeroMakeRate * 100).toFixed(1)}% (${zeroContractsMade}/${zeroContracts})`,
    );

    expect(count).toBeGreaterThan(800);
    expect(p95).toBeLessThan(400);
    expect(max).toBeLessThan(1500);
    // Rational calibration sanity check: AI should consistently make a healthy share of contracts
    expect(makeRate).toBeGreaterThanOrEqual(0.35);
  }, 90_000);
});
