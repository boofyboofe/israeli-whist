import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyAction,
  createGame,
  getPlayerView,
  type GameState,
  type Seat,
} from '../src/engine';
import { BASELINE_AI_CONFIG, type AiConfig, type AiModel } from '../src/ai/config';
import { createConfiguredModel } from '../src/ai/registry';

export interface SelfPlayMetrics {
  readonly modelId: string;
  readonly modelName: string;
  readonly description: string;
  readonly config: AiConfig;
  readonly rounds: number;
  readonly totalContracts: number;
  readonly contractsMade: number;
  readonly makeRate: number;
  readonly zeroContracts: number;
  readonly zeroContractsMade: number;
  readonly zeroMakeRate: number;
  readonly avgScorePerRound: number;
  readonly avgAbsError: number;
  readonly decisions: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export interface HeadToHeadMetrics {
  readonly challengerId: string;
  readonly defenderId: string;
  readonly games: number;
  readonly duplicatePairs: number;
  readonly roundsPerGame: number;
  readonly totalRounds: number;
  readonly challengerWins: number;
  readonly defenderWins: number;
  readonly ties: number;
  readonly challengerWinRate: number;
  readonly tieRate: number;
  readonly scoreDeltaPerRound: number; // challenger avg - defender avg per seat per round
  readonly challengerAvgScore: number;
  readonly defenderAvgScore: number;
  readonly challengerMakeRate: number;
  readonly defenderMakeRate: number;
  readonly challengerZeroBids: number;
  readonly challengerZeroBusted: number;
  readonly defenderZeroBids: number;
  readonly defenderZeroBusted: number;
  readonly challengerZeroBustRate: number; // how often challenger busted defender's 0-bid
  readonly defenderZeroBustRate: number;   // how often defender busted challenger's 0-bid
}

export interface ArenaReport {
  readonly generatedAt: string;
  readonly settings: {
    readonly selfPlayRounds: number;
    readonly h2hGames: number;
    readonly h2hRoundsPerGame: number;
  };
  readonly selfPlay: readonly SelfPlayMetrics[];
  readonly headToHead: readonly HeadToHeadMetrics[];
  readonly branchingLog: readonly string[];
  readonly winnerId: string;
}

function playSingleGame(
  seatModels: readonly [AiModel, AiModel, AiModel, AiModel],
  seed: number,
  targetRounds: number,
  suitHierarchyEnabled: boolean,
  frischEscalatingMin: boolean,
  latenciesMs?: number[],
): {
  finalScores: readonly [number, number, number, number];
  roundsPlayed: number;
  contractsMade: [number, number, number, number];
  contractsTotal: [number, number, number, number];
  zeroBids: [number, number, number, number];
  zeroBusted: [number, number, number, number];
  absErrors: [number, number, number, number];
} {
  let state: GameState = createGame(
    {
      suitHierarchyEnabled,
      frischEscalatingMin,
      gameEndMode: 'rounds',
      targetRounds,
    },
    seed,
  );

  const contractsMade: [number, number, number, number] = [0, 0, 0, 0];
  const contractsTotal: [number, number, number, number] = [0, 0, 0, 0];
  const zeroBids: [number, number, number, number] = [0, 0, 0, 0];
  const zeroBusted: [number, number, number, number] = [0, 0, 0, 0];
  const absErrors: [number, number, number, number] = [0, 0, 0, 0];
  let roundsPlayed = 0;
  let guard = 0;

  while (state.phase !== 'game_over') {
    if (++guard > 2000 * targetRounds) {
      throw new Error(`Game loop guard exceeded for seed=${seed}`);
    }

    if (state.phase === 'round_scoring') {
      const breakdown = state.lastRoundBreakdown;
      if (breakdown !== null) {
        roundsPlayed++;
        for (let s = 0; s < 4; s++) {
          contractsTotal[s]++;
          const diff = Math.abs(breakdown.bids[s] - breakdown.tricksWon[s]);
          absErrors[s] += diff;
          if (diff === 0) {
            contractsMade[s]++;
          }
          if (breakdown.bids[s] === 0) {
            zeroBids[s]++;
            if (diff > 0) {
              zeroBusted[s]++;
            }
          }
        }
      }
      state = applyAction(state, { type: 'advanceRound' });
      continue;
    }

    if (state.phase === 'frisch_passing') {
      for (let s = 0; s < 4; s++) {
        const seat = s as Seat;
        const view = getPlayerView(state, seat);
        if (!view.hasCommittedFrisch[seat]) {
          const t0 = latenciesMs ? performance.now() : 0;
          const action = seatModels[seat].computeAction(view);
          if (latenciesMs) latenciesMs.push(performance.now() - t0);
          state = applyAction(state, action);
        }
      }
    } else {
      const seat = state.currentTurn;
      const view = getPlayerView(state, seat);
      const t0 = latenciesMs ? performance.now() : 0;
      const action = seatModels[seat].computeAction(view);
      if (latenciesMs) latenciesMs.push(performance.now() - t0);
      state = applyAction(state, action);
    }
  }

  // Record final round breakdown when transitioning directly to game_over
  const finalBreakdown = state.lastRoundBreakdown;
  if (finalBreakdown !== null && roundsPlayed < finalBreakdown.roundNumber) {
    roundsPlayed++;
    for (let s = 0; s < 4; s++) {
      contractsTotal[s]++;
      const diff = Math.abs(finalBreakdown.bids[s] - finalBreakdown.tricksWon[s]);
      absErrors[s] += diff;
      if (diff === 0) {
        contractsMade[s]++;
      }
      if (finalBreakdown.bids[s] === 0) {
        zeroBids[s]++;
        if (diff > 0) {
          zeroBusted[s]++;
        }
      }
    }
  }

  return {
    finalScores: state.scores,
    roundsPlayed,
    contractsMade,
    contractsTotal,
    zeroBids,
    zeroBusted,
    absErrors,
  };
}

export function runSelfPlayBenchmark(
  model: AiModel,
  rounds: number = 100,
  baseSeed: number = 30_000,
): SelfPlayMetrics {
  const latenciesMs: number[] = [];
  let totalContracts = 0;
  let contractsMade = 0;
  let zeroContracts = 0;
  let zeroContractsMade = 0;
  let totalScoreSum = 0;
  let totalAbsError = 0;

  for (let r = 0; r < rounds; r++) {
    const seed = baseSeed + r * 97;
    const res = playSingleGame(
      [model, model, model, model],
      seed,
      1,
      r % 2 === 1,
      r % 4 < 2,
      latenciesMs,
    );
    for (let s = 0; s < 4; s++) {
      totalContracts += res.contractsTotal[s];
      contractsMade += res.contractsMade[s];
      zeroContracts += res.zeroBids[s];
      zeroContractsMade += res.zeroBids[s] - res.zeroBusted[s];
      totalScoreSum += res.finalScores[s];
      totalAbsError += res.absErrors[s];
    }
  }

  latenciesMs.sort((a, b) => a - b);
  const n = latenciesMs.length;
  return {
    modelId: model.id,
    modelName: model.name,
    description: model.description,
    config: model.config,
    rounds,
    totalContracts,
    contractsMade,
    makeRate: totalContracts > 0 ? contractsMade / totalContracts : 0,
    zeroContracts,
    zeroContractsMade,
    zeroMakeRate: zeroContracts > 0 ? zeroContractsMade / zeroContracts : 1,
    avgScorePerRound: totalContracts > 0 ? totalScoreSum / totalContracts : 0,
    avgAbsError: totalContracts > 0 ? totalAbsError / totalContracts : 0,
    decisions: n,
    p50Ms: latenciesMs[Math.floor(n * 0.5)] ?? 0,
    p95Ms: latenciesMs[Math.floor(n * 0.95)] ?? 0,
    maxMs: latenciesMs[n - 1] ?? 0,
  };
}

export function runHeadToHead(
  challenger: AiModel,
  defender: AiModel,
  games: number = 40,
  roundsPerGame: number = 5,
  baseSeed: number = 50_000,
): HeadToHeadMetrics {
  const duplicatePairs = Math.max(1, Math.floor(games / 2));
  const actualGames = duplicatePairs * 2;

  let challengerWins = 0;
  let defenderWins = 0;
  let ties = 0;
  let totalRounds = 0;
  let cScoreSum = 0;
  let dScoreSum = 0;
  let cMade = 0;
  let cTotal = 0;
  let dMade = 0;
  let dTotal = 0;
  let cZeroBids = 0;
  let cZeroBusted = 0;
  let dZeroBids = 0;
  let dZeroBusted = 0;

  for (let p = 0; p < duplicatePairs; p++) {
    const seed = baseSeed + p * 131;
    const suitHierarchy = p % 2 === 1;
    const frischEscalating = p % 4 < 2;

    // Duplicate seating: Game A has challenger on [0, 2], Game B swaps to [1, 3]
    const configs: readonly [readonly [AiModel, AiModel, AiModel, AiModel], readonly number[], readonly number[]][] = [
      [[challenger, defender, challenger, defender], [0, 2], [1, 3]],
      [[defender, challenger, defender, challenger], [1, 3], [0, 2]],
    ];

    for (const [seats, cSeats, dSeats] of configs) {
      const res = playSingleGame(
        seats,
        seed,
        roundsPerGame,
        suitHierarchy,
        frischEscalating,
      );
      totalRounds += res.roundsPlayed;

      let gameCScore = 0;
      let gameDScore = 0;
      for (const s of cSeats) {
        gameCScore += res.finalScores[s];
        cMade += res.contractsMade[s];
        cTotal += res.contractsTotal[s];
        cZeroBids += res.zeroBids[s];
        cZeroBusted += res.zeroBusted[s];
      }
      for (const s of dSeats) {
        gameDScore += res.finalScores[s];
        dMade += res.contractsMade[s];
        dTotal += res.contractsTotal[s];
        dZeroBids += res.zeroBids[s];
        dZeroBusted += res.zeroBusted[s];
      }

      cScoreSum += gameCScore;
      dScoreSum += gameDScore;

      if (gameCScore > gameDScore) challengerWins++;
      else if (gameDScore > gameCScore) defenderWins++;
      else ties++;
    }
  }

  const cAvg = cTotal > 0 ? cScoreSum / cTotal : 0;
  const dAvg = dTotal > 0 ? dScoreSum / dTotal : 0;

  return {
    challengerId: challenger.id,
    defenderId: defender.id,
    games: actualGames,
    duplicatePairs,
    roundsPerGame,
    totalRounds,
    challengerWins,
    defenderWins,
    ties,
    challengerWinRate: challengerWins / actualGames,
    tieRate: ties / actualGames,
    scoreDeltaPerRound: cAvg - dAvg,
    challengerAvgScore: cAvg,
    defenderAvgScore: dAvg,
    challengerMakeRate: cTotal > 0 ? cMade / cTotal : 0,
    defenderMakeRate: dTotal > 0 ? dMade / dTotal : 0,
    challengerZeroBids: cZeroBids,
    challengerZeroBusted: cZeroBusted,
    defenderZeroBids: dZeroBids,
    defenderZeroBusted: dZeroBusted,
    challengerZeroBustRate: dZeroBids > 0 ? dZeroBusted / dZeroBids : 0,
    defenderZeroBustRate: cZeroBids > 0 ? cZeroBusted / cZeroBids : 0,
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function signed(v: number, digits = 2): string {
  const s = v.toFixed(digits);
  return v >= 0 ? `+${s}` : s;
}

function renderMarkdownReport(report: ArenaReport): string {
  const lines: string[] = [];
  lines.push('# דוח בנצ׳מרק וארנת מודלי AI — ויסט ישראלי');
  lines.push('');
  lines.push(`- **נוצר בתאריך:** ${report.generatedAt}`);
  lines.push(`- **Self-Play:** ${report.settings.selfPlayRounds} סיבובים לכל מודל (${report.settings.selfPlayRounds * 4} חוזים)`);
  lines.push(`- **Head-to-Head:** ${report.settings.h2hGames} משחקים מסובבי-מושבים (Duplicate 2v2, ${report.settings.h2hRoundsPerGame} סיבובים למשחק)`);
  lines.push(`- **מודל מנצח (ברירת מחדל מומלצת):** \`${report.winnerId}\``);
  lines.push('');
  lines.push('## 1. תוצאות Self-Play לכל מודל');
  lines.push('');
  lines.push('| מודל | makeRate | zeroMakeRate | נק׳/סיבוב | שגיאה ממוצעת | p50 | p95 | max |');
  lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const s of report.selfPlay) {
    lines.push(
      `| \`${s.modelId}\` (${s.modelName}) | **${pct(s.makeRate)}** (${s.contractsMade}/${s.totalContracts}) | ${pct(s.zeroMakeRate)} (${s.zeroContractsMade}/${s.zeroContracts}) | ${s.avgScorePerRound.toFixed(2)} | ${s.avgAbsError.toFixed(3)} | ${s.p50Ms.toFixed(2)}ms | ${s.p95Ms.toFixed(2)}ms | ${s.maxMs.toFixed(2)}ms |`,
    );
  }
  lines.push('');
  lines.push('## 2. התמודדויות Head-to-Head (Duplicate 2v2)');
  lines.push('');
  lines.push('| מאתגר (Challenger) | מול (Defender) | אחוז ניצחונות | ניצ׳/הפס׳/תיקו | Δ נק׳/סיבוב | makeRate מאתגר | makeRate מגן | הפלת 0 יריב |');
  lines.push('| :--- | :--- | ---: | :---: | ---: | ---: | ---: | ---: |');
  for (const h of report.headToHead) {
    lines.push(
      `| \`${h.challengerId}\` | \`${h.defenderId}\` | **${pct(h.challengerWinRate)}** | ${h.challengerWins}/${h.defenderWins}/${h.ties} | **${signed(h.scoreDeltaPerRound)}** | ${pct(h.challengerMakeRate)} | ${pct(h.defenderMakeRate)} | ${pct(h.challengerZeroBustRate)} (${h.defenderZeroBusted}/${h.defenderZeroBids}) |`,
    );
  }
  lines.push('');
  lines.push('## 3. יומן החלטות והסתעפות (Smart Branching)');
  lines.push('');
  for (const entry of report.branchingLog) {
    lines.push(`- ${entry}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function runFullArena(options?: {
  selfPlayRounds?: number;
  h2hGames?: number;
  h2hRoundsPerGame?: number;
  shootoutGames?: number;
}): ArenaReport {
  const selfPlayRounds = options?.selfPlayRounds ?? 100;
  const h2hGames = options?.h2hGames ?? 60;
  const h2hRoundsPerGame = options?.h2hRoundsPerGame ?? 5;
  const shootoutGames = options?.shootoutGames ?? 100;

  const selfPlayResults: SelfPlayMetrics[] = [];
  const h2hResults: HeadToHeadMetrics[] = [];
  const branchingLog: string[] = [];

  const v0 = createConfiguredModel(
    'v0-baseline',
    'דור 0 — בסיס',
    'המודל המקורי ללא שיפורים נוספים',
    BASELINE_AI_CONFIG,
  );
  console.log(`\n[Arena] Self-Play: ${v0.id}...`);
  const v0sp = runSelfPlayBenchmark(v0, selfPlayRounds);
  selfPlayResults.push(v0sp);
  console.log(
    `  -> makeRate=${pct(v0sp.makeRate)} zero=${pct(v0sp.zeroMakeRate)} avgScore=${v0sp.avgScorePerRound.toFixed(2)} p95=${v0sp.p95Ms.toFixed(2)}ms max=${v0sp.maxMs.toFixed(2)}ms`,
  );

  const v7Config: AiConfig = {
    ...BASELINE_AI_CONFIG,
    deeperMidgameSearch: true,
    multiWorldEndgame: true,
    richPlayInferences: true,
    midgameTwoPly: true,
  };
  const v7 = createConfiguredModel(
    'champion-v7-stack',
    'דור 7 — v4+v5+v6+v7',
    'v4 + Multi-World + היסקים שליליים ו-5 עולמות + 2-ply משחק אמצע',
    v7Config,
  );
  console.log(`\n[Arena] Self-Play: ${v7.id}...`);
  const v7sp = runSelfPlayBenchmark(v7, selfPlayRounds);
  selfPlayResults.push(v7sp);
  console.log(
    `  -> makeRate=${pct(v7sp.makeRate)} zero=${pct(v7sp.zeroMakeRate)} avgScore=${v7sp.avgScorePerRound.toFixed(2)} p95=${v7sp.p95Ms.toFixed(2)}ms max=${v7sp.maxMs.toFixed(2)}ms`,
  );

  // Current verified champion: gm-v12-to-v14
  const gmConfig: AiConfig = {
    ...v7Config,
    pimcMidgameRollouts: true,
    deepEndgameRolloutLeaf: true,
    activeContractDisruption: true,
  };
  const gm = createConfiguredModel(
    'gm-v12-to-v14',
    'אלוף נוכחי — v7+v12+v13+v14',
    'champion-v7 + PIMC מלא ב-12 עולמות + MaxN עמוק עם Rollout Leaf + שיבוש חוזים אקטיבי',
    gmConfig,
  );
  console.log(`\n[Arena] Self-Play: ${gm.id}...`);
  const gmSp = runSelfPlayBenchmark(gm, selfPlayRounds);
  selfPlayResults.push(gmSp);
  console.log(
    `  -> makeRate=${pct(gmSp.makeRate)} zero=${pct(gmSp.zeroMakeRate)} avgScore=${gmSp.avgScorePerRound.toFixed(2)} p50=${gmSp.p50Ms.toFixed(2)}ms p95=${gmSp.p95Ms.toFixed(2)}ms max=${gmSp.maxMs.toFixed(2)}ms`,
  );
  console.log(`[Arena] H2H: ${gm.id} vs ${v7.id}...`);
  const gmVsV7 = runHeadToHead(gm, v7, h2hGames, h2hRoundsPerGame);
  h2hResults.push(gmVsV7);
  console.log(
    `  -> vs v7: winRate=${pct(gmVsV7.challengerWinRate)} Δ=${signed(gmVsV7.scoreDeltaPerRound)}/round`,
  );
  branchingLog.push(
    `🏁 בסיס גל Ultra: \`gm-v12-to-v14\` (מול \`champion-v7-stack\`: ניצחונות=${pct(gmVsV7.challengerWinRate)}, Δ=${signed(gmVsV7.scoreDeltaPerRound)}/סיבוב, SP makeRate=${pct(gmSp.makeRate)}, zero=${pct(gmSp.zeroMakeRate)}, avgScore=${gmSp.avgScorePerRound.toFixed(2)}).`,
  );

  let bestModel: AiModel = gm;
  let bestSelfPlay: SelfPlayMetrics = gmSp;

  const steps: readonly {
    key: keyof AiConfig;
    isolatedId: string;
    branchPrefix: string;
    label: string;
    desc: string;
  }[] = [
    {
      key: 'calibratedRolloutBidding',
      isolatedId: 'iso-v15-calibrated-bidding',
      branchPrefix: 'v15-calibrated-bidding',
      label: 'הכרזת rollout מכוילת (v15)',
      desc: '16 חלוקות מותנות-הכרזות, היסטוגרמה אמפירית ובטיחות ביד 0',
    },
    {
      key: 'bayesianWorldReweighting',
      isolatedId: 'iso-v16-bayesian-32w',
      branchPrefix: 'v16-bayesian-32w',
      label: 'שקלול בייסיאני על 32 עולמות (v16)',
      desc: 'עד 32 עולמות קנוניים ושקלול בייסיאני לפי היסטוריית משחק וחוזה',
    },
    {
      key: 'smartDisruptionRollout',
      isolatedId: 'iso-v17-disruption-rollout',
      branchPrefix: 'v17-disruption-rollout',
      label: 'מדיניות rollout משבשת (v17)',
      desc: 'תקיפת ביד 0 חי ואי-הצלתו בתוך סימולציות ה-rollout',
    },
    {
      key: 'ultraDeepSearch',
      isolatedId: 'iso-v18-ultra-search',
      branchPrefix: 'v18-ultra-search',
      label: 'חיפוש אולטרה-עמוק (v18)',
      desc: 'MaxN מ-7 לקיחות עם עולמות/תקציבים מורחבים + חידוד 2-ply PIMC במשחק אמצע',
    },
  ];

  const isSameConfig = (a: AiConfig, b: AiConfig) =>
    JSON.stringify(a) === JSON.stringify(b);

  const positiveIsolated: { key: keyof AiConfig; id: string; delta: number; winRate: number }[] = [];
  const latencyOkFor = (sp: SelfPlayMetrics) => sp.p95Ms < 400 && sp.maxMs < 1500;

  for (const step of steps) {
    const nextConfig: AiConfig = { ...bestModel.config, [step.key]: true };
    const candidateId = `${step.branchPrefix}-on-${bestModel.id}`;
    const candidate = createConfiguredModel(
      candidateId,
      `${step.label} על ${bestModel.id}`,
      step.desc,
      nextConfig,
    );

    console.log(`\n[Arena] Self-Play: ${candidate.id}...`);
    const sp = runSelfPlayBenchmark(candidate, selfPlayRounds);
    selfPlayResults.push(sp);
    console.log(
      `  -> makeRate=${pct(sp.makeRate)} zero=${pct(sp.zeroMakeRate)} avgScore=${sp.avgScorePerRound.toFixed(2)} p50=${sp.p50Ms.toFixed(2)}ms p95=${sp.p95Ms.toFixed(2)}ms max=${sp.maxMs.toFixed(2)}ms`,
    );

    console.log(`[Arena] H2H: ${candidate.id} vs ${bestModel.id}...`);
    const h2hBest = runHeadToHead(candidate, bestModel, h2hGames, h2hRoundsPerGame);
    h2hResults.push(h2hBest);
    console.log(
      `  -> vs best: winRate=${pct(h2hBest.challengerWinRate)} Δ=${signed(h2hBest.scoreDeltaPerRound)}/round`,
    );

    let isoH2h: HeadToHeadMetrics = h2hBest;
    if (!isSameConfig(bestModel.config, gm.config)) {
      const isoModel = createConfiguredModel(
        step.isolatedId,
        `בידוד: ${step.label}`,
        `gm-v12-to-v14 + ${step.desc} בלבד`,
        { ...gmConfig, [step.key]: true },
      );
      console.log(`[Arena] Self-Play (isolated on gm-v12-to-v14): ${isoModel.id}...`);
      const isoSp = runSelfPlayBenchmark(isoModel, selfPlayRounds);
      selfPlayResults.push(isoSp);
      console.log(
        `  -> iso makeRate=${pct(isoSp.makeRate)} zero=${pct(isoSp.zeroMakeRate)} avgScore=${isoSp.avgScorePerRound.toFixed(2)} p95=${isoSp.p95Ms.toFixed(2)}ms max=${isoSp.maxMs.toFixed(2)}ms`,
      );
      isoH2h = runHeadToHead(isoModel, gm, h2hGames, h2hRoundsPerGame);
      h2hResults.push(isoH2h);
      console.log(
        `  -> iso vs gm-v12-to-v14: winRate=${pct(isoH2h.challengerWinRate)} Δ=${signed(isoH2h.scoreDeltaPerRound)}/round`,
      );
    }

    if (isoH2h.scoreDeltaPerRound > 0.05) {
      positiveIsolated.push({
        key: step.key,
        id: step.isolatedId,
        delta: isoH2h.scoreDeltaPerRound,
        winRate: isoH2h.challengerWinRate,
      });
    }

    const latencyOk = latencyOkFor(sp);
    const improvedOverBest =
      latencyOk &&
      h2hBest.scoreDeltaPerRound > 0.1 &&
      h2hBest.challengerWinRate >= 0.5;

    if (improvedOverBest) {
      branchingLog.push(
        `✅ **התקבל \`${candidate.id}\`** (Δ=${signed(h2hBest.scoreDeltaPerRound)}/סיבוב, ניצחונות=${pct(h2hBest.challengerWinRate)}, SP makeRate=${pct(sp.makeRate)}, p95=${sp.p95Ms.toFixed(2)}ms, max=${sp.maxMs.toFixed(2)}ms) — הופך לבסיס הבא.`,
      );
      bestModel = candidate;
      bestSelfPlay = sp;
    } else if (!latencyOk) {
      branchingLog.push(
        `⏱ **נדחה \`${candidate.id}\`** בגלל חריגת זמן חישוב (p95=${sp.p95Ms.toFixed(2)}ms, max=${sp.maxMs.toFixed(2)}ms) — נשאר על \`${bestModel.id}\`.`,
      );
    } else {
      branchingLog.push(
        `↩️ **נדחה \`${candidate.id}\`** (Δ=${signed(h2hBest.scoreDeltaPerRound)}/סיבוב מול \`${bestModel.id}\`, ניצחונות=${pct(h2hBest.challengerWinRate)}, SP=${sp.avgScorePerRound.toFixed(2)} vs ${bestSelfPlay.avgScorePerRound.toFixed(2)}) — מסתעפים מ-\`${bestModel.id}\`.`,
      );
    }
  }

  // Test full Ultra synergy stack (gm-v12-to-v14 + v15..v18)
  const allUltraConfig: AiConfig = {
    ...gmConfig,
    calibratedRolloutBidding: true,
    bayesianWorldReweighting: true,
    smartDisruptionRollout: true,
    ultraDeepSearch: true,
  };
  let comboModel: AiModel | null = null;
  if (!isSameConfig(bestModel.config, allUltraConfig)) {
    const allUltra = createConfiguredModel(
      'combo-v15-to-v18',
      'שילוב Ultra מלא (gm-v12-to-v14 + v15..v18)',
      'gm-v12-to-v14 + כל 4 שיפורי גל Ultra יחד',
      allUltraConfig,
    );
    comboModel = allUltra;
    console.log(`\n[Arena] Self-Play (synergy check): ${allUltra.id}...`);
    const allSp = runSelfPlayBenchmark(allUltra, selfPlayRounds);
    selfPlayResults.push(allSp);
    console.log(
      `  -> makeRate=${pct(allSp.makeRate)} zero=${pct(allSp.zeroMakeRate)} avgScore=${allSp.avgScorePerRound.toFixed(2)} p50=${allSp.p50Ms.toFixed(2)}ms p95=${allSp.p95Ms.toFixed(2)}ms max=${allSp.maxMs.toFixed(2)}ms`,
    );
    const allVsBest = runHeadToHead(allUltra, bestModel, h2hGames, h2hRoundsPerGame);
    h2hResults.push(allVsBest);
    console.log(
      `  -> vs ${bestModel.id}: winRate=${pct(allVsBest.challengerWinRate)} Δ=${signed(allVsBest.scoreDeltaPerRound)}/round`,
    );
    if (
      latencyOkFor(allSp) &&
      allVsBest.scoreDeltaPerRound > 0.1 &&
      allVsBest.challengerWinRate >= 0.5
    ) {
      branchingLog.push(
        `🔥 **סינרגיה ניצחה!** \`combo-v15-to-v18\` ניצח את \`${bestModel.id}\` (Δ=${signed(allVsBest.scoreDeltaPerRound)}/סיבוב, ניצחונות=${pct(allVsBest.challengerWinRate)}, p95=${allSp.p95Ms.toFixed(2)}ms, max=${allSp.maxMs.toFixed(2)}ms) והפך למועמד המוביל!`,
      );
      bestModel = allUltra;
      bestSelfPlay = allSp;
    } else {
      branchingLog.push(
        `ℹ️ בדיקת סינרגיה \`combo-v15-to-v18\` מול \`${bestModel.id}\`: Δ=${signed(allVsBest.scoreDeltaPerRound)}/סיבוב (ניצחונות=${pct(allVsBest.challengerWinRate)}, SP=${allSp.avgScorePerRound.toFixed(2)}, p95=${allSp.p95Ms.toFixed(2)}ms, max=${allSp.maxMs.toFixed(2)}ms).`,
      );
    }
  }

  // Final unseen-seed Duplicate 2v2 shootout (baseSeed=95000)
  const shootCandidates: AiModel[] = [];
  if (!isSameConfig(bestModel.config, gm.config)) {
    shootCandidates.push(bestModel);
  }
  if (
    comboModel !== null &&
    !isSameConfig(comboModel.config, bestModel.config) &&
    !isSameConfig(comboModel.config, gm.config)
  ) {
    shootCandidates.push(comboModel);
  }

  let finalWinner: AiModel = gm;
  let bestShootDelta = 0;

  for (const cand of shootCandidates) {
    console.log(`\n[Arena] Unseen Shootout (${shootoutGames}g, seed=95000): ${cand.id} vs gm-v12-to-v14...`);
    const sVsGm = runHeadToHead(cand, gm, shootoutGames, h2hRoundsPerGame, 95_000);
    h2hResults.push(sVsGm);
    console.log(
      `  -> vs gm-v12-to-v14: winRate=${pct(sVsGm.challengerWinRate)} Δ=${signed(sVsGm.scoreDeltaPerRound)}/round (make ${pct(sVsGm.challengerMakeRate)} vs ${pct(sVsGm.defenderMakeRate)})`,
    );

    console.log(`[Arena] Unseen Shootout (${shootoutGames}g, seed=95000): ${cand.id} vs champion-v7-stack...`);
    const sVsV7 = runHeadToHead(cand, v7, shootoutGames, h2hRoundsPerGame, 95_000);
    h2hResults.push(sVsV7);
    console.log(
      `  -> vs champion-v7-stack: winRate=${pct(sVsV7.challengerWinRate)} Δ=${signed(sVsV7.scoreDeltaPerRound)}/round (make ${pct(sVsV7.challengerMakeRate)} vs ${pct(sVsV7.defenderMakeRate)})`,
    );

    console.log(`[Arena] Unseen Shootout (${shootoutGames}g, seed=95000): ${cand.id} vs v0-baseline...`);
    const sVsV0 = runHeadToHead(cand, v0, shootoutGames, h2hRoundsPerGame, 95_000);
    h2hResults.push(sVsV0);
    console.log(
      `  -> vs v0-baseline: winRate=${pct(sVsV0.challengerWinRate)} Δ=${signed(sVsV0.scoreDeltaPerRound)}/round (make ${pct(sVsV0.challengerMakeRate)} vs ${pct(sVsV0.defenderMakeRate)})`,
    );

    const candSp = selfPlayResults.find((x) => x.modelId === cand.id);
    const latOk = candSp ? latencyOkFor(candSp) : true;
    if (
      latOk &&
      sVsGm.scoreDeltaPerRound > 0.1 &&
      sVsGm.challengerWinRate >= 0.5 &&
      sVsGm.scoreDeltaPerRound > bestShootDelta
    ) {
      bestShootDelta = sVsGm.scoreDeltaPerRound;
      finalWinner = cand;
    }
  }

  if (finalWinner.id === gm.id) {
    branchingLog.push(
      `🏆 **הכרעת שוטאוט לא-נראה (${shootoutGames} משחקים):** \`gm-v12-to-v14\` שומר על התואר (אף מועמד לא ניצח אותו מעבר לסף מובהקות של Δ>+0.10 ו-winRate>=50%).`,
    );
  } else {
    branchingLog.push(
      `🏆 **אלוף חדש מוכתר בשוטאוט לא-נראה (${shootoutGames} משחקים):** \`${finalWinner.id}\` (Δ=${signed(bestShootDelta)}/סיבוב מול \`gm-v12-to-v14\`).`,
    );
  }

  if (positiveIsolated.length > 0) {
    positiveIsolated.sort((a, b) => b.delta - a.delta);
    branchingLog.push(
      `📊 פיצ׳רים עם תרומה חיובית בודדת מול \`gm-v12-to-v14\`: ${positiveIsolated.map((p) => `\`${p.key}\` (${signed(p.delta)}, ${pct(p.winRate)})`).join(', ')}.`,
    );
  }

  return {
    generatedAt: new Date().toISOString(),
    settings: { selfPlayRounds, h2hGames, h2hRoundsPerGame },
    selfPlay: selfPlayResults,
    headToHead: h2hResults,
    branchingLog,
    winnerId: finalWinner.id,
  };
}

// Run as CLI when executed directly
const isDirectRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('ai-arena');

if (isDirectRun) {
  const report = runFullArena({
    selfPlayRounds: 100,
    h2hGames: 60,
    h2hRoundsPerGame: 5,
    shootoutGames: 100,
  });

  const outDir = resolve(process.cwd(), 'benchmarks');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    resolve(outDir, 'ai-results.json'),
    JSON.stringify(report, null, 2),
    'utf-8',
  );
  writeFileSync(
    resolve(outDir, 'AI_BENCHMARK_REPORT.md'),
    renderMarkdownReport(report),
    'utf-8',
  );

  console.log(`\n[Arena] DONE! Winner: ${report.winnerId}`);
  console.log(`[Arena] Saved benchmarks/ai-results.json and benchmarks/AI_BENCHMARK_REPORT.md`);
}
