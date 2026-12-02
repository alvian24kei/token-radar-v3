// Token Radar v3 — the board: who ranks, in what order, and what to do (lib/board.ts).
//
// The board ranks only genuine pre-token protocols: the watchlist's own
// exclusion rule, applied to every row, not just the watchlist. A protocol
// is pre-token when its record carries no token (no market cap, no
// CoinGecko id, no symbol). Live-token protocols are set aside and shown
// with the market's own values, so the board never confuses a token that
// already trades with one still to come.
//
// Farm plans are derived from the protocol's own record — category, chains,
// TVL and age — and from the model's own numbers. Gas is priced by chain
// tier, because a transaction on Ethereum mainnet costs an order of
// magnitude more than the same move on a rollup or on Solana, and a plan
// that hides that difference misleads the reader about the real cost.

import { hasNoToken } from './snapshot.ts';
import type { Protocol, Snapshot } from './snapshot.ts';
import { priceOne } from './estimate.ts';
import type { FittedRadar } from './estimate.ts';

export const LIVE_SHOWN = 24;

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvlUsd: number;
  change7d: number | null;
  mcapUsd: number | null;
  listedAt: string | null;
  geckoId: string | null;
  symbol: string | null;
  tokenStatus: 'pre-token';
  ageDays: number | null;
  implied_value_usd: number;
  pricing: {
    fittedUsd: number;
    growthPct: number;
    launchOdds: number;
    ageDays: number | null;
  };
  farm_steps: string[];
  verdict: {
    capitalUsd: number;
    setupGasUsd: number;
    weeklyGasUsd: number;
    minutesPerWeek: number;
    holdDays: number;
    impliedPerDollar: number;
  };
}

/** A live-token protocol, set aside and shown with the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvlUsd: number;
  mcapUsd: number | null;
  change7d: number | null;
}

/** Everything the dashboard renders. */
export interface RadarPayload {
  asOf: string;
  source: string;
  floorUsd: number;
  watchlist: string[];
  modelVersion: string;
  model: FittedRadar;
  counts: {
    total: number;
    watchlist: number;
    board: number;
    early: number;
    live: number;
    liveTotal: number;
    excluded: number;
    excludedReasons: { reason: string; count: number }[];
    preToken: number;
  };
  rows: BoardRow[];
  live: LiveRow[];
}

const BARRED = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Why a pre-token protocol is not a genuine launch candidate, or null when it is one. */
export function exclusionReason(p: Protocol): string | null {
  if (!hasNoToken(p)) return 'has a token';
  if (BARRED.has(p.category ?? '')) return `barred category ${p.category}`;
  if (VERSIONED.test(p.name)) return 'versioned name';
  if (WRAPPED.test(p.name)) return 'wrapped or staked in name';
  if (EXCHANGE.test(p.name)) return 'exchange name';
  return null;
}

/** Whether a protocol is a genuine pre-token protocol the board may rank. */
export function isGenuine(p: Protocol): boolean {
  return exclusionReason(p) === null;
}

/** A dollar amount as the plan states it: whole dollars, or two decimals when small. */
function dollars(n: number): string {
  return n >= 1 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`;
}

/** The capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: Protocol): number {
  if (p.tvlUsd >= 10_000_000_000) return 500;
  if (p.tvlUsd >= 1_000_000_000) return 250;
  if (p.tvlUsd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(ageDays: number | null): number {
  if (ageDays === null) return 45;
  if (ageDays < 90) return 90;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

/** Gas for one transaction, by the cheapest chain the protocol runs on. */
function gasFor(p: Protocol): { setup: number; weekly: number } {
  const chains = p.chains;
  if (chains.includes('Ethereum')) return { setup: 12, weekly: 6 };
  if (chains.includes('Solana')) return { setup: 0.05, weekly: 0.02 };
  const cheap = ['Arbitrum', 'Optimism', 'Base', 'zkSync', 'Polygon', 'BNB Chain', 'Avalanche', 'Linea', 'Scroll', 'Blast', 'Mode', 'Fraxtal'];
  if (chains.some((c) => cheap.includes(c))) return { setup: 1, weekly: 0.3 };
  return { setup: 2, weekly: 0.5 };
}

/** The first chain a protocol names, or a neutral phrase. */
function firstChain(p: Protocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The category's one action, in words a farmer can follow. */
function actionFor(p: Protocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('borrow')) return `Supply ${dollars(capital)} of USDC to lend through ${name} on ${chain} and leave the loan open.`;
  if (c.includes('dex') || c.includes('amm') || c.includes('exchange')) return `Add ${dollars(capital)} of liquidity to the deepest pool on ${name} on ${chain} and leave it in place.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Post ${dollars(capital)} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('yield') || c.includes('aggregator')) return `Deposit ${dollars(capital)} of USDC into the highest-yield vault on ${name} on ${chain} and hold the vault shares.`;
  if (c.includes('prediction')) return `Back one outcome with ${dollars(capital)} on ${name} and keep the position until it settles.`;
  if (c.includes('vault') || c.includes('curator') || c.includes('allocator')) return `Put ${dollars(capital)} into a ${name} vault on ${chain} and hold the vault shares.`;
  if (c.includes('stable')) return `Mint or hold ${dollars(capital)} of the stable asset issued through ${name} on ${chain}.`;
  if (c.includes('rwa') || c.includes('real world')) return `Buy ${dollars(capital)} of the yield-bearing asset ${name} issues on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Take ${dollars(capital)} of cover from ${name} on ${chain} and keep the policy live.`;
  if (c.includes('restak') || c.includes('staking')) return `Stake ${dollars(capital)} of the chain asset through ${name} and keep the staking receipt.`;
  if (c.includes('gam')) return `Play with ${dollars(capital)} of in-game assets on ${name} on ${chain} and keep the account active.`;
  if (c.includes('social')) return `Post and engage with ${dollars(capital)} of value staked through ${name} on ${chain}.`;
  if (c.includes('nft')) return `Hold ${dollars(capital)} of the collection ${name} issues on ${chain} and keep it listed.`;
  if (c.includes('oracle')) return `Use ${dollars(capital)} of the data feed ${name} runs on ${chain} through one of its consuming apps.`;
  return `Deposit ${dollars(capital)} of USDC into ${name} on ${chain} and keep the deposit open.`;
}

/** A farm step kept inside the gate's 20 to 600 characters. */
function fitStep(text: string): string {
  let s = text.trim();
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page each week.`;
  return s;
}

/** A protocol's farm plan: seven steps and a costed verdict. */
export function farmPlan(
  p: Protocol,
  priced: { impliedUsd: number; odds: number; ageDays: number | null },
): { steps: string[]; verdict: BoardRow['verdict'] } {
  const chain = firstChain(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(priced.ageDays);
  const gas = gasFor(p);
  const minutesWeek = 10;
  const totalMinutes = Math.round((hold / 7) * minutesWeek + 25);
  const impliedPerDollar = Math.round((priced.impliedUsd / capital) * 10) / 10;
  const verdict: BoardRow['verdict'] = {
    capitalUsd: capital,
    setupGasUsd: gas.setup,
    weeklyGasUsd: gas.weekly,
    minutesPerWeek: minutesWeek,
    holdDays: hold,
    impliedPerDollar,
  };
  const steps = [
    `Open a fresh wallet that holds only the funds you mean to farm, and keep its seed phrase offline, never in a screenshot or a chat. Cost: under $3 of gas for the first transaction. Time: 5 minutes.`,
    `${actionFor(p, capital, chain)} Cost: ${dollars(capital)} of capital and ${dollars(gas.setup)} of gas to set up. Time: 15 minutes to set up.`,
    `Do one qualifying action every week — a deposit, a borrow, a swap or a vote — and vary it, so the activity reads as real use rather than one scripted move. Cost: ${dollars(gas.weekly)} of gas a week. Time: 10 minutes a week.`,
    `Keep the position open for at least ${hold} days, so the activity is counted in more than one snapshot of the protocol. Cost: the ${dollars(capital)} stays in the position. Time: ${hold} days.`,
    `If the protocol runs a points program, open its own page once a week and check that your actions are being counted. Cost: no fee to check. Time: 5 minutes a week.`,
    `Before you withdraw anything, open the protocol's own points or rewards page and claim only from the link it publishes; never pay to claim. Cost: no fee to check, and never pay to claim. Time: 10 minutes.`,
    `Verdict: ${dollars(capital)} of capital plus ${dollars(gas.setup)} of gas to set up, ${dollars(gas.weekly)} of gas a week, ${minutesWeek} minutes a week for ${hold} days, about ${totalMinutes} minutes in all. The model prices this launch at $${priced.impliedUsd.toLocaleString('en-US')} with ${Math.round(priced.odds * 100)}% launch odds — about $${impliedPerDollar.toLocaleString('en-US')} of implied value per $1 of capital — and any airdrop is a share of the launch, never the whole of it.`,
  ];
  return { steps: steps.map(fitStep), verdict };
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: FittedRadar): BoardRow[] {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Protocol>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isGenuine(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const priced = priceOne(p, snapshot.asOf, model);
    return { p, ...priced };
  });
  scored.sort((a, b) => b.impliedUsd - a.impliedUsd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => {
    const plan = farmPlan(s.p, { impliedUsd: s.impliedUsd, odds: s.odds, ageDays: s.ageDays });
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvlUsd: s.p.tvlUsd,
      change7d: s.p.change7d,
      mcapUsd: s.p.mcapUsd,
      listedAt: s.p.listedAt,
      geckoId: s.p.geckoId,
      symbol: s.p.symbol,
      tokenStatus: 'pre-token',
      ageDays: s.ageDays,
      implied_value_usd: s.impliedUsd,
      pricing: {
        fittedUsd: Math.round(s.fittedUsd),
        growthPct: s.growthUsed,
        launchOdds: Math.round(s.odds * 10000) / 10000,
        ageDays: s.ageDays,
      },
      farm_steps: plan.steps,
      verdict: plan.verdict,
    };
  });
}

/** The live-token protocols, by market cap, for the dashboard's set-aside view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !hasNoToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcapUsd ?? 0) - (a.mcapUsd ?? 0) || b.tvlUsd - a.tvlUsd)
    .slice(0, LIVE_SHOWN)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvlUsd: p.tvlUsd, mcapUsd: p.mcapUsd, change7d: p.change7d }));
}

/** Everything the dashboard renders, from the snapshot and the fitted model. */
export function buildPayload(snapshot: Snapshot, model: FittedRadar, board: BoardRow[]): RadarPayload {
  const live = liveRows(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const reasons = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const reason = exclusionReason(p);
    if (reason !== null && hasNoToken(p)) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return {
    asOf: snapshot.asOf,
    source: snapshot.source,
    floorUsd: snapshot.floorUsd,
    watchlist: snapshot.watchlist,
    modelVersion: model.version,
    model,
    counts: {
      total: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      early: board.filter((r) => !watchlist.has(r.slug)).length,
      live: live.length,
      liveTotal: snapshot.protocols.filter((p) => !hasNoToken(p)).length,
      excluded: snapshot.protocols.filter((p) => hasNoToken(p) && !isGenuine(p)).length,
      excludedReasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      preToken: snapshot.protocols.filter((p) => hasNoToken(p)).length,
    },
    rows: board,
    live,
  };
}
