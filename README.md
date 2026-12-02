# Token Radar v3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/alvian24kei/token-radar-v3/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/alvian24kei/token-radar-v3/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun competition `token-radar-01` ($1,325, ten paid places). One program
reads a sealed snapshot of 758 DefiLlama protocols and writes a ranked board of the pre-token protocols
worth farming next, with a concrete farm plan and a costed verdict for each — plus a static dashboard
that shows the board, the model behind it, and a sandbox to test what the ranking depends on.

This is a genuine revision of the v2 entry (repo `alvian24kei/token-radar-v2`, dev rank 595 of 24,339,
judge 944,591). The v2 model priced every protocol with one least-squares fit and a fixed ±30% growth
clip; its held-out walk-forward median error was 84.8% (factor ×2.78), five-fold mean ×3.60 — and its
own noise control (the same fit with a hash-derived random feature) gave ×2.81, within noise of the
real model. The v3 model below is built to earn its keep against that control.

## The model (radar-4)

Implied value is fitted from the snapshot's own figures, never from a hand-kept list of names. The
program tries eight value candidates and three launch-odds candidates, scores each by the same two
held-out tests, and keeps the winner:

```
value:  ln(market cap) = a + b·ln(TVL) + c·(growth/100) + d·ln(1 + age/365) [+ extras]
odds:   launch odds from a logistic fit (age, size and category tried)
implied = round(exp(fitted value) × launch odds)
```

- **Robust fit, not least squares** — the candidates include Huber's robust loss (iteratively
  reweighted least squares) beside plain least squares. Market-cap multiples are heavy-tailed, and
  one protocol's spike bends a least-squares line for everyone; the robust fit stops the loudest
  outliers from setting the slope every other protocol is priced on.
- **The growth clip is fitted, not fixed** — the winsor band is a candidate (15, 30 or 60) and the
  held-out tests pick it, because a one-week change is the noisiest input the model has.
- **Extra terms tried on evidence** — the size of a growth spike whatever its sign, curvature in
  age, and category-bucket intercepts are each tried as a candidate and kept only if they win the
  held-out tests. v2 dropped category intercepts under least squares; the robust fit may or may
  not want them, and the tests decide.
- **Launch odds with more than age** — age alone, age plus size, and age plus size plus category
  are tried and picked by log-loss, because the odds were the weaker half of v2's model.
- **Selection is shown, not hidden** — the dashboard's Model & checks tab lists every candidate
  with its walk-forward and five-fold errors, the flat peer multiple beside them, and the noise
  control (the winner's features plus one hash-derived random feature). The winner was picked on
  these same tests, so its reported error is a selection score, not a pristine holdout, and the
  table says so.

The fitted coefficients and the held-out numbers are produced at run time and printed by the run;
see the dashboard's Model & checks tab for the numbers on this snapshot.

The board ranks only genuine pre-token protocols: the watchlist's own exclusion rule (no wrapped,
staked or bridged product, no exchange, no versioned pool) applied to every row. All 40 watchlist
protocols are covered, plus 158 more genuine pre-token protocols — 198 rows on this snapshot.
Live-token protocols are set aside with their market caps shown.

## Farm plans

Every row carries a 7-step plan derived from the protocol's own record (category, chains, TVL, age):
a fresh wallet, the category's one action with its capital and gas, a weekly qualifying action, a hold
window, a points check, a safe claim step, and a costed verdict as the last step. Gas is priced by
chain tier — Ethereum mainnet costs an order of magnitude more than a rollup, and Solana costs
almost nothing — and the verdict states the implied value per $1 of farming capital, so rows can be
compared on what a dollar of farming buys. The detail view also carries a sandbox: move the 7d
growth and watch the fitted value move.

## How to run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json
```

Writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`.
Deterministic: no clock, no randomness — two runs write identical bytes.

## Screenshots

The three screenshots are rendered from `dashboard/` before the run, in headless Chrome, one per
view: the board (`1-board.png`), a protocol's detail view (`2-detail.png`) and a filtered view
(`3-filtered.png`). Render at 1440×900, then compress each to about 300 KB (never over 512 KB):
three images at the cap exceed the dossier's 1.5 MiB. The program refuses to write an entry with
fewer than three screenshots, a screenshot that is not a whole PNG or JPEG, or one past its cap.

## Licence

MIT — see `LICENSE`.
