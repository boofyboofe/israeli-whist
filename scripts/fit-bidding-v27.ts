import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  SUIT_RANK,
  applyAction,
  createGame,
  getPlayerView,
  type Card,
  type GameMode,
  type GameState,
  type Seat,
  type Trump,
} from '../src/engine';
import { BASELINE_AI_CONFIG } from '../src/ai/config';
import { popcount13 } from '../src/ai/knowledge';
import { getAiModel } from '../src/ai/registry';
import { computeZeroDanger, estimateTrickDistribution } from '../src/ai/trickEstimator';

interface HandSample {
  readonly category: 'suitDecl' | 'suitDef' | 'nt';
  readonly actualTricks: number;
  readonly didBidZero: number;
  readonly actualIsUp: number;
  readonly isDeclarer: number;
  readonly isUpPredicted: number;
  readonly rawMu: number;
  readonly v23Mu: number;
  readonly v23Var: number;
  readonly zeroDanger: number;
  readonly v23PZero: number;
  readonly trumpLen: number;
  readonly trumpTopHonors: number;
  readonly sideAces: number;
  readonly sideVoids: number;
  readonly sideSingletons: number;
  readonly totalAces: number;
  readonly highCardCount: number;
  readonly declarerBid: number;
  readonly otherBidSum: number;
  readonly unbidOthers: number;
  readonly impliedRemainingPool: number;
  readonly posAfterDeclarer: number;
  readonly posBeforeDeclarer: number;
  readonly isOpeningLeader: number;
  readonly frischCount: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sigmoid(z: number): number {
  const c = clamp(z, -20, 20);
  return 1.0 / (1.0 + Math.exp(-c));
}

function handToMasks(hand: readonly Card[]): [number, number, number, number] {
  const masks: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    masks[SUIT_RANK[c.suit]] |= 1 << (c.rank - 2);
  }
  return masks;
}

function estimatePDownCalibrated(
  knownSum: number,
  unbidCount: number,
  myCandidateBid: number,
  myExpectedTricks: number,
): number {
  if (unbidCount === 0) {
    return knownSum + myCandidateBid < 13 ? 1.0 : 0.0;
  }
  const remainingPool = Math.max(0, 13.0 - knownSum - myExpectedTricks);
  const perOppFromPool = remainingPool / (unbidCount + 0.35);
  const perOpp = 0.65 * perOppFromPool + 0.35 * 2.9;
  const expectedTotal = knownSum + myCandidateBid + unbidCount * perOpp;
  const diff = expectedTotal - 13.0;
  return 1.0 / (1.0 + Math.exp(diff * 0.9));
}

function collectSamples(
  rounds: number,
  baseSeed: number,
  modelId: string = 'v26-gibbs-mcmc-64w',
): HandSample[] {
  const model = getAiModel(modelId);
  const rawCfg = {
    ...BASELINE_AI_CONFIG,
    dataCalibratedBidding: false,
    calibratedBidding: false,
  };
  const v23Cfg = {
    ...BASELINE_AI_CONFIG,
    dataCalibratedBidding: true,
    calibratedBidding: false,
  };

  const samples: HandSample[] = [];

  for (let r = 0; r < rounds; r++) {
    const seed = baseSeed + r * 97;
    let state: GameState = createGame(
      {
        suitHierarchyEnabled: r % 2 === 1,
        frischEscalatingMin: r % 4 < 2,
        gameEndMode: 'rounds',
        targetRounds: 1,
      },
      seed,
    );

    const pendingBySeat: (Omit<HandSample, 'actualTricks' | 'didBidZero' | 'actualIsUp'> & {
      trump: Trump;
    } | null)[] = [null, null, null, null];

    let guard = 0;
    while (state.phase !== 'round_scoring' && state.phase !== 'game_over') {
      if (++guard > 2000) {
        throw new Error(`Guard exceeded for seed=${seed}`);
      }

      if (state.phase === 'frisch_passing') {
        for (let s = 0; s < 4; s++) {
          const seat = s as Seat;
          const view = getPlayerView(state, seat);
          if (!view.hasCommittedFrisch[seat]) {
            state = applyAction(state, model.computeAction(view));
          }
        }
        continue;
      }

      const seat = state.currentTurn;
      const view = getPlayerView(state, seat);
      const action = model.computeAction(view);

      if (
        (action.type === 'openBid' ||
          action.type === 'changeTrump' ||
          action.type === 'keepTrump') &&
        view.myHand.length === 13
      ) {
        const isDeclarer = action.type === 'openBid' || action.type === 'changeTrump';
        const trump: Trump =
          action.type === 'keepTrump' ? view.currentTrump! : action.trump;
        const declarerSeat = isDeclarer ? seat : view.declarer!;
        const declarerBid = isDeclarer
          ? action.tricks
          : (view.bids[declarerSeat] ?? view.currentHighBid ?? 5);

        let otherBidSum = 0;
        let otherBidCount = 0;
        if (!isDeclarer) {
          for (let p = 0; p < 4; p++) {
            if (p === seat) continue;
            const b = view.bids[p];
            if (b !== null) {
              otherBidSum += b;
              otherBidCount++;
            }
          }
        }
        const unbidOthers = 3 - otherBidCount;
        const impliedRemainingPool = 13 - otherBidSum - unbidOthers * 2.4;

        const baseRaw = estimateTrickDistribution(
          view.myHand,
          trump,
          { isDeclarer, declarerBid, predictedMode: 'unknown' },
          rawCfg,
        );
        const pDown = estimatePDownCalibrated(
          otherBidSum,
          unbidOthers,
          action.tricks,
          baseRaw.mu,
        );
        const predictedMode: GameMode | 'unknown' =
          pDown >= 0.55 ? 'down' : pDown <= 0.45 ? 'up' : 'unknown';
        const isUpPredicted =
          predictedMode === 'up' ? 1 : predictedMode === 'unknown' ? 0.5 : 0;

        const rawDist = estimateTrickDistribution(
          view.myHand,
          trump,
          { isDeclarer, declarerBid, predictedMode },
          rawCfg,
        );
        const v23Dist = estimateTrickDistribution(
          view.myHand,
          trump,
          { isDeclarer, declarerBid, predictedMode },
          v23Cfg,
        );

        const masks = handToMasks(view.myHand);
        const trumpIdx = trump === 'NT' ? -1 : SUIT_RANK[trump];
        const zeroDanger = computeZeroDanger(
          masks,
          trump,
          { isDeclarer, declarerBid, predictedMode },
          false,
        );

        let trumpLen = 0;
        let trumpTopHonors = 0;
        let sideAces = 0;
        let sideVoids = 0;
        let sideSingletons = 0;
        let totalAces = 0;
        let highCardCount = 0;

        for (let s = 0; s < 4; s++) {
          const m = masks[s];
          const len = popcount13(m);
          const hasA = (m & (1 << 12)) !== 0;
          const hasK = (m & (1 << 11)) !== 0;
          const hasQ = (m & (1 << 10)) !== 0;
          const hasJ = (m & (1 << 9)) !== 0;

          if (hasA) totalAces++;
          if (hasA) highCardCount++;
          if (hasK) highCardCount++;
          if (hasQ) highCardCount++;

          if (s === trumpIdx) {
            trumpLen = len;
            trumpTopHonors =
              (hasA ? 1 : 0) + (hasK ? 1 : 0) + (hasQ ? 1 : 0) + (hasJ ? 1 : 0);
          } else {
            if (hasA) sideAces++;
            if (len === 0) sideVoids++;
            else if (len === 1) sideSingletons++;
          }
        }

        const rel = (seat - declarerSeat + 4) & 3;
        const posAfterDeclarer = rel === 1 ? 1 : 0;
        const posBeforeDeclarer = rel === 3 ? 1 : 0;
        const isOpeningLeader = ((declarerSeat + 1) & 3) === seat ? 1 : 0;

        pendingBySeat[seat] = {
          trump,
          category: trump === 'NT' ? 'nt' : isDeclarer ? 'suitDecl' : 'suitDef',
          isDeclarer: isDeclarer ? 1 : 0,
          isUpPredicted,
          rawMu: rawDist.mu,
          v23Mu: v23Dist.mu,
          v23Var: v23Dist.variance,
          zeroDanger,
          v23PZero: v23Dist.pZero,
          trumpLen,
          trumpTopHonors,
          sideAces,
          sideVoids,
          sideSingletons,
          totalAces,
          highCardCount,
          declarerBid,
          otherBidSum,
          unbidOthers,
          impliedRemainingPool,
          posAfterDeclarer,
          posBeforeDeclarer,
          isOpeningLeader,
          frischCount: view.frischCount,
        };
      }

      state = applyAction(state, action);
    }

    const breakdown = state.lastRoundBreakdown;
    if (breakdown === null || state.lastRoundCancelled || state.currentTrump === null) {
      continue;
    }

    for (let s = 0; s < 4; s++) {
      const rec = pendingBySeat[s];
      if (!rec || rec.trump !== state.currentTrump) continue;
      const { trump: _unused, ...rest } = rec;
      void _unused;
      samples.push({
        ...rest,
        actualTricks: breakdown.tricksWon[s],
        didBidZero: breakdown.bids[s] === 0 ? 1 : 0,
        actualIsUp: breakdown.gameMode === 'up' ? 1 : 0,
      });
    }
  }

  return samples;
}

/** Solve linear system A * x = b via Gaussian elimination with partial pivoting. */
function solveLinear(A: number[][], b: number[]): number[] {
  const m = b.length;
  const mat = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < m; col++) {
    let pivot = col;
    let maxAbs = Math.abs(mat[col][col]);
    for (let row = col + 1; row < m; row++) {
      const v = Math.abs(mat[row][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivot = row;
      }
    }
    if (pivot !== col) {
      const tmp = mat[col];
      mat[col] = mat[pivot];
      mat[pivot] = tmp;
    }
    const diag = mat[col][col];
    if (Math.abs(diag) < 1e-12) continue;
    for (let row = col + 1; row < m; row++) {
      const factor = mat[row][col] / diag;
      for (let j = col; j <= m; j++) {
        mat[row][j] -= factor * mat[col][j];
      }
    }
  }

  const x = new Array<number>(m).fill(0);
  for (let i = m - 1; i >= 0; i--) {
    let sum = mat[i][m];
    for (let j = i + 1; j < m; j++) {
      sum -= mat[i][j] * x[j];
    }
    x[i] = Math.abs(mat[i][i]) < 1e-12 ? 0 : sum / mat[i][i];
  }
  return x;
}

function fitRidge(X: number[][], y: number[], lambda: number): number[] {
  const p = X[0].length;
  const n = X.length;
  const XtX: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const Xty = new Array<number>(p).fill(0);

  for (let i = 0; i < n; i++) {
    const xi = X[i];
    const yi = y[i];
    for (let j = 0; j < p; j++) {
      Xty[j] += xi[j] * yi;
      for (let k = j; k < p; k++) {
        XtX[j][k] += xi[j] * xi[k];
      }
    }
  }
  for (let j = 0; j < p; j++) {
    if (j > 0) XtX[j][j] += lambda; // Do not regularize intercept
    for (let k = 0; k < j; k++) {
      XtX[j][k] = XtX[k][j];
    }
  }
  return solveLinear(XtX, Xty);
}

function dot(w: readonly number[], x: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * x[i];
  return s;
}

function fitLogisticIRLS(X: number[][], y: number[], lambda: number): number[] {
  const p = X[0].length;
  const n = X.length;
  let w = new Array<number>(p).fill(0);

  for (let iter = 0; iter < 30; iter++) {
    const H: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    const g = new Array<number>(p).fill(0);

    for (let i = 0; i < n; i++) {
      const xi = X[i];
      const pi = sigmoid(dot(w, xi));
      const wt = Math.max(1e-6, pi * (1 - pi));
      const err = pi - y[i];
      for (let j = 0; j < p; j++) {
        g[j] += err * xi[j];
        for (let k = j; k < p; k++) {
          H[j][k] += wt * xi[j] * xi[k];
        }
      }
    }
    for (let j = 0; j < p; j++) {
      if (j > 0) {
        g[j] += lambda * w[j];
        H[j][j] += lambda;
      } else {
        H[j][j] += 1e-6;
      }
      for (let k = 0; k < j; k++) {
        H[j][k] = H[k][j];
      }
    }

    const step = solveLinear(H, g);
    let maxStep = 0;
    for (let j = 0; j < p; j++) {
      w[j] -= step[j];
      if (Math.abs(step[j]) > maxStep) maxStep = Math.abs(step[j]);
    }
    if (maxStep < 1e-7) break;
  }

  return w;
}

function suitDeclFeatures(s: HandSample): number[] {
  return [
    1,
    s.rawMu,
    s.trumpLen,
    s.trumpTopHonors,
    s.sideAces,
    s.sideVoids + 0.5 * s.sideSingletons,
    s.frischCount,
  ];
}

function suitDefFeatures(s: HandSample): number[] {
  return [
    1,
    s.rawMu,
    s.declarerBid,
    s.impliedRemainingPool,
    s.trumpLen,
    s.sideAces,
    s.sideVoids,
    s.posAfterDeclarer,
    s.posBeforeDeclarer,
    s.isUpPredicted,
    s.unbidOthers,
  ];
}

function ntFeatures(s: HandSample): number[] {
  return [1, s.rawMu, s.isDeclarer, s.impliedRemainingPool, s.totalAces];
}

function zeroFeatures(s: HandSample): number[] {
  return [
    1,
    s.zeroDanger,
    s.isUpPredicted,
    s.isOpeningLeader,
    s.highCardCount,
    s.trumpLen,
    s.didBidZero,
  ];
}

function fitCategoryWithCV(
  samples: HandSample[],
  featFn: (s: HandSample) => number[],
  lambda: number,
  label: string,
) {
  const n = samples.length;
  const X = samples.map(featFn);
  const y = samples.map((s) => s.actualTricks);

  let mseV23 = 0;
  let mseV27 = 0;
  const oofMu = new Array<number>(n).fill(0);
  const oofResSq = new Array<number>(n).fill(0);

  for (let fold = 0; fold < 5; fold++) {
    const trX: number[][] = [];
    const trY: number[] = [];
    const vaIdx: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 5 === fold) vaIdx.push(i);
      else {
        trX.push(X[i]);
        trY.push(y[i]);
      }
    }
    const wFold = fitRidge(trX, trY, lambda);
    for (const i of vaIdx) {
      const pred = clamp(dot(wFold, X[i]), 0, 13);
      const err27 = y[i] - pred;
      const err23 = y[i] - samples[i].v23Mu;
      mseV27 += err27 * err27;
      mseV23 += err23 * err23;
      oofMu[i] = pred;
      oofResSq[i] = err27 * err27;
    }
  }
  mseV23 /= n;
  mseV27 /= n;

  // Constant vs linear heteroscedastic variance check via 5-fold Gaussian NLL
  let nllConst = 0;
  let nllHet = 0;
  for (let fold = 0; fold < 5; fold++) {
    let sumSq = 0;
    let cnt = 0;
    const trX: number[][] = [];
    const trY: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 5 !== fold) {
        sumSq += oofResSq[i];
        cnt++;
        trX.push([1, oofMu[i]]);
        trY.push(oofResSq[i]);
      }
    }
    const vConst = clamp(sumSq / cnt, 0.55, 5.5);
    const vFit = fitRidge(trX, trY, 5.0);
    for (let i = 0; i < n; i++) {
      if (i % 5 === fold) {
        const vHet = clamp(vFit[0] + vFit[1] * oofMu[i], 0.55, 5.5);
        nllConst += 0.5 * (Math.log(vConst) + oofResSq[i] / vConst);
        nllHet += 0.5 * (Math.log(vHet) + oofResSq[i] / vHet);
      }
    }
  }
  nllConst /= n;
  nllHet /= n;

  const fullW = fitRidge(X, y, lambda);
  const meanResSq = oofResSq.reduce((a, b) => a + b, 0) / n;
  let varV0 = clamp(meanResSq, 0.55, 5.5);
  let varV1 = 0;
  if (nllHet < nllConst - 0.002) {
    const fullVarFit = fitRidge(
      oofMu.map((m) => [1, m]),
      oofResSq,
      5.0,
    );
    varV0 = fullVarFit[0];
    varV1 = fullVarFit[1];
  }

  console.log(
    `[Fit ${label}] n=${n} CV_MSE: v23=${mseV23.toFixed(4)} -> v27=${mseV27.toFixed(4)} (${(((mseV27 - mseV23) / mseV23) * 100).toFixed(1)}%) | varNLL const=${nllConst.toFixed(4)} het=${nllHet.toFixed(4)} -> v0=${varV0.toFixed(4)} v1=${varV1.toFixed(4)}`,
  );

  return {
    n,
    lambda,
    weights: fullW,
    varV0,
    varV1,
    cvMseV23: mseV23,
    cvMseV27: mseV27,
    cvNllConst: nllConst,
    cvNllHet: nllHet,
  };
}

function fitZeroWithCV(samples: HandSample[], lambda: number) {
  const n = samples.length;
  const X = samples.map(zeroFeatures);
  const y = samples.map((s) => (s.actualTricks === 0 ? 1 : 0));

  let brierAllV23 = 0;
  let brierAllV27 = 0;
  let brierZeroV23 = 0;
  let brierZeroV27 = 0;
  let zeroBidCount = 0;

  for (let fold = 0; fold < 5; fold++) {
    const trX: number[][] = [];
    const trY: number[] = [];
    const vaIdx: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 5 === fold) vaIdx.push(i);
      else {
        trX.push(X[i]);
        trY.push(y[i]);
      }
    }
    const wFold = fitLogisticIRLS(trX, trY, lambda);
    wFold[6] = clamp(wFold[6], 0, 1.4);
    for (const i of vaIdx) {
      const p27 = clamp(sigmoid(dot(wFold, X[i])), 0.01, 0.95);
      const p23 = samples[i].v23PZero;
      const e27 = (p27 - y[i]) * (p27 - y[i]);
      const e23 = (p23 - y[i]) * (p23 - y[i]);
      brierAllV27 += e27;
      brierAllV23 += e23;
      if (samples[i].didBidZero === 1) {
        zeroBidCount++;
        brierZeroV27 += e27;
        brierZeroV23 += e23;
      }
    }
  }

  brierAllV23 /= n;
  brierAllV27 /= n;
  if (zeroBidCount > 0) {
    brierZeroV23 /= zeroBidCount;
    brierZeroV27 /= zeroBidCount;
  }

  const fullW = fitLogisticIRLS(X, y, lambda);
  const rawDidBidZeroW = fullW[6];
  fullW[6] = clamp(fullW[6], 0, 1.4);

  console.log(
    `[Fit pZero] n=${n} zeros=${y.reduce((a, b) => a + b, 0)} didBidZero=${zeroBidCount} | CV_Brier(all): v23=${brierAllV23.toFixed(4)} -> v27=${brierAllV27.toFixed(4)} | CV_Brier(bid=0): v23=${brierZeroV23.toFixed(4)} -> v27=${brierZeroV27.toFixed(4)} | didBidZeroW=${rawDidBidZeroW.toFixed(4)} (clamped ${fullW[6].toFixed(4)})`,
  );

  return {
    n,
    zeros: y.reduce((a, b) => a + b, 0),
    didBidZeroCount: zeroBidCount,
    lambda,
    weights: fullW,
    rawDidBidZeroWeight: rawDidBidZeroW,
    cvBrierAllV23: brierAllV23,
    cvBrierAllV27: brierAllV27,
    cvBrierZeroBidV23: brierZeroV23,
    cvBrierZeroBidV27: brierZeroV27,
  };
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv[0] === '--worker-collect') {
    const [, roundsStr, seedStr, outFile, modelId] = argv;
    const rounds = Number(roundsStr);
    const seed = Number(seedStr);
    const effectiveModelId = modelId ?? 'v26-gibbs-mcmc-64w';
    const t0 = Date.now();
    const samples = collectSamples(rounds, seed, effectiveModelId);
    mkdirSync(dirname(resolve(outFile)), { recursive: true });
    writeFileSync(resolve(outFile), JSON.stringify(samples), 'utf-8');
    console.log(
      `[Collect ${effectiveModelId}] rounds=${rounds} seed=${seed} samples=${samples.length} -> ${outFile} (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
    );
    return;
  }

  if (argv[0] === '--fit') {
    const outPath = resolve(argv[1]);
    const inFiles = argv.slice(2);
    const all: HandSample[] = [];
    for (const f of inFiles) {
      const parsed = JSON.parse(readFileSync(resolve(f), 'utf-8')) as HandSample[];
      all.push(...parsed);
    }
    console.log(`[Fit] Loaded ${all.length} total hands from ${inFiles.length} files.`);

    const suitDecl = all.filter((s) => s.category === 'suitDecl');
    const suitDef = all.filter((s) => s.category === 'suitDef');
    const nt = all.filter((s) => s.category === 'nt');

    const fitDecl = fitCategoryWithCV(suitDecl, suitDeclFeatures, 10.0, 'suitDecl');
    const fitDef = fitCategoryWithCV(suitDef, suitDefFeatures, 10.0, 'suitDef');
    const fitNt =
      nt.length >= 10
        ? fitCategoryWithCV(nt, ntFeatures, 15.0, 'nt')
        : (() => {
            console.log(
              `[Fit nt] n=${nt.length} (<10, keeping v23 fallback: mu=0.6164*rawMu+1.5785, var=5.3382)`,
            );
            return {
              n: nt.length,
              lambda: 15.0,
              weights: [1.5785, 0.6164, 0, 0, 0],
              varV0: 5.3382,
              varV1: 0,
              cvMseV23: 0,
              cvMseV27: 0,
              cvNllConst: 0,
              cvNllHet: 0,
            };
          })();
    const fitZero = fitZeroWithCV(all, 5.0);

    const report = {
      generatedAt: new Date().toISOString(),
      sourceModel: 'v26-gibbs-mcmc-64w',
      totalHands: all.length,
      suitDecl: fitDecl,
      suitDef: fitDef,
      nt: fitNt,
      logitZero: fitZero,
    };

    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`[Fit] Saved ${outPath}`);
    return;
  }

  throw new Error(
    'Usage: --worker-collect <rounds> <baseSeed> <outFile> | --fit <outJson> <inFile...>',
  );
}

main();
