import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import {
  applyAction,
  createGame,
  getPlayerView,
  type GameState,
  type Seat,
} from '../src/engine';
import type { AiModel } from '../src/ai/config';
import { getAiModel } from '../src/ai/registry';

interface FrischPairResult {
  readonly pairIdx: number;
  readonly seed: number;
  readonly cScore: number;
  readonly dScore: number;
  readonly cWins: number;
  readonly dWins: number;
  readonly ties: number;
  readonly cMade: number;
  readonly dMade: number;
  readonly cZeroBids: number;
  readonly cZeroBusted: number;
  readonly dZeroBids: number;
  readonly dZeroBusted: number;
  readonly contractsEach: number;
}

function playSingleFrischRound(
  seatModels: readonly [AiModel, AiModel, AiModel, AiModel],
  seed: number,
  suitHierarchyEnabled: boolean,
  frischEscalatingMin: boolean,
): {
  scores: readonly [number, number, number, number];
  made: [number, number, number, number];
  zeroBids: [number, number, number, number];
  zeroBusted: [number, number, number, number];
  sawFrisch: boolean;
} {
  let state: GameState = createGame(
    {
      suitHierarchyEnabled,
      frischEscalatingMin,
      gameEndMode: 'rounds',
      targetRounds: 1,
    },
    seed,
  );
  let sawFrisch = false;
  let guard = 0;

  // Force 4 initial opening passes so every round tests Frisch passing directly
  for (let p = 0; p < 4 && state.phase === 'bidding_opening'; p++) {
    state = applyAction(state, { type: 'pass', seat: state.currentTurn });
  }

  while (state.phase !== 'game_over' && state.phase !== 'round_scoring') {
    if (++guard > 2000) throw new Error(`Guard exceeded for seed=${seed}`);
    if (state.phase === 'frisch_passing') {
      sawFrisch = true;
      for (let s = 0; s < 4; s++) {
        const seat = s as Seat;
        const view = getPlayerView(state, seat);
        if (!view.hasCommittedFrisch[seat]) {
          state = applyAction(state, seatModels[seat].computeAction(view));
        }
      }
    } else {
      const seat = state.currentTurn;
      state = applyAction(
        state,
        seatModels[seat].computeAction(getPlayerView(state, seat)),
      );
    }
  }

  const made: [number, number, number, number] = [0, 0, 0, 0];
  const zeroBids: [number, number, number, number] = [0, 0, 0, 0];
  const zeroBusted: [number, number, number, number] = [0, 0, 0, 0];
  const bd = state.lastRoundBreakdown;
  if (bd !== null) {
    for (let s = 0; s < 4; s++) {
      const diff = Math.abs(bd.bids[s] - bd.tricksWon[s]);
      if (diff === 0) made[s] = 1;
      if (bd.bids[s] === 0) {
        zeroBids[s] = 1;
        if (diff > 0) zeroBusted[s] = 1;
      }
    }
  }
  return { scores: state.scores, made, zeroBids, zeroBusted, sawFrisch };
}

function runWorker(
  challengerId: string,
  defenderId: string,
  seeds: readonly number[],
  startIdx: number,
): Promise<FrischPairResult[]> {
  return new Promise((resolvePromise, rejectPromise) => {
    const scriptPath = resolve(process.cwd(), 'scripts', 'benchmark-frisch-only.ts');
    const args = [
      ...process.execArgv,
      scriptPath,
      '--worker',
      challengerId,
      defenderId,
      String(startIdx),
      seeds.join(','),
    ];
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += String(c)));
    child.stderr.on('data', (c) => (stderr += String(c)));
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`Frisch worker failed (${code}): ${stderr || stdout}`));
        return;
      }
      const line = stdout.split('\n').find((l) => l.startsWith('FRISCH_PART:'));
      if (!line) {
        rejectPromise(new Error(`Missing FRISCH_PART: ${stdout}`));
        return;
      }
      resolvePromise(JSON.parse(line.slice('FRISCH_PART:'.length)) as FrischPairResult[]);
    });
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === '--worker') {
    const [, cId, dId, startIdxStr, seedList] = argv;
    const cModel = getAiModel(cId);
    const dModel = getAiModel(dId);
    const startIdx = Number(startIdxStr);
    const seeds = seedList.split(',').map(Number);
    const out: FrischPairResult[] = [];

    for (let i = 0; i < seeds.length; i++) {
      const pairIdx = startIdx + i;
      const seed = seeds[i];
      const suitHier = pairIdx % 2 === 1;
      const escMin = pairIdx % 4 < 2;
      const seatConfigs: [readonly [AiModel, AiModel, AiModel, AiModel], number[], number[]][] = [
        [[cModel, dModel, cModel, dModel], [0, 2], [1, 3]],
        [[dModel, cModel, dModel, cModel], [1, 3], [0, 2]],
      ];

      let cScore = 0;
      let dScore = 0;
      let cWins = 0;
      let dWins = 0;
      let ties = 0;
      let cMade = 0;
      let dMade = 0;
      let cZeroBids = 0;
      let cZeroBusted = 0;
      let dZeroBids = 0;
      let dZeroBusted = 0;

      for (const [seats, cSeats, dSeats] of seatConfigs) {
        const res = playSingleFrischRound(seats, seed, suitHier, escMin);
        let gsC = 0;
        let gsD = 0;
        for (const s of cSeats) {
          gsC += res.scores[s];
          cMade += res.made[s];
          cZeroBids += res.zeroBids[s];
          cZeroBusted += res.zeroBusted[s];
        }
        for (const s of dSeats) {
          gsD += res.scores[s];
          dMade += res.made[s];
          dZeroBids += res.zeroBids[s];
          dZeroBusted += res.zeroBusted[s];
        }
        cScore += gsC;
        dScore += gsD;
        if (gsC > gsD) cWins++;
        else if (gsD > gsC) dWins++;
        else ties++;
      }

      out.push({
        pairIdx,
        seed,
        cScore,
        dScore,
        cWins,
        dWins,
        ties,
        cMade,
        dMade,
        cZeroBids,
        cZeroBusted,
        dZeroBids,
        dZeroBusted,
        contractsEach: 4,
      });
    }
    console.log(`FRISCH_PART:${JSON.stringify(out)}`);
    return;
  }

  const [challengerId, defenderId, pairsStr, baseSeedStr] = argv;
  const targetPairs = Number(pairsStr ?? '80');
  const baseSeed = Number(baseSeedStr ?? '800000');
  const seeds = Array.from({ length: targetPairs }, (_, i) => baseSeed + i * 73);
  console.log(`Prepared ${seeds.length} forced-Frisch duplicate pairs (baseSeed=${baseSeed})`);

  const numShards = 4;
  const chunkSize = Math.ceil(seeds.length / numShards);
  const chunks: { startIdx: number; seeds: number[] }[] = [];
  for (let i = 0; i < numShards; i++) {
    const startIdx = i * chunkSize;
    const slice = seeds.slice(startIdx, startIdx + chunkSize);
    if (slice.length > 0) chunks.push({ startIdx, seeds: slice });
  }

  const t1 = Date.now();
  const parts = await Promise.all(
    chunks.map((ch) => runWorker(challengerId, defenderId, ch.seeds, ch.startIdx)),
  );
  const all = parts.flat();
  const elapsed = ((Date.now() - t1) / 1000).toFixed(1);

  let cScore = 0;
  let dScore = 0;
  let cWins = 0;
  let dWins = 0;
  let ties = 0;
  let cMade = 0;
  let dMade = 0;
  let cZeroBids = 0;
  let cZeroBusted = 0;
  let dZeroBids = 0;
  let dZeroBusted = 0;
  let contractsEach = 0;

  for (const p of all) {
    cScore += p.cScore;
    dScore += p.dScore;
    cWins += p.cWins;
    dWins += p.dWins;
    ties += p.ties;
    cMade += p.cMade;
    dMade += p.dMade;
    cZeroBids += p.cZeroBids;
    cZeroBusted += p.cZeroBusted;
    dZeroBids += p.dZeroBids;
    dZeroBusted += p.dZeroBusted;
    contractsEach += p.contractsEach;
  }

  const totalRounds = all.length * 2;
  const cAvg = cScore / contractsEach;
  const dAvg = dScore / contractsEach;
  const result = {
    challengerId,
    defenderId,
    duplicatePairs: all.length,
    totalFrischRounds: totalRounds,
    baseSeed,
    elapsedSec: Number(elapsed),
    challengerWins: cWins,
    defenderWins: dWins,
    ties,
    challengerWinRate: cWins / totalRounds,
    challengerAvgScore: cAvg,
    defenderAvgScore: dAvg,
    scoreDeltaPerRound: cAvg - dAvg,
    challengerMakeRate: cMade / contractsEach,
    defenderMakeRate: dMade / contractsEach,
    challengerZeroBids: cZeroBids,
    challengerZeroBusted: cZeroBusted,
    defenderZeroBids: dZeroBids,
    defenderZeroBusted: dZeroBusted,
  };
  console.log(`FRISCH_RESULT:${JSON.stringify(result)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
