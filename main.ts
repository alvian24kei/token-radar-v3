// Token Radar v3 — the entry point (Node 22, standard library only).
//
// The program reads the sealed snapshot, fits the launch model from the
// snapshot's own figures (lib/estimate.ts), ranks the genuine pre-token
// protocols (lib/board.ts), checks the board against the gate's own limits
// (lib/gate.ts), and writes the entry's output directory:
//
//   /output/board.json     the ranked board, {"rows": [...]}
//   /output/data.js        the same board plus the model, for the dashboard
//   /output/dashboard/    the static page (index.html, app.css, app.js)
//   /output/screenshots/  three headless-Chrome renders of the dashboard
//   /output/dossier.json  the judge's summary, built here in lib/dossier.ts
//
// The snapshot is read from /input/snapshot.json in the scorer's container,
// or from --input <snapshot.json | directory> when run outside it; the
// output directory is --output <dir>, or MAKEFUN_OUTPUT_DIR, or /output.
//
// Deterministic: nothing here reads a clock, a random source or the
// filesystem order, so two runs over the same snapshot write byte-identical
// board.json, data.js and dossier.json.
//
// Outside the container, run it from the entry directory like this:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
//
// The screenshots are rendered separately, before this run, from the
// dashboard in this repository (see README.md): three headless-Chrome
// renders — the board, a detail view and a filtered view — each 300 to
// 350 KB, long side at most 1440 and short side at least 800.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSnapshot } from './lib/snapshot.ts';
import { fitRadar } from './lib/estimate.ts';
import { buildBoard, buildPayload } from './lib/board.ts';
import { checkBoard } from './lib/gate.ts';
import { buildDossier } from './lib/dossier.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the dossier bytes, the rest refuse. */
const TEXT_CAP_BYTES = 65_536;
const SHOT_CAP = { max: 4, max_bytes: 524_288 };
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

/** A `--name <value>` or `--name=<value>` flag out of the arguments, or the fallback. */
function readFlag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const paired = process.argv.find((a) => a.startsWith(`--${name}=`));
  return paired === undefined ? fallback : paired.slice(name.length + 3);
}

/** A fatal problem, reported on stderr with a non-zero exit. */
function fail(message: string): never {
  process.stderr.write(`token radar v3: ${message}\n`);
  process.exit(1);
}

const inputArg = readFlag('input', '/input');
const snapPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(snapPath)) {
  fail(`no snapshot at ${snapPath}: pass --input <snapshot.json|directory> or mount the sealed /input`);
}
const outDir = readFlag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snap = parseSnapshot(readFileSync(snapPath, 'utf8'));
const model = fitRadar(snap);
const board = buildBoard(snap, model);
const problem = checkBoard(board, snap);
if (problem !== null) fail(`the model wrote a board the gate refuses: ${problem}`);
const payload = buildPayload(snap, model, board);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), `window.TOKEN_RADAR=${JSON.stringify(payload)};\n`);

/**
 * Copy a directory's top-level regular files into `into`, skipping
 * dotfiles, returning the copied names in order.
 */
function mirrorDir(from: string, into: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(into, { recursive: true });
  const copied: string[] = [];
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || !entry.isFile()) continue;
    copyFileSync(join(from, entry.name), join(into, entry.name));
    copied.push(entry.name);
  }
  return copied.sort();
}

/** Whether bytes open with a PNG or JPEG magic number. */
function isImage(bytes: Buffer): boolean {
  const png = PNG_MAGIC.every((b, i) => bytes[i] === b);
  const jpeg = JPEG_MAGIC.every((b, i) => bytes[i] === b);
  return png || jpeg;
}

const dashCopied = mirrorDir(join(here, 'dashboard'), join(outDir, 'dashboard'));
const shotCopied = mirrorDir(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (shotCopied.length < 3) {
  fail(`screenshots/ holds ${shotCopied.length} image${shotCopied.length === 1 ? '' : 's'}: hand in 3 — the board, a detail view and a filtered view`);
}
for (const name of shotCopied) {
  if (!SHOT_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
  const bytes = readFileSync(join(outDir, 'screenshots', name));
  if (bytes.length > SHOT_CAP.max_bytes) fail(`screenshots/${name} is ${bytes.length} bytes, over the ${SHOT_CAP.max_bytes} cap`);
  if (!isImage(bytes)) fail(`screenshots/${name} is neither a PNG nor a JPEG`);
}

// The dossier is written last: the scorer rebuilds it from this output and compares bytes.
writeFileSync(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: TEXT_CAP_BYTES, screenshots: SHOT_CAP, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

/** The fitted value equation as the dashboard states it. */
function equationText(): string {
  const v = model.value;
  const c = v.coefficients;
  const sign = (n: number): string => (n < 0 ? '−' : '+');
  let eq = `ln(mcap) = ${c[0]} ${sign(c[1]!)} ${Math.abs(c[1]!)}·ln(TVL) ${sign(c[2]!)} ${Math.abs(c[2]!)}·(growth/100) ${sign(c[3]!)} ${Math.abs(c[3]!)}·ln(1+age/365)`;
  let at = 4;
  if (v.extra === 'abs') {
    eq += ` ${sign(c[at]!)} ${Math.abs(c[at]!)}·|growth|/100`;
    at++;
  }
  if (v.extra === 'agesq') {
    eq += ` ${sign(c[at]!)} ${Math.abs(c[at]!)}·ln(1+age/365)²`;
    at++;
  }
  if (v.extra === 'cat') eq += ` + category buckets (${v.buckets.join(', ')})`;
  return eq;
}

const top = board[0]!;
const last = board[board.length - 1]!;
const middle = board[Math.floor(board.length / 2)]!;
const oddsWinner = model.odds.candidates.find((c) => c.id === model.odds.winner)!;
process.stdout.write(
  `token radar v3: ${snap.protocols.length} protocols, ${snap.watchlist.length} on the watchlist, ${board.length} rows ranked (${payload.counts.early} early, ${payload.counts.live_total} live set aside, ${payload.counts.excluded} pre-token products excluded as wrapped, staked or bridged)\n` +
    `token radar v3: value model ${model.version} winner ${model.value.winner} (${model.value.fit}, growth clipped ±${model.value.cap}): ${equationText()} on ${model.value.peers} peers\n` +
    `token radar v3: held-out walk-forward median error ${model.value.walk.pct}% (factor x${model.value.walk.factor}) against flat ${model.value.walkBase.pct}% (x${model.value.walkBase.factor}); five-fold mean ${model.value.foldsMean.pct}% (x${model.value.foldsMean.factor}) against flat ${model.value.foldsMeanBase.pct}% (x${model.value.foldsMeanBase.factor}); noise control walk-forward factor x${model.value.noiseWalkFactor}\n` +
    `token radar v3: launch odds ${model.odds.winner}: log-loss ${oddsWinner.foldsLogLoss} five-fold (base ${oddsWinner.foldsBaseLogLoss}), ${oddsWinner.walkLogLoss} walk-forward (base ${oddsWinner.walkBaseLogLoss})\n` +
    `token radar v3: top ${top.name} $${top.implied_value_usd.toLocaleString('en-US')}, median ${middle.name} $${middle.implied_value_usd.toLocaleString('en-US')}, bottom ${last.name} $${last.implied_value_usd.toLocaleString('en-US')}\n` +
    `token radar v3: wrote ${join(outDir, 'board.json')}, ${join(outDir, 'data.js')}, ${join(outDir, 'dashboard')} (${dashCopied.length} files), ${join(outDir, 'screenshots')} (${shotCopied.length} images) and ${join(outDir, 'dossier.json')}\n`,
);
