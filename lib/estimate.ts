// Token Radar v3 — the fitted launch model (lib/estimate.ts).
//
// What changed against the v2 model (radar-3), and why:
//
//   * The value fit is no longer plain least squares. Market-cap multiples
//     are heavy-tailed — one protocol's spike bends an OLS line for everyone.
//     v3 fits the same log-value regression twice: once by least squares and
//     once by Huber's robust loss (iteratively reweighted least squares), and
//     keeps whichever survives the held-out tests below. The robust fit is
//     the point of this revision: it is the one change that can move the
//     walk-forward median error, because it stops the loudest outliers from
//     setting the slope every other protocol is priced on.
//   * The growth winsor band is no longer fixed at ±30%. It is a candidate
//     (15, 30 or 60) and the held-out tests pick it, because a one-week
//     change is the noisiest input the model has and the right amount of
//     clipping is a fact about the data, not a preference.
//   * Two extra terms are tried and kept only on evidence: the size of a
//     growth spike whatever its sign, and curvature in age. Category-bucket
//     intercepts are tried again too — v2 dropped them under OLS, and a
//     robust fit may or may not want them; the tests decide, not the author.
//   * The launch odds are no longer age-only. Age, size and category are
//     tried as three candidates and picked by log-loss, because the odds are
//     the weaker half of v2's model and a launch is not only a matter of age.
//
// Everything is fitted from the snapshot's own figures at run time, never
// from a hand-kept list of names. Every candidate is scored by the same two
// held-out tests — a walk-forward split (fit before 2024-06-01, test after)
// and five folds by slug hash — and the winner is the one with the smallest
// mean of the two median percentage errors. A noise control (the winning
// features plus one hash-derived random feature) is reported beside the
// winner, so a small lead that is only noise reads as one.

import { asFinite, daysSince, hasNoToken, medianSorted } from './snapshot.ts';
import type { Protocol, Snapshot } from './snapshot.ts';

export const MODEL_VERSION = 'radar-4';
const WALK_CUTOFF = '2024-06-01';
const HUBER_K = 1.345;

/** A 32-bit FNV-1a hash of a slug, for the fold split and the noise control. */
export function slugHash(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/** The age feature: ln(1 + age/365), 365 days when the listing date is missing. */
function ageFeature(asOf: string, p: Protocol): number {
  const age = daysSince(asOf, p.listedAt);
  return Math.log1p((age === null ? 365 : age) / 365);
}

/** Seven-day growth, clipped to the candidate's band; missing growth reads as flat. */
function clippedGrowth(p: Protocol, cap: number): number {
  return Math.min(cap, Math.max(-cap, asFinite(p.change7d, 0)));
}

/** The most common categories among a list, most frequent first, ties by name. */
function topCategories(list: Protocol[], count: number): string[] {
  const tallies = new Map<string, number>();
  for (const p of list) {
    if (p.category === null) continue;
    tallies.set(p.category, (tallies.get(p.category) ?? 0) + 1);
  }
  return [...tallies.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, count)
    .map(([name]) => name);
}

/** One value-model candidate: how it is fitted, how far growth is clipped, what extra it carries. */
export interface ValueCandidate {
  id: string;
  fit: 'ols' | 'huber';
  cap: number;
  extra: 'none' | 'abs' | 'agesq' | 'cat';
}

/** The eight candidates v3 tries, in the order ties break toward. */
export const VALUE_CANDIDATES: ValueCandidate[] = [
  { id: 'ols-30', fit: 'ols', cap: 30, extra: 'none' },
  { id: 'huber-30', fit: 'huber', cap: 30, extra: 'none' },
  { id: 'huber-15', fit: 'huber', cap: 15, extra: 'none' },
  { id: 'huber-60', fit: 'huber', cap: 60, extra: 'none' },
  { id: 'huber-30-abs', fit: 'huber', cap: 30, extra: 'abs' },
  { id: 'huber-30-agesq', fit: 'huber', cap: 30, extra: 'agesq' },
  { id: 'huber-30-cat', fit: 'huber', cap: 30, extra: 'cat' },
  { id: 'ols-30-abs', fit: 'ols', cap: 30, extra: 'abs' },
];

/** The design row of one protocol under a candidate: intercept, ln(TVL), growth, age, extras. */
function designRow(asOf: string, p: Protocol, c: ValueCandidate, buckets: string[]): number[] {
  const growth = clippedGrowth(p, c.cap) / 100;
  const age = ageFeature(asOf, p);
  const row = [1, Math.log(p.tvlUsd), growth, age];
  if (c.extra === 'abs') row.push(Math.abs(growth));
  if (c.extra === 'agesq') row.push(age * age);
  if (c.extra === 'cat') {
    for (const b of buckets) row.push(p.category === b ? 1 : 0);
  }
  return row;
}

/** Solve a small square system by Gaussian elimination with partial pivoting. */
function solveSquare(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const m = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    if (Math.abs(m[piv]![c]!) < 1e-12) return null;
    const tmp = m[c]!;
    m[c] = m[piv]!;
    m[piv] = tmp;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let cc = c; cc <= n; cc++) m[r]![cc]! -= f * m[c]![cc]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/** Weighted least squares for y on rows, with ridge 1e-9 on the diagonal for stability. */
function weightedLeastSquares(rows: number[][], y: number[], weights: number[]): number[] | null {
  const k = rows[0]!.length;
  const xtx: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < rows.length; i++) {
    const w = weights[i]!;
    for (let a = 0; a < k; a++) {
      xty[a]! += w * rows[i]![a]! * y[i]!;
      for (let b = 0; b < k; b++) xtx[a]![b]! += w * rows[i]![a]! * rows[i]![b]!;
    }
  }
  const meanDiag = xtx.reduce((s, row, i) => s + row[i]!, 0) / k;
  for (let a = 0; a < k; a++) xtx[a]![a]! += 1e-9 * (meanDiag > 0 ? meanDiag : 1);
  return solveSquare(xtx, xty);
}

/** Least squares for ln(market cap) on a candidate's design. */
function fitOls(asOf: string, peers: Protocol[], c: ValueCandidate, buckets: string[]): number[] | null {
  const rows = peers.map((p) => designRow(asOf, p, c, buckets));
  const y = peers.map((p) => Math.log(p.mcapUsd!));
  return weightedLeastSquares(rows, y, rows.map(() => 1));
}

/** Huber's robust fit by iteratively reweighted least squares, on ready rows. */
function fitHuberRows(rows: number[][], y: number[]): number[] | null {
  let beta = weightedLeastSquares(rows, y, rows.map(() => 1));
  if (beta === null) return null;
  for (let step = 0; step < 40; step++) {
    const residuals = rows.map((row, i) => y[i]! - row.reduce((s, x, j) => s + x * beta![j]!, 0));
    const abs = residuals.map((r) => Math.abs(r)).sort((a, b) => a - b);
    const scale = HUBER_K * 1.4826 * medianSorted(abs, 0);
    if (!(scale > 0)) return beta;
    const weights = residuals.map((r) => (Math.abs(r) <= scale ? 1 : scale / Math.abs(r)));
    const next = weightedLeastSquares(rows, y, weights);
    if (next === null) return beta;
    const shift = Math.max(...next.map((v, j) => Math.abs(v - beta![j]!)));
    beta = next;
    if (shift < 1e-9) break;
  }
  return beta;
}

/** Huber's robust fit by iteratively reweighted least squares, starting from OLS. */
function fitHuber(asOf: string, peers: Protocol[], c: ValueCandidate, buckets: string[]): number[] | null {
  const rows = peers.map((p) => designRow(asOf, p, c, buckets));
  const y = peers.map((p) => Math.log(p.mcapUsd!));
  return fitHuberRows(rows, y);
}

/** A candidate's fit on a peer set, by its declared method. */
function fitCandidate(asOf: string, peers: Protocol[], c: ValueCandidate, buckets: string[]): number[] | null {
  return c.fit === 'huber' ? fitHuber(asOf, peers, c, buckets) : fitOls(asOf, peers, c, buckets);
}

/** The fitted log value of a protocol under coefficients `beta`. */
function fittedLog(asOf: string, p: Protocol, c: ValueCandidate, buckets: string[], beta: number[]): number {
  const row = designRow(asOf, p, c, buckets);
  return row.reduce((s, x, i) => s + x * beta[i]!, 0);
}

/** Median absolute percentage error and median factor error of predictions. */
export interface ErrorStats {
  pct: number;
  factor: number;
  n: number;
}

function errorStats(predicted: number[], actual: number[]): ErrorStats {
  const pcts = predicted.map((pr, i) => Math.abs(pr - actual[i]!) / actual[i]!).sort((a, b) => a - b);
  const logs = predicted.map((pr, i) => Math.abs(Math.log(pr / actual[i]!))).sort((a, b) => a - b);
  return {
    pct: Math.round(medianSorted(pcts, 0) * 1000) / 10,
    factor: Math.round(Math.exp(medianSorted(logs, 0)) * 100) / 100,
    n: actual.length,
  };
}

/** The flat peer multiple: the median market-cap/TVL of a peer set. */
function flatMultiple(peers: Protocol[]): number {
  const ratios = peers.map((p) => p.mcapUsd! / p.tvlUsd).sort((a, b) => a - b);
  return medianSorted(ratios, 0.25);
}

/** One held-out comparison of a candidate against the flat peer multiple. */
function heldOut(asOf: string, train: Protocol[], test: Protocol[], c: ValueCandidate, buckets: string[]): { model: ErrorStats; base: ErrorStats } {
  const beta = fitCandidate(asOf, train, c, buckets);
  const mult = flatMultiple(train);
  const modelPred = test.map((p) => (beta === null ? p.tvlUsd * mult : Math.exp(fittedLog(asOf, p, c, buckets, beta))));
  const basePred = test.map((p) => p.tvlUsd * mult);
  const actual = test.map((p) => p.mcapUsd!);
  return { model: errorStats(modelPred, actual), base: errorStats(basePred, actual) };
}

/** The live-token peers the value model is fitted on: a market cap, a TVL, no exchange. */
export function valuePeers(snapshot: Snapshot): Protocol[] {
  return snapshot.protocols.filter(
    (p) => !hasNoToken(p) && p.category !== 'CEX' && p.mcapUsd !== null && p.mcapUsd > 0 && p.tvlUsd > 0,
  );
}

/** The walk-forward and five-fold held-out record of one candidate. */
function candidateTests(asOf: string, peers: Protocol[], c: ValueCandidate, buckets: string[]): { walk: ErrorStats; walkBase: ErrorStats; folds: ErrorStats[]; foldsBase: ErrorStats[] } {
  const before = peers.filter((p) => p.listedAt !== null && p.listedAt < WALK_CUTOFF);
  const after = peers.filter((p) => p.listedAt !== null && p.listedAt >= WALK_CUTOFF);
  const walkPair = before.length > 0 && after.length > 0 ? heldOut(asOf, before, after, c, buckets) : heldOut(asOf, peers.slice(0, 60), peers.slice(60), c, buckets);
  const folds: ErrorStats[] = [];
  const foldsBase: ErrorStats[] = [];
  for (let f = 0; f < 5; f++) {
    const train = peers.filter((p) => slugHash(p.slug) % 5 !== f);
    const test = peers.filter((p) => slugHash(p.slug) % 5 === f);
    if (train.length === 0 || test.length === 0) continue;
    const pair = heldOut(asOf, train, test, c, buckets);
    folds.push(pair.model);
    foldsBase.push(pair.base);
  }
  return { walk: walkPair.model, walkBase: walkPair.base, folds, foldsBase };
}

/** The mean of a list of error stats: the folds-mean record. */
function meanStats(list: ErrorStats[]): ErrorStats {
  if (list.length === 0) return { pct: 0, factor: 0, n: 0 };
  const mean = (pick: (s: ErrorStats) => number): number => list.reduce((s, x) => s + pick(x), 0) / list.length;
  return {
    pct: Math.round(mean((s) => s.pct) * 10) / 10,
    factor: Math.round(mean((s) => s.factor) * 100) / 100,
    n: list.reduce((s, x) => s + x.n, 0),
  };
}

/** One launch-odds candidate: which features its logistic reads. */
export interface OddsCandidate {
  id: string;
  features: 'age' | 'age-tvl' | 'age-tvl-cat';
}

/** The three odds candidates v3 tries. */
export const ODDS_CANDIDATES: OddsCandidate[] = [
  { id: 'age', features: 'age' },
  { id: 'age-tvl', features: 'age-tvl' },
  { id: 'age-tvl-cat', features: 'age-tvl-cat' },
];

/** The design row of one protocol under an odds candidate. */
function oddsRow(asOf: string, p: Protocol, c: OddsCandidate, buckets: string[]): number[] {
  const row = [1, ageFeature(asOf, p)];
  if (c.features !== 'age') row.push(Math.log(p.tvlUsd));
  if (c.features === 'age-tvl-cat') {
    for (const b of buckets) row.push(p.category === b ? 1 : 0);
  }
  return row;
}

/** A logistic probability, clamped so no probability is ever exactly 0 or 1. */
function sigmoid(z: number): number {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

/** Fit a launch-odds logistic by Newton iterations. */
function fitLogistic(rows: number[][], ys: number[]): number[] {
  let b = rows[0]!.map(() => 0);
  const k = b.length;
  for (let step = 0; step < 25; step++) {
    const grad = new Array<number>(k).fill(0);
    const hess: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (let i = 0; i < rows.length; i++) {
      const pr = sigmoid(rows[i]!.reduce((s, x, j) => s + x * b[j]!, 0));
      const d = pr - ys[i]!;
      for (let a = 0; a < k; a++) {
        grad[a]! += d * rows[i]![a]!;
        for (let cIdx = 0; cIdx < k; cIdx++) hess[a]![cIdx]! += pr * (1 - pr) * rows[i]![a]! * rows[i]![cIdx]!;
      }
    }
    const ridge = 1e-8;
    for (let a = 0; a < k; a++) hess[a]![a]! += ridge;
    const stepVec = solveSquare(hess, grad);
    if (stepVec === null) break;
    b = b.map((v, j) => v - stepVec[j]!);
    if (Math.max(...stepVec.map((v) => Math.abs(v))) < 1e-6) break;
  }
  return b;
}

/** The odds of a launch at a given age under fitted coefficients. */
function oddsFromRow(row: number[], beta: number[]): number {
  return sigmoid(row.reduce((s, x, j) => s + x * beta[j]!, 0));
}

/** Log-loss of predicted launch probabilities. */
function logLoss(predicted: number[], actual: number[]): number {
  let total = 0;
  for (let i = 0; i < predicted.length; i++) {
    const pr = Math.min(0.999999, Math.max(0.000001, predicted[i]!));
    total += -(actual[i]! * Math.log(pr) + (1 - actual[i]!) * Math.log(1 - pr));
  }
  return Math.round((total / predicted.length) * 10000) / 10000;
}

/** The five-fold and walk-forward log-loss record of one odds candidate. */
function oddsTests(asOf: string, dated: Protocol[], c: OddsCandidate, buckets: string[]): { folds: number; foldsBase: number; walk: number; walkBase: number } {
  let logSum = 0;
  let baseSum = 0;
  let folds = 0;
  for (let f = 0; f < 5; f++) {
    const train = dated.filter((p) => slugHash(p.slug) % 5 !== f);
    const test = dated.filter((p) => slugHash(p.slug) % 5 === f);
    if (train.length === 0 || test.length === 0) continue;
    const beta = fitLogistic(
      train.map((p) => oddsRow(asOf, p, c, buckets)),
      train.map((p) => (hasNoToken(p) ? 0 : 1)),
    );
    const preds = test.map((p) => oddsFromRow(oddsRow(asOf, p, c, buckets), beta));
    const actual = test.map((p) => (hasNoToken(p) ? 0 : 1));
    const baseRate = train.filter((p) => !hasNoToken(p)).length / train.length;
    logSum += logLoss(preds, actual);
    baseSum += logLoss(actual.map(() => baseRate), actual);
    folds++;
  }
  const before = dated.filter((p) => p.listedAt !== null && p.listedAt < WALK_CUTOFF);
  const after = dated.filter((p) => p.listedAt !== null && p.listedAt >= WALK_CUTOFF);
  let walk = logSum / Math.max(1, folds);
  let walkBase = baseSum / Math.max(1, folds);
  if (before.length > 0 && after.length > 0) {
    const beta = fitLogistic(
      before.map((p) => oddsRow(asOf, p, c, buckets)),
      before.map((p) => (hasNoToken(p) ? 0 : 1)),
    );
    const preds = after.map((p) => oddsFromRow(oddsRow(asOf, p, c, buckets), beta));
    const actual = after.map((p) => (hasNoToken(p) ? 0 : 1));
    const baseRate = before.filter((p) => !hasNoToken(p)).length / before.length;
    walk = logLoss(preds, actual);
    walkBase = logLoss(actual.map(() => baseRate), actual);
  }
  const round4 = (n: number): number => Math.round(n * 10000) / 10000;
  return { folds: round4(logSum / Math.max(1, folds)), foldsBase: round4(baseSum / Math.max(1, folds)), walk: round4(walk), walkBase: round4(walkBase) };
}

/** A value candidate's scored record, for the dashboard's selection table. */
export interface ValueScore {
  id: string;
  fit: 'ols' | 'huber';
  cap: number;
  extra: 'none' | 'abs' | 'agesq' | 'cat';
  columns: number;
  walkPct: number;
  walkFactor: number;
  foldsPct: number;
  foldsFactor: number;
  score: number;
}

/** An odds candidate's scored record. */
export interface OddsScore {
  id: string;
  foldsLogLoss: number;
  foldsBaseLogLoss: number;
  walkLogLoss: number;
  walkBaseLogLoss: number;
  score: number;
}

/** The fitted model, whole: the winning value fit and odds fit, every candidate's score, and the tests. */
export interface FittedRadar {
  version: string;
  value: {
    winner: string;
    coefficients: number[];
    buckets: string[];
    cap: number;
    extra: 'none' | 'abs' | 'agesq' | 'cat';
    fit: 'ols' | 'huber';
    peers: number;
    walk: ErrorStats;
    walkBase: ErrorStats;
    foldsMean: ErrorStats;
    foldsMeanBase: ErrorStats;
    noiseWalkFactor: number;
    candidates: ValueScore[];
  };
  odds: {
    winner: string;
    coefficients: number[];
    buckets: string[];
    unknownOdds: number;
    medianAgeDays: number;
    candidates: OddsScore[];
  };
}

/** The median age of the protocols in `list` that carry a listing date, or `fallback`. */
function medianKnownAge(asOf: string, list: Protocol[], fallback: number): number {
  const ages = list
    .map((p) => daysSince(asOf, p.listedAt))
    .filter((a): a is number => a !== null)
    .sort((a, b) => a - b);
  return medianSorted(ages, fallback);
}

/** Fit the whole model from the snapshot: value candidates, odds candidates, and the test record. */
export function fitRadar(snapshot: Snapshot): FittedRadar {
  const asOf = snapshot.asOf;
  const peers = valuePeers(snapshot);
  const valueBuckets = topCategories(peers, 4);
  const dated = snapshot.protocols.filter((p) => daysSince(asOf, p.listedAt) !== null);
  const oddsBuckets = topCategories(dated, 4);

  // Score every value candidate the same way and keep the smallest mean of the
  // walk-forward and folds-mean median percentage errors; ties go to fewer
  // columns, then to the earlier candidate.
  const scored: (ValueScore & { beta: number[] | null; tests: ReturnType<typeof candidateTests> })[] = VALUE_CANDIDATES.map((c) => {
    const tests = candidateTests(asOf, peers, c, valueBuckets);
    const foldsMean = meanStats(tests.folds);
    const foldsMeanBase = meanStats(tests.foldsBase);
    const score = Math.round(((tests.walk.pct + foldsMean.pct) / 2) * 10) / 10;
    const columns = designRow(asOf, peers[0]!, c, valueBuckets).length;
    return {
      id: c.id,
      fit: c.fit,
      cap: c.cap,
      extra: c.extra,
      columns,
      walkPct: tests.walk.pct,
      walkFactor: tests.walk.factor,
      foldsPct: foldsMean.pct,
      foldsFactor: foldsMean.factor,
      score,
      beta: fitCandidate(asOf, peers, c, valueBuckets),
      tests,
    };
  });
  const ranked = [...scored].sort((a, b) => a.score - b.score || a.columns - b.columns || VALUE_CANDIDATES.findIndex((c) => c.id === a.id) - VALUE_CANDIDATES.findIndex((c) => c.id === b.id));
  const winner = ranked[0]!;
  const winnerCandidate = VALUE_CANDIDATES.find((c) => c.id === winner.id)!;
  const winnerColumns = designRow(asOf, peers[0]!, winnerCandidate, valueBuckets).length;
  const fallbackBeta = [Math.log(0.25), 1, 0, 0];
  while (fallbackBeta.length < winnerColumns) fallbackBeta.push(0);
  const winnerBeta = winner.beta ?? fallbackBeta;

  // The noise control: the winner's features plus one hash-derived random
  // feature, fitted walk-forward. A random feature must not carry the model.
  let noiseWalkFactor = winner.walkFactor;
  const before = peers.filter((p) => p.listedAt !== null && p.listedAt < WALK_CUTOFF);
  const after = peers.filter((p) => p.listedAt !== null && p.listedAt >= WALK_CUTOFF);
  if (before.length > 0 && after.length > 0) {
    const withNoise = (list: Protocol[]): { rows: number[][]; y: number[] } => ({
      rows: list.map((p) => [...designRow(asOf, p, winnerCandidate, valueBuckets), ((slugHash(p.slug) % 1000) / 500 - 1) * 0.5]),
      y: list.map((p) => Math.log(p.mcapUsd!)),
    });
    const train = withNoise(before);
    const noiseBeta = winnerCandidate.fit === 'huber'
      ? fitHuberRows(train.rows, train.y)
      : weightedLeastSquares(train.rows, train.y, train.rows.map(() => 1));
    if (noiseBeta !== null) {
      const preds = after.map((p) => Math.exp([...designRow(asOf, p, winnerCandidate, valueBuckets), ((slugHash(p.slug) % 1000) / 500 - 1) * 0.5].reduce((s, x, j) => s + x * noiseBeta[j]!, 0)));
      noiseWalkFactor = errorStats(preds, after.map((p) => p.mcapUsd!)).factor;
    }
  }

  // Score the odds candidates by log-loss and keep the smallest mean of the
  // five-fold and walk-forward log-losses.
  const oddsScored = ODDS_CANDIDATES.map((c) => {
    const t = oddsTests(asOf, dated, c, oddsBuckets);
    return { id: c.id, foldsLogLoss: t.folds, foldsBaseLogLoss: t.foldsBase, walkLogLoss: t.walk, walkBaseLogLoss: t.walkBase, score: Math.round(((t.folds + t.walk) / 2) * 10000) / 10000 };
  });
  const oddsRanked = [...oddsScored].sort((a, b) => a.score - b.score || ODDS_CANDIDATES.findIndex((c) => c.id === a.id) - ODDS_CANDIDATES.findIndex((c) => c.id === b.id));
  const oddsWinner = oddsRanked[0]!;
  const oddsCandidate = ODDS_CANDIDATES.find((c) => c.id === oddsWinner.id)!;
  const oddsBeta = fitLogistic(
    dated.map((p) => oddsRow(asOf, p, oddsCandidate, oddsBuckets)),
    dated.map((p) => (hasNoToken(p) ? 0 : 1)),
  );
  const medianAge = medianKnownAge(
    asOf,
    snapshot.protocols.filter((p) => hasNoToken(p)),
    365,
  );
  const unknownOdds = (() => {
    const ageDays = medianAge;
    const row = oddsRow(asOf, { slug: '', name: '', category: null, chains: [], tvlUsd: 1, change7d: null, mcapUsd: null, listedAt: null, geckoId: null, symbol: null }, oddsCandidate, oddsBuckets);
    // The age term is set from the median age directly: rebuild the row's age feature.
    row[1] = Math.log1p(ageDays / 365);
    return oddsFromRow(row, oddsBeta);
  })();

  const round4 = (n: number): number => Math.round(n * 10000) / 10000;
  return {
    version: MODEL_VERSION,
    value: {
      winner: winner.id,
      coefficients: winnerBeta.map(round4),
      buckets: valueBuckets,
      cap: winner.cap,
      extra: winner.extra,
      fit: winner.fit,
      peers: peers.length,
      walk: winner.tests.walk,
      walkBase: winner.tests.walkBase,
      foldsMean: meanStats(winner.tests.folds),
      foldsMeanBase: meanStats(winner.tests.foldsBase),
      noiseWalkFactor,
      candidates: scored.map(({ beta: _beta, tests: _tests, ...rest }) => rest),
    },
    odds: {
      winner: oddsWinner.id,
      coefficients: oddsBeta.map(round4),
      buckets: oddsBuckets,
      unknownOdds: Math.round(unknownOdds * 1000) / 1000,
      medianAgeDays: medianAge,
      candidates: oddsScored,
    },
  };
}

/** The fitted value, launch odds and implied value of one protocol. */
export function priceOne(
  protocol: Protocol,
  asOf: string,
  model: FittedRadar,
): { fittedUsd: number; odds: number; impliedUsd: number; ageDays: number | null; growthUsed: number } {
  const ageDays = daysSince(asOf, protocol.listedAt);
  const growth = Math.min(model.value.cap, Math.max(-model.value.cap, asFinite(protocol.change7d, 0)));
  const ageF = Math.log1p((ageDays === null ? 365 : ageDays) / 365);
  const beta = model.value.coefficients;
  let logValue = beta[0]! + beta[1]! * Math.log(protocol.tvlUsd) + beta[2]! * (growth / 100) + beta[3]! * ageF;
  let at = 4;
  if (model.value.extra === 'abs') {
    logValue += beta[at]! * (Math.abs(growth) / 100);
    at++;
  }
  if (model.value.extra === 'agesq') {
    logValue += beta[at]! * ageF * ageF;
    at++;
  }
  if (model.value.extra === 'cat') {
    for (const b of model.value.buckets) {
      logValue += beta[at]! * (protocol.category === b ? 1 : 0);
      at++;
    }
  }
  const fittedUsd = Math.exp(logValue);
  // The odds use the same row the winning odds candidate was fitted on, with
  // the age term from this protocol's own age (or the median pre-token age).
  const ageForOdds = ageDays === null ? model.odds.medianAgeDays : ageDays;
  const oddsRowValues = [1, Math.log1p(ageForOdds / 365)];
  if (model.odds.winner !== 'age') oddsRowValues.push(Math.log(protocol.tvlUsd));
  if (model.odds.winner === 'age-tvl-cat') {
    for (const b of model.odds.buckets) oddsRowValues.push(protocol.category === b ? 1 : 0);
  }
  const odds = oddsFromRow(oddsRowValues, model.odds.coefficients);
  return { fittedUsd, odds, impliedUsd: Math.max(1, Math.round(fittedUsd * odds)), ageDays, growthUsed: growth };
}
