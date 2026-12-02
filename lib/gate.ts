// Token Radar v3 — the gate's own checks, run before anything is written (lib/gate.ts).
//
// These mirror the sealed scorer's board rows, so a board that fails here
// is refused with one clear message instead of a silent zero on the
// leaderboard. The checks are the gate's limits, not the model's opinions:
// row count, watchlist coverage, ranks 1..N, implied values that do not
// rise with rank and are not all the same, and farm steps of 3 to 12
// strings of 20 to 600 characters.

import type { Snapshot } from './snapshot.ts';
import type { BoardRow } from './board.ts';

/** Why a board is not one the gate will take, or null. */
export function checkBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside the gate's 100 to 4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const slug of slugs) if (!known.has(slug)) return `the board names ${slug}, which the snapshot does not list`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.impliedUsd > board[i - 1]!.impliedUsd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.impliedUsd === board[board.length - 1]!.impliedUsd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.impliedUsd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.impliedUsd) || r.impliedUsd <= 0 || r.impliedUsd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.impliedUsd}`;
    }
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has no name`;
    if (r.farmSteps.length < 3 || r.farmSteps.length > 12) return `${r.slug} has ${r.farmSteps.length} farm steps`;
    for (const s of r.farmSteps) {
      if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
    }
  }
  return null;
}
