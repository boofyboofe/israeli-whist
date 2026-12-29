import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { HeadToHeadMetrics } from './ai-arena';

function runWorker(
  challengerId: string,
  defenderId: string,
  games: number,
  roundsPerGame: number,
  baseSeed: number,
): Promise<HeadToHeadMetrics> {
  return new Promise((resolvePromise, rejectPromise) => {
    const scriptPath = resolve(process.cwd(), 'scripts', 'benchmark-world-samplers.ts');
    const args = [
      ...process.execArgv,
      scriptPath,
      '--worker-h2h',
      challengerId,
      defenderId,
      String(games),
      String(roundsPerGame),
      String(baseSeed),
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
        rejectPromise(new Error(`Shard failed (code=${code}): ${stderr || stdout}`));
        return;
      }
      const line = stdout.split('\n').find((l) => l.startsWith('H2H_RESULT:'));
      if (!line) {
        rejectPromise(new Error(`Missing H2H_RESULT: ${stdout}`));
        return;
      }
      resolvePromise(JSON.parse(line.slice('H2H_RESULT:'.length)) as HeadToHeadMetrics);
    });
  });
}

function mergeMetrics(parts: readonly HeadToHeadMetrics[]): HeadToHeadMetrics {
  const first = parts[0];
  let games = 0;
  let duplicatePairs = 0;
  let totalRounds = 0;
  let challengerWins = 0;
  let defenderWins = 0;
  let ties = 0;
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

  for (const p of parts) {
    games += p.games;
    duplicatePairs += p.duplicatePairs;
    totalRounds += p.totalRounds;
    challengerWins += p.challengerWins;
    defenderWins += p.defenderWins;
    ties += p.ties;
    const partContracts = p.totalRounds * 2;
    cScoreSum += p.challengerAvgScore * partContracts;
    dScoreSum += p.defenderAvgScore * partContracts;
    cMade += Math.round(p.challengerMakeRate * partContracts);
    cTotal += partContracts;
    dMade += Math.round(p.defenderMakeRate * partContracts);
    dTotal += partContracts;
    cZeroBids += p.challengerZeroBids;
    cZeroBusted += p.challengerZeroBusted;
    dZeroBids += p.defenderZeroBids;
    dZeroBusted += p.defenderZeroBusted;
  }

  const cAvg = cTotal > 0 ? cScoreSum / cTotal : 0;
  const dAvg = dTotal > 0 ? dScoreSum / dTotal : 0;
  return {
    challengerId: first.challengerId,
    defenderId: first.defenderId,
    games,
    duplicatePairs,
    roundsPerGame: first.roundsPerGame,
    totalRounds,
    challengerWins,
    defenderWins,
    ties,
    challengerWinRate: games > 0 ? challengerWins / games : 0,
    tieRate: games > 0 ? ties / games : 0,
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

async function main(): Promise<void> {
  const [challengerId, defenderId, gamesStr, roundsStr, seedStr, shardsStr] =
    process.argv.slice(2);
  const totalGames = Number(gamesStr);
  const roundsPerGame = Number(roundsStr);
  const baseSeed = Number(seedStr);
  const numShards = Math.max(1, Math.min(4, Number(shardsStr ?? '4')));

  const totalPairs = Math.floor(totalGames / 2);
  // Align shard starts on multiples of 4 pairs so (p % 2) and (p % 4 < 2) match single-run exactly
  const shards: { startP: number; pairs: number }[] = [];
  const basePairs = Math.floor(totalPairs / numShards / 4) * 4;
  let curP = 0;
  for (let i = 0; i < numShards; i++) {
    const remaining = totalPairs - curP;
    if (remaining <= 0) break;
    const isLast = i === numShards - 1;
    const pairs = isLast ? remaining : Math.max(4, Math.min(remaining, basePairs || 4));
    shards.push({ startP: curP, pairs });
    curP += pairs;
  }

  const t0 = Date.now();
  const parts = await Promise.all(
    shards.map((sh) =>
      runWorker(
        challengerId,
        defenderId,
        sh.pairs * 2,
        roundsPerGame,
        baseSeed + sh.startP * 131,
      ),
    ),
  );
  const merged = mergeMetrics(parts);
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`ELAPSED_SEC:${elapsed}`);
  console.log(`H2H_RESULT:${JSON.stringify(merged)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
