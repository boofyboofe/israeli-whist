import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  runHeadToHead,
  runSelfPlayBenchmark,
  type HeadToHeadMetrics,
  type SelfPlayMetrics,
} from './ai-arena';
import { getAiModel } from '../src/ai/registry';

const BASELINE_ID = 'v20-v23-combo';
const V25_IDS = [
  'v25-det-sampling-12w',
  'v25-det-sampling-24w',
  'v25-det-sampling-32w',
] as const;
const V26_IDS = [
  'v26-gibbs-mcmc-12w',
  'v26-gibbs-mcmc-24w',
  'v26-gibbs-mcmc-32w',
] as const;
const ALL_MODEL_IDS = [BASELINE_ID, ...V25_IDS, ...V26_IDS] as const;
const NEW_MODEL_IDS = [...V25_IDS, ...V26_IDS] as const;

const SELF_PLAY_ROUNDS = 100;
const SELF_PLAY_SEED = 30_000;
const STAGE2_GAMES = 60;
const STAGE2_ROUNDS_PER_GAME = 5;
const STAGE2_SEED = 400_000;
const STAGE3_GAMES = 100;
const STAGE3_ROUNDS_PER_GAME = 5;
const STAGE3_SEED = 450_000;
const MAX_CONCURRENCY = 4;

interface MatchupSpec {
  readonly challengerId: string;
  readonly defenderId: string;
  readonly games: number;
  readonly roundsPerGame: number;
  readonly baseSeed: number;
}

interface ComparisonReport {
  readonly generatedAt: string;
  readonly abortedOnLatencyBudget: boolean;
  readonly settings: {
    readonly selfPlayRounds: number;
    readonly selfPlaySeed: number;
    readonly stage2Games: number;
    readonly stage2RoundsPerGame: number;
    readonly stage2Seed: number;
    readonly stage3Games: number;
    readonly stage3RoundsPerGame: number;
    readonly stage3Seed: number;
  };
  readonly selfPlay: readonly SelfPlayMetrics[];
  readonly stage2VsBaseline: readonly HeadToHeadMetrics[];
  readonly bestV25Id: string | null;
  readonly bestV26Id: string | null;
  readonly stage3Direct: readonly HeadToHeadMetrics[];
  readonly stage3ShootoutVsBaseline: readonly HeadToHeadMetrics[];
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function signed(v: number, digits = 2): string {
  const s = v.toFixed(digits);
  return v >= 0 ? `+${s}` : s;
}

function runWorkerH2h(spec: MatchupSpec): Promise<HeadToHeadMetrics> {
  return new Promise((resolvePromise, rejectPromise) => {
    const scriptPath = resolve(process.cwd(), 'scripts', 'benchmark-world-samplers.ts');
    const args = [
      ...process.execArgv,
      scriptPath,
      '--worker-h2h',
      spec.challengerId,
      spec.defenderId,
      String(spec.games),
      String(spec.roundsPerGame),
      String(spec.baseSeed),
    ];

    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code !== 0) {
        rejectPromise(
          new Error(
            `Worker failed (${spec.challengerId} vs ${spec.defenderId}, code=${code}): ${stderr || stdout}`,
          ),
        );
        return;
      }
      const line = stdout
        .split('\n')
        .find((l) => l.startsWith('H2H_RESULT:'));
      if (!line) {
        rejectPromise(
          new Error(
            `Worker missing H2H_RESULT line (${spec.challengerId} vs ${spec.defenderId}): ${stdout}`,
          ),
        );
        return;
      }
      try {
        const parsed = JSON.parse(line.slice('H2H_RESULT:'.length)) as HeadToHeadMetrics;
        resolvePromise(parsed);
      } catch (err) {
        rejectPromise(err);
      }
    });
  });
}

async function runParallelH2h(
  specs: readonly MatchupSpec[],
  maxConcurrency: number,
  label: string,
): Promise<HeadToHeadMetrics[]> {
  const results: HeadToHeadMetrics[] = new Array(specs.length);
  let nextIdx = 0;

  const workers = Array.from(
    { length: Math.min(maxConcurrency, specs.length) },
    async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= specs.length) break;
        const spec = specs[idx];
        const t0 = Date.now();
        console.log(
          `[${label}] START ${spec.challengerId} vs ${spec.defenderId} (${spec.games}g, seed=${spec.baseSeed})`,
        );
        const res = await runWorkerH2h(spec);
        results[idx] = res;
        const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `[${label}] DONE  ${res.challengerId} vs ${res.defenderId}: winRate=${pct(res.challengerWinRate)} (${res.challengerWins}/${res.defenderWins}/${res.ties}) Δ=${signed(res.scoreDeltaPerRound)}/rd make=${pct(res.challengerMakeRate)} vs ${pct(res.defenderMakeRate)} zeroBust=${pct(res.challengerZeroBustRate)} (${elapsedSec}s)`,
        );
      }
    },
  );

  await Promise.all(workers);
  return results;
}

function rankTopModel(
  ids: readonly string[],
  metrics: readonly HeadToHeadMetrics[],
): string {
  const byId = new Map<string, HeadToHeadMetrics>();
  for (const m of metrics) byId.set(m.challengerId, m);
  return [...ids].sort((a, b) => {
    const ma = byId.get(a);
    const mb = byId.get(b);
    if (!ma || !mb) return 0;
    if (Math.abs(mb.scoreDeltaPerRound - ma.scoreDeltaPerRound) > 1e-9) {
      return mb.scoreDeltaPerRound - ma.scoreDeltaPerRound;
    }
    return mb.challengerWinRate - ma.challengerWinRate;
  })[0];
}

function saveReport(report: ComparisonReport): string {
  const outDir = resolve(process.cwd(), 'benchmarks');
  mkdirSync(outDir, { recursive: true });
  const outPath = resolve(outDir, 'world-samplers-comparison.json');
  writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
  return outPath;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] === '--worker-selfplay') {
    const [, modelId, roundsStr, seedStr] = argv;
    const model = getAiModel(modelId);
    const metrics = runSelfPlayBenchmark(
      model,
      Number(roundsStr),
      Number(seedStr),
    );
    console.log(`SP_RESULT:${JSON.stringify(metrics)}`);
    return;
  }
  if (argv[0] === '--worker-h2h') {
    const [, challengerId, defenderId, gamesStr, roundsStr, seedStr] = argv;
    const challenger = getAiModel(challengerId);
    const defender = getAiModel(defenderId);
    const metrics = runHeadToHead(
      challenger,
      defender,
      Number(gamesStr),
      Number(roundsStr),
      Number(seedStr),
    );
    console.log(`H2H_RESULT:${JSON.stringify(metrics)}`);
    return;
  }

  console.log('=== Stage 1: Sequential Self-Play (100 rounds, seed=30000) ===');
  const selfPlay: SelfPlayMetrics[] = [];
  let latencyViolation: SelfPlayMetrics | null = null;

  for (const id of ALL_MODEL_IDS) {
    const model = getAiModel(id);
    const t0 = Date.now();
    console.log(`[Stage 1] Running Self-Play: ${id}...`);
    const sp = runSelfPlayBenchmark(model, SELF_PLAY_ROUNDS, SELF_PLAY_SEED);
    selfPlay.push(sp);
    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(
      `  -> ${id}: make=${pct(sp.makeRate)} (${sp.contractsMade}/${sp.totalContracts}) zero=${pct(sp.zeroMakeRate)} (${sp.zeroContractsMade}/${sp.zeroContracts}) avgScore=${sp.avgScorePerRound.toFixed(2)} err=${sp.avgAbsError.toFixed(3)} p50=${sp.p50Ms.toFixed(2)}ms p95=${sp.p95Ms.toFixed(2)}ms max=${sp.maxMs.toFixed(2)}ms (${elapsedSec}s)`,
    );
    if (
      id !== BASELINE_ID &&
      (sp.p95Ms > 150 || sp.maxMs > 1000) &&
      latencyViolation === null
    ) {
      latencyViolation = sp;
    }
  }

  if (latencyViolation !== null) {
    const partial: ComparisonReport = {
      generatedAt: new Date().toISOString(),
      abortedOnLatencyBudget: true,
      settings: {
        selfPlayRounds: SELF_PLAY_ROUNDS,
        selfPlaySeed: SELF_PLAY_SEED,
        stage2Games: STAGE2_GAMES,
        stage2RoundsPerGame: STAGE2_ROUNDS_PER_GAME,
        stage2Seed: STAGE2_SEED,
        stage3Games: STAGE3_GAMES,
        stage3RoundsPerGame: STAGE3_ROUNDS_PER_GAME,
        stage3Seed: STAGE3_SEED,
      },
      selfPlay,
      stage2VsBaseline: [],
      bestV25Id: null,
      bestV26Id: null,
      stage3Direct: [],
      stage3ShootoutVsBaseline: [],
    };
    const outPath = saveReport(partial);
    console.error(
      `[Stage 1] LATENCY BUDGET VIOLATED by ${latencyViolation.modelId}: p95=${latencyViolation.p95Ms.toFixed(2)}ms max=${latencyViolation.maxMs.toFixed(2)}ms. Saved partial report to ${outPath}`,
    );
    process.exitCode = 2;
    return;
  }

  console.log('\n=== Stage 2: Parallel H2H vs v20-v23-combo (60g, seed=400000) ===');
  const stage2Specs: MatchupSpec[] = NEW_MODEL_IDS.map((id) => ({
    challengerId: id,
    defenderId: BASELINE_ID,
    games: STAGE2_GAMES,
    roundsPerGame: STAGE2_ROUNDS_PER_GAME,
    baseSeed: STAGE2_SEED,
  }));
  const stage2VsBaseline = await runParallelH2h(
    stage2Specs,
    MAX_CONCURRENCY,
    'Stage 2',
  );

  const bestV25Id = rankTopModel(V25_IDS, stage2VsBaseline);
  const bestV26Id = rankTopModel(V26_IDS, stage2VsBaseline);
  console.log(`\n[Stage 2 Summary] bestV25=${bestV25Id}, bestV26=${bestV26Id}`);

  console.log('\n=== Stage 3: Unseen 100g Shootout & Direct Comparison (seed=450000) ===');
  const directSpecs: MatchupSpec[] = [
    {
      challengerId: bestV26Id,
      defenderId: bestV25Id,
      games: STAGE3_GAMES,
      roundsPerGame: STAGE3_ROUNDS_PER_GAME,
      baseSeed: STAGE3_SEED,
    },
  ];
  if (bestV26Id !== 'v26-gibbs-mcmc-24w' || bestV25Id !== 'v25-det-sampling-24w') {
    directSpecs.push({
      challengerId: 'v26-gibbs-mcmc-24w',
      defenderId: 'v25-det-sampling-24w',
      games: STAGE3_GAMES,
      roundsPerGame: STAGE3_ROUNDS_PER_GAME,
      baseSeed: STAGE3_SEED,
    });
  }

  const shootoutSpecs: MatchupSpec[] = [
    {
      challengerId: bestV25Id,
      defenderId: BASELINE_ID,
      games: STAGE3_GAMES,
      roundsPerGame: STAGE3_ROUNDS_PER_GAME,
      baseSeed: STAGE3_SEED,
    },
    {
      challengerId: bestV26Id,
      defenderId: BASELINE_ID,
      games: STAGE3_GAMES,
      roundsPerGame: STAGE3_ROUNDS_PER_GAME,
      baseSeed: STAGE3_SEED,
    },
  ];

  const allStage3 = await runParallelH2h(
    [...directSpecs, ...shootoutSpecs],
    MAX_CONCURRENCY,
    'Stage 3',
  );
  const stage3Direct = allStage3.slice(0, directSpecs.length);
  const stage3ShootoutVsBaseline = allStage3.slice(directSpecs.length);

  const report: ComparisonReport = {
    generatedAt: new Date().toISOString(),
    abortedOnLatencyBudget: false,
    settings: {
      selfPlayRounds: SELF_PLAY_ROUNDS,
      selfPlaySeed: SELF_PLAY_SEED,
      stage2Games: STAGE2_GAMES,
      stage2RoundsPerGame: STAGE2_ROUNDS_PER_GAME,
      stage2Seed: STAGE2_SEED,
      stage3Games: STAGE3_GAMES,
      stage3RoundsPerGame: STAGE3_ROUNDS_PER_GAME,
      stage3Seed: STAGE3_SEED,
    },
    selfPlay,
    stage2VsBaseline,
    bestV25Id,
    bestV26Id,
    stage3Direct,
    stage3ShootoutVsBaseline,
  };

  const outPath = saveReport(report);
  console.log(`\n[DONE] Saved comparison report to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
