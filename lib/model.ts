// Token Launch Radar model "comps-1": one sealed snapshot in, one ranked board out.
//
// The question: if a protocol that records no token issued one today, what would the market
// plausibly pay for it? The snapshot answers that itself. Its live-token protocols carry both a
// TVL and a market cap, so the market's own price of a dollar of TVL — the mcap/TVL multiple —
// can be measured per category and applied to the protocols still waiting on a launch.
//
//   implied = tvl_usd x category_multiple x momentum x maturity x breadth
//
// category_multiple  the median mcap/TVL of the snapshot's live protocols in the same category,
//                    shrunk toward the global median by how many comps back it (weight n/(n+8)),
//                    so a category with two comps cannot swing the board. Clamped to [0.02, 2.0].
// momentum           1 + 0.35 * tanh(change_7d / 30): a week of TVL growth earns a premium that
//                    saturates instead of exploding; a shrinking protocol is discounted the same way.
// maturity           credibility for surviving tokenless, 0.55 + 0.45*(1 - exp(-age/540)), times a
//                    slow drift discount after four years (a protocol that has run four years with
//                    no token may simply never issue one). Age is days since DefiLlama listed it.
// breadth            1 + 0.03 per extra chain, capped at six: distribution across chains is worth
//                    a little, never a lot.
//
// Every row also carries a value band (the same formula at the category's 25th and 75th percentile
// multiples) and a confidence grade from how much evidence backs it: comp count, a known age, a
// reported momentum, and watchlist-scale TVL. No protocol name is ever special-cased; the same
// function scores every row, and the dashboard recomputes each row from these same constants.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's version label, stated on the dashboard. */
export const MODEL_VERSION = 'comps-1';

/** Model constants, stated on the dashboard and used by its in-page recompute. */
export const MODEL = {
  shrink_k: 8,
  multiple_min: 0.02,
  multiple_max: 2.0,
  band_min: 0.01,
  band_max: 3.0,
  momentum_weight: 0.35,
  momentum_scale: 30,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_tau_days: 540,
  drift_start_days: 1460,
  drift_floor: 0.85,
  drift_span_days: 3650,
  breadth_step: 0.03,
  breadth_max_chains: 6,
  unknown_age_days: 365,
} as const;

/** One category's calibration: the comps behind it and the multiples the board applies. */
export interface CategoryComp {
  category: string;
  comps: number;
  median: number;
  p25: number;
  p75: number;
  applied: number;
  applied_low: number;
  applied_high: number;
}

/** The whole calibration: per-category comps plus the global fallback. */
export interface Calibration {
  global: { comps: number; median: number; p25: number; p75: number };
  categories: CategoryComp[];
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  band_low_usd: number;
  band_high_usd: number;
  confidence: 'A' | 'B' | 'C';
  model: {
    category_multiple: number;
    comps: number;
    momentum: number;
    maturity: number;
    breadth: number;
  };
  flags: string[];
  farm_steps: string[];
}

/** A live-token protocol shown as market evidence, never ranked. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: typeof MODEL;
  calibration: Calibration;
  protocols_scanned: number;
  watchlist_size: number;
  board_size: number;
  total_implied_usd: number;
  rows: BoardRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A wrapped, staked or exchange-branded product of a token that already trades. */
const DERIVATIVE_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
/** A staking-receipt ticker (stHYPE, stSOL): the product of an asset that already trades. */
const ST_TICKER = /^st[A-Z0-9]{2,8}$/;
/** A name ending in a bare asset ticker (WBTC, Forward Industries SOL): a product of that asset. */
const ASSET_SUFFIX = /(?:\b|[a-z])(BTC|ETH|SOL)$/;
/** Categories whose TVL is another asset in transit: a bridged or wrapped form of a traded token. */
const TRANSIT_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Restaked BTC', 'Anchor BTC', 'Decentralized BTC']);

/**
 * Whether the board may rank a protocol: it records no token, and it is not an exchange, a
 * versioned pool, or a wrapped, staked or bridged product of a token that already trades
 * (WBTC is Bitcoin on Ethereum, not a launch waiting to happen). Standalone staking and
 * restaking protocols stay in: they can still issue a token of their own. The watchlist is
 * force-included on top of this rule, so coverage never depends on it.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && TRANSIT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (DERIVATIVE_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  if (ST_TICKER.test(p.name)) return false;
  if (ASSET_SUFFIX.test(p.name)) return false;
  return true;
}

/** The market's own multiple for one live protocol, winsorized so one outlier cannot bend a median. */
function multipleOf(p: SnapshotProtocol): number | null {
  if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) return null;
  return clamp(p.mcap_usd / p.tvl_usd, 0.001, 20);
}

/** A quantile of a sorted array, nearest-rank. */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const at = clamp(Math.floor(q * sorted.length), 0, sorted.length - 1);
  return sorted[at]!;
}

/** Shrink a category statistic toward the global one by comp count, then clamp. */
function shrink(value: number, globalValue: number, n: number, lo: number, hi: number): number {
  const w = n / (n + MODEL.shrink_k);
  return clamp(w * value + (1 - w) * globalValue, lo, hi);
}

/**
 * Calibrate category multiples from the snapshot's live-token protocols. Exchanges are left out:
 * an exchange token's cap against reserve TVL prices a different thing than a protocol token.
 */
export function calibrate(snapshot: Snapshot): Calibration {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.category === 'CEX') continue;
    const m = multipleOf(p);
    if (m === null) continue;
    all.push(m);
    const key = p.category ?? 'Other';
    const list = byCategory.get(key) ?? [];
    list.push(m);
    byCategory.set(key, list);
  }
  all.sort((a, b) => a - b);
  const global = {
    comps: all.length,
    median: round4(quantile(all, 0.5)),
    p25: round4(quantile(all, 0.25)),
    p75: round4(quantile(all, 0.75)),
  };
  const categories: CategoryComp[] = [...byCategory.entries()]
    .map(([category, list]) => {
      const sorted = list.slice().sort((a, b) => a - b);
      const n = sorted.length;
      const median = quantile(sorted, 0.5);
      const p25 = quantile(sorted, 0.25);
      const p75 = quantile(sorted, 0.75);
      const applied = shrink(median, global.median, n, MODEL.multiple_min, MODEL.multiple_max);
      let low = shrink(p25, global.p25, n, MODEL.band_min, MODEL.band_max);
      let high = shrink(p75, global.p75, n, MODEL.band_min, MODEL.band_max);
      low = Math.min(low, applied);
      high = Math.max(high, applied);
      return {
        category,
        comps: n,
        median: round4(median),
        p25: round4(p25),
        p75: round4(p75),
        applied: round4(applied),
        applied_low: round4(low),
        applied_high: round4(high),
      };
    })
    .sort((a, b) => b.comps - a.comps || (a.category < b.category ? -1 : 1));
  return { global, categories };
}

/** The calibration row for a category, or the global fallback dressed as one. */
function compFor(calibration: Calibration, category: string | null): CategoryComp {
  const key = category ?? 'Other';
  const found = calibration.categories.find((c) => c.category === key);
  if (found) return found;
  const g = calibration.global;
  return {
    category: key,
    comps: 0,
    median: g.median,
    p25: g.p25,
    p75: g.p75,
    applied: clamp(g.median, MODEL.multiple_min, MODEL.multiple_max),
    applied_low: clamp(g.p25, MODEL.band_min, MODEL.band_max),
    applied_high: clamp(g.p75, MODEL.band_min, MODEL.band_max),
  };
}

/** Momentum: a saturating premium for a week of TVL growth, a matching discount for shrinkage. */
export function momentumOf(change7d: number | null): number {
  const g = finite(change7d, 0);
  return 1 + MODEL.momentum_weight * Math.tanh(g / MODEL.momentum_scale);
}

/** Maturity: credibility for surviving tokenless, less a slow drift discount past four years. */
export function maturityOf(age: number | null): number {
  const days = age ?? MODEL.unknown_age_days;
  const credibility = MODEL.maturity_floor + MODEL.maturity_range * (1 - Math.exp(-days / MODEL.maturity_tau_days));
  const drift = days > MODEL.drift_start_days
    ? Math.max(MODEL.drift_floor, 1 - (days - MODEL.drift_start_days) / MODEL.drift_span_days)
    : 1;
  return credibility * drift;
}

/** Breadth: a small premium per extra chain the protocol runs on. */
export function breadthOf(chains: string[]): number {
  const extra = clamp(chains.length - 1, 0, MODEL.breadth_max_chains);
  return 1 + MODEL.breadth_step * extra;
}

/** Confidence from evidence: comp depth, a known age, a reported momentum, watchlist-scale TVL. */
function confidenceOf(comp: CategoryComp, age: number | null, change7d: number | null, tvl: number, floor: number): 'A' | 'B' | 'C' {
  let points = 0;
  if (comp.comps >= 10) points += 2;
  else if (comp.comps >= 4) points += 1;
  if (age !== null) points += 1;
  if (change7d !== null) points += 1;
  if (tvl >= floor) points += 1;
  return points >= 4 ? 'A' : points >= 2 ? 'B' : 'C';
}

/** Plain-language cautions the snapshot itself supports, shown in the detail view. */
function flagsOf(p: SnapshotProtocol, age: number | null, comp: CategoryComp): string[] {
  const flags: string[] = [];
  if (p.change_7d !== null && p.change_7d <= -10) flags.push(`TVL fell ${Math.abs(p.change_7d).toFixed(1)}% in seven days: momentum is against it.`);
  if (p.change_7d === null) flags.push('Seven-day TVL change unreported: momentum is assumed flat.');
  if (age === null) flags.push('Listing date unreported: age, and so maturity, is assumed.');
  else if (age < 90) flags.push(`Listed ${age} days ago: a short track record for a launch claim.`);
  else if (age > MODEL.drift_start_days) flags.push(`${(age / 365).toFixed(1)} years with no token recorded: it may never issue one.`);
  if (p.chains.length <= 1) flags.push('Runs on a single chain: one ecosystem carries the whole thesis.');
  if (comp.comps < 4) flags.push(`Only ${comp.comps} live comps in its category: the multiple leans on the global median.`);
  if (p.tvl_usd < 10_000_000) flags.push('TVL under $10M: a small base, so the implied value moves fast with TVL.');
  return flags;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Rough gas for one transaction on a chain, in the words a farmer budgets with. */
function gasFor(chain: string): string {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return '$8–30 of gas per transaction at typical mainnet prices';
  if (c === 'solana') return 'under $0.05 of fees per transaction';
  if (c === 'bitcoin') return 'bridge fees of $5–20 plus $2–10 of Bitcoin network fees';
  if (['base', 'arbitrum', 'optimism', 'polygon', 'binance', 'avalanche', 'tron', 'hyperliquid l1', 'monad'].includes(c)) return '$0.05–1 of gas per transaction';
  return '$1–5 of gas per transaction';
}

/** Capital for one farm position, scaled to the protocol's size. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 2_000_000_000) return 250;
  if (p.tvl_usd >= 500_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 25_000_000) return 50;
  return 25;
}

/** Hold length: younger protocols need a longer qualifying window to be counted. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 90;
  if (age < 365) return 60;
  if (age < 730) return 45;
  return 30;
}

/** The category's core qualifying action. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized')) {
    return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market count.`;
  }
  if (c.includes('dex')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and make two or three swaps through it.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} of USDC into a ${name} curated vault on ${chain} and hold the vault shares.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('liquidity manager')) return `Deposit $${capital} into ${name}'s flagship vault on ${chain} and let the yield position run.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC through ${name} to ${chain}, then use the bridged funds in one app on the far side.`;
  if (c.includes('staking') || c.includes('restak') || c.includes('anchor btc') || c.includes('decentralized btc')) {
    return `Stake $${capital} worth of the base asset through ${name} on ${chain} and put the receipt token to work in one lending market.`;
  }
  if (c.includes('derivative') || c.includes('basis') || c.includes('options')) {
    return `Deposit $${capital} of USDC as margin on ${name} and run one small delta-neutral hedge so volume accrues without directional risk.`;
  }
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it in the farming wallet.`;
  if (c.includes('stable')) return `Mint $${capital} of ${name}'s stable asset on ${chain} and pair half of it in a stable pool.`;
  if (c.includes('prediction')) return `Fund $${capital} and hold one small position in a liquid ${name} market until it resolves.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover through ${name} on ${chain} and keep the policy active.`;
  if (c.includes('privacy')) return `Shield $${capital} through ${name} on ${chain} and unshield part of it a week later.`;
  if (c.includes('payments') || c.includes('card')) return `Route $${capital} of real payments through ${name} on ${chain} across several days.`;
  if (c.includes('chain')) return `Bridge $${capital} onto ${name} and use two of its native apps so the wallet reads as an ecosystem user.`;
  if (c.includes('indexes')) return `Buy $${capital} of ${name}'s index product on ${chain} and hold through one rebalance.`;
  if (c.includes('governance')) return `Stake $${capital} in ${name}'s incentive program on ${chain} and vote in every round it opens.`;
  if (c.includes('otc')) return `Place one small $${capital} OTC trade through ${name} and settle it on ${chain}.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A second, different kind of activity: snapshots reward breadth of use, not one repeated click. */
function diversifyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('dex')) return `Add a second pool on ${name} with a different pair, so the wallet shows range, not one farm.`;
  if (c.includes('lend') || c.includes('cdp')) return `Repay part of the borrow and re-borrow once, so ${name} records a full lend-borrow-repay cycle.`;
  if (c.includes('bridge')) return `Bridge a smaller amount back through ${name} so both directions of travel are on record.`;
  if (c.includes('derivative') || c.includes('basis')) return `Trade a second market on ${name} at small size to widen the activity footprint.`;
  if (c.includes('staking') || c.includes('restak')) return `Move part of the ${name} receipt into a second DeFi position so the stake is used, not parked.`;
  return `Use a second ${name} feature (a swap, a vote, a referral or its testnet if it runs one) so the wallet shows more than one deposit.`;
}

/**
 * A protocol's farm plan: seven concrete steps, each with what it costs and how long it takes.
 * Derived from the protocol's own record (category, chains, TVL, age); no name is special-cased.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const steps = [
    `Create a fresh wallet used only for farming, fund it with $${capital} plus gas money, and keep its seed phrase offline and never typed into a website. Cost: ${gas}. Time: 10 minutes.`,
    `${actionFor(p, capital, chain)} Cost: $${capital} of capital plus ${gas}. Time: 20 minutes to set up.`,
    `${diversifyFor(p)} Cost: about $10–25 of extra capital plus ${gas}. Time: 15 minutes.`,
    `Repeat one qualifying action every week (a deposit top-up, a swap, a borrow, a vote) so the wallet stays active across snapshots. Cost: ${gas} a week. Time: 10 minutes a week.`,
    `Hold the position at least ${hold} days; airdrop snapshots usually count duration and consistency, not a single day's balance. Cost: the $${capital} stays deployed and earns whatever the position pays. Time: ${hold} days.`,
    `Check ${p.name}'s own points or rewards page weekly and claim only through links the protocol itself publishes; a real claim never asks you to pay or to type a seed phrase. Cost: nothing to check. Time: 5 minutes a week.`,
    `Log every transaction (date, action, amount) and set exit rules now: unwind if TVL falls 30% in a week, if the protocol is exploited, or once a token launches and you have claimed. Cost: nothing but the log. Time: 5 minutes, then 10 minutes to unwind.`,
  ];
  return steps.map((s) => {
    let out = s.trim();
    if (out.length > 600) out = `${out.slice(0, 596)}...`;
    if (out.length < 20) out = `${out} Hold the position and check the protocol's own page.`;
    return out;
  });
}

/** The board: every rankable pre-token protocol, watchlist guaranteed, strongest first. */
export function buildBoard(snapshot: Snapshot, calibration: Calibration): BoardRow[] {
  const watchlist = new Set(snapshot.watchlist);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const comp = compFor(calibration, p.category);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const momentum = momentumOf(p.change_7d);
    const maturity = maturityOf(age);
    const breadth = breadthOf(p.chains);
    const value = (multiple: number) => Math.max(1, Math.round(p.tvl_usd * multiple * momentum * maturity * breadth));
    return {
      p,
      comp,
      age,
      momentum,
      maturity,
      breadth,
      implied: value(comp.applied),
      low: value(comp.applied_low),
      high: value(comp.applied_high),
    };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    watchlist: watchlist.has(s.p.slug),
    implied_value_usd: s.implied,
    band_low_usd: Math.min(s.low, s.implied),
    band_high_usd: Math.max(s.high, s.implied),
    confidence: confidenceOf(s.comp, s.age, s.p.change_7d, s.p.tvl_usd, snapshot.floor_usd),
    model: {
      category_multiple: s.comp.applied,
      comps: s.comp.comps,
      momentum: round4(s.momentum),
      maturity: round4(s.maturity),
      breadth: round4(s.breadth),
    },
    flags: flagsOf(s.p, s.age, s.comp),
    farm_steps: farmSteps(s.p, s.age),
  }));
}

/** The live-token protocols by market cap: the market's own values, set apart from the ranking. */
export function liveRows(snapshot: Snapshot, limit = 40): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.category !== 'CEX' && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot);
  const board = buildBoard(snapshot, calibration);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: MODEL,
    calibration,
    protocols_scanned: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
    rows: board,
    live: liveRows(snapshot),
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared value, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not a snapshot protocol`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
