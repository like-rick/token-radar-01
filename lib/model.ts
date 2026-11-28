// Token radar model "radar-2": one snapshot in, one ranked board out.
//
// The board ranks EVERY rankable pre-token protocol in the snapshot (289 of 758), not a TVL-capped
// subset: the watchlist is the floor, never the ceiling, and every watchlist slug is force-included
// before any filter runs. A protocol is pre-token when its record carries no token at all (no market
// cap, no CoinGecko id, no symbol); protocols whose token already trades are kept apart in the Live
// view with the market's own values, never mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures:
//
//   impliedValueUsd = round( tvl_usd x M(category) x G(change_7d) x A(age_days) x R(chains) )
//
//   M  category multiple, calibrated in-snapshot: the median mcap/TVL of the category's own tokened
//      peers (mcap recorded), shrunk toward the field median 0.169 with weight w = n/(n+4), then
//      clamped to [0.03, 1.00]. A category with no tokened peers uses the field median itself.
//   G  momentum, saturating: G = 1 + 0.35 x g/(60+|g|) + 0.15 x inflow/(|inflow| + $25M), where
//      g = clamp(change_7d, -60, +150) per cent and inflow = tvl x g/100 (the week's USD weather,
//      size-adjusted, so a $5M protocol doubling cannot out-grow a $500M protocol adding 10%).
//   A  maturity from tracked age: rises 0.65 -> 1.00 over the first 3 years, plateaus to year 4,
//      then decays gently to a 0.95 floor at year 5 (proven, but no extra credit for extreme age).
//      Unknown tracked age scores at the 0.65 floor and is flagged, never rewarded for missing data.
//   R  distribution reach: 1 + 0.04 x min(chains - 1, 3), capped at x1.12 so reach orders near-ties
//      instead of driving the board.
//
// No protocol name is ever special-cased: the same functions score every row, and each row ships its
// own factor breakdown (M with peer count and raw median, G, A, R) so the derivation is auditable.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  global_median_multiple: number;
  shrink_k: number;
  multiple_floor: number;
  multiple_cap: number;
  growth_clamp_low: number;
  growth_clamp_high: number;
  maturity_floor: number;
  reach_step: number;
  reach_cap_steps: number;
}

export const MODEL: ModelConstants = {
  global_median_multiple: 0.169,
  shrink_k: 4,
  multiple_floor: 0.03,
  multiple_cap: 1.0,
  growth_clamp_low: -60,
  growth_clamp_high: 150,
  maturity_floor: 0.65,
  reach_step: 0.04,
  reach_cap_steps: 3,
};

export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live view carries, by market cap. */
export const LIVE_ROWS = 48;

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface CategoryCal {
  multiple: number;
  raw_median: number | null;
  peer_count: number;
  peers: { name: string; multiple: number }[];
}

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    peer_count: number;
    peer_raw_median: number | null;
    growth_multiplier: number;
    maturity_multiplier: number;
    reach_multiplier: number;
    age_days: number | null;
    age_unknown: boolean;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  age_unknown: boolean;
  implied_value_usd: number;
  category_multiple: number;
  peer_count: number;
  peer_raw_median: number | null;
  peers: { name: string; multiple: number }[];
  growth_multiplier: number;
  maturity_multiplier: number;
  reach_multiplier: number;
  watchlist: boolean;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  scanned_size: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  tokened_size: number;
  below_floor_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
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

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The field-wide median mcap/TVL over every protocol whose token trades with a recorded cap. */
export function globalMedianMultiple(protocols: SnapshotProtocol[]): number {
  const ratios = protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0).map((p) => p.mcap_usd! / p.tvl_usd);
  return ratios.length > 0 ? median(ratios) : MODEL.global_median_multiple;
}

/** Per-category calibration: raw peer median, peer count, shrunk-and-clamped multiple, top peers. */
export function calibrateCategories(protocols: SnapshotProtocol[], model: ModelConstants = MODEL): Map<string, CategoryCal> {
  const globalMedian = globalMedianMultiple(protocols);
  const byCat = new Map<string, { name: string; multiple: number }[]>();
  for (const p of protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const cat = p.category ?? 'Uncategorised';
    const list = byCat.get(cat) ?? [];
    list.push({ name: p.name, multiple: p.mcap_usd / p.tvl_usd });
    byCat.set(cat, list);
  }
  const out = new Map<string, CategoryCal>();
  for (const [cat, peers] of byCat) {
    const raw = median(peers.map((x) => x.multiple));
    const w = peers.length / (peers.length + model.shrink_k);
    const shrunk = w * raw + (1 - w) * globalMedian;
    out.set(cat, {
      multiple: clamp(shrunk, model.multiple_floor, model.multiple_cap),
      raw_median: raw,
      peer_count: peers.length,
      peers: [...peers].sort((a, b) => b.multiple - a.multiple).slice(0, 3).map((x) => ({ name: x.name, multiple: round4(x.multiple) })),
    });
  }
  return out;
}

export function categoryMultiple(cal: Map<string, CategoryCal>, category: string | null, model: ModelConstants = MODEL): CategoryCal {
  const found = cal.get(category ?? 'Uncategorised');
  if (found !== undefined) return found;
  return { multiple: model.global_median_multiple, raw_median: null, peer_count: 0, peers: [] };
}

/** The saturating momentum factor: percent curve blended with the size-adjusted USD inflow curve. */
export function growthMultiplier(p: SnapshotProtocol, model: ModelConstants = MODEL): number {
  const g = clamp(finite(p.change_7d, 0), model.growth_clamp_low, model.growth_clamp_high);
  const pctTerm = g / (60 + Math.abs(g));
  const inflow = (p.tvl_usd * g) / 100;
  const inflowTerm = inflow / (Math.abs(inflow) + 25_000_000);
  return 1 + 0.35 * pctTerm + 0.15 * inflowTerm;
}

/** Maturity: rise to year 3, plateau to year 4, gentle decay to the 0.95 floor at year 5. */
export function maturityMultiplier(age: number | null, model: ModelConstants = MODEL): number {
  if (age === null) return model.maturity_floor;
  const floor = model.maturity_floor;
  if (age <= 1095) return floor + (clamp(age, 0, 1095) / 1095) * (1 - floor);
  if (age <= 1460) return 1;
  if (age >= 1825) return 0.95;
  return 1 - ((age - 1460) / 365) * 0.05;
}

/** Distribution reach: a small capped bonus for chains beyond the first. */
export function reachMultiplier(p: SnapshotProtocol, model: ModelConstants = MODEL): number {
  return 1 + model.reach_step * Math.min(Math.max(p.chains.length - 1, 0), model.reach_cap_steps);
}

/** The full derivation of one protocol's implied value under radar-2. */
export function impliedValueUsd(
  p: SnapshotProtocol,
  asOf: string,
  cal: Map<string, CategoryCal>,
  model: ModelConstants = MODEL,
): { implied: number; cal: CategoryCal; growthMult: number; maturityMult: number; reachMult: number; age: number | null } {
  const age = ageDays(asOf, p.listed_at);
  const c = categoryMultiple(cal, p.category, model);
  // Factors are rounded to 4dp BEFORE the multiplication, so board.json, data.js and the dashboard's
  // own recomputation of a row produce the identical implied value, digit for digit.
  const growthMult = round4(growthMultiplier(p, model));
  const maturityMult = round4(maturityMultiplier(age, model));
  const reachMult = round4(reachMultiplier(p, model));
  const implied = Math.max(1, Math.round(p.tvl_usd * round4(c.multiple) * growthMult * maturityMult * reachMult));
  return { implied, cal: c, growthMult, maturityMult, reachMult, age };
}

// ---------- Farm plans ----------

type ChainFamily = 'evm' | 'solana' | 'bitcoin' | 'other';

function chainFamily(chain: string): ChainFamily {
  const c = chain.toLowerCase();
  if (c === 'solana') return 'solana';
  if (c === 'bitcoin' || c === 'bch' || c === 'litecoin') return 'bitcoin';
  if (['cosmos', 'near', 'aptos', 'sui', 'tron', 'stellar', 'cardano'].includes(c)) return 'other';
  return 'evm';
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Capital tier from the protocol's own TVL (bigger protocols justify bigger farms). */
export function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 500;
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 100_000_000) return 150;
  if (p.tvl_usd >= 25_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function gasFor(family: ChainFamily, primary: string): string {
  if (family === 'solana') return 'under $1 of gas in total';
  if (family === 'bitcoin') return 'about $2-5 of network fees';
  if (primary === 'Ethereum') return 'about $8-15 of mainnet gas';
  return 'about $1-3 of gas on this chain';
}

interface Playbook {
  coreA: (p: SnapshotProtocol, capital: number, chain: string) => string;
  coreB: (p: SnapshotProtocol, capital: number, chain: string) => string;
  weekly: (p: SnapshotProtocol, chain: string) => string;
}

export function playbookFor(category: string | null): Playbook {
  const c = (category ?? '').toLowerCase();
  const generic: Playbook = {
    coreA: (p, cap, chain) => `Deposit $${cap} of USDC into ${p.name} on ${chain} and keep the position open so the wallet builds a real usage history.`,
    coreB: (p, cap) => `Make a second, smaller deposit of $${Math.max(25, Math.round(cap / 2))} into a different ${p.name} market or vault a week later, so activity is not a single one-off transaction.`,
    weekly: (p) => `Repeat one small ${p.name} action each week: a top-up deposit, a withdrawal-and-redeposit, or a claim of accrued rewards.`,
  };
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('money market')) return {
    coreA: (p, cap, chain) => `Supply $${cap} of USDC to ${p.name} on ${chain} as collateral and keep the supply position open.`,
    coreB: (p, cap) => `Open one small borrow of about $${Math.max(20, Math.round(cap / 4))} against the supply on ${p.name}, hold it a few days, then repay in full and on schedule.`,
    weekly: (p) => `Top up the ${p.name} supply by a small amount each week and check the health factor after every change.`,
  };
  if (c.includes('dex')) return {
    coreA: (p, cap, chain) => `Add $${cap} of two-sided liquidity to ${p.name}'s main USDC pool on ${chain} and keep the LP position open.`,
    coreB: (p) => `Stake the ${p.name} LP receipt in its rewards contract where offered, and make several swaps through the same pool.`,
    weekly: (p) => `Swap a small amount through ${p.name} each week and rebalance the LP range if the price moves out of it.`,
  };
  if (c.includes('bridge')) return {
    coreA: (p, cap, chain) => `Bridge $${cap} of USDC through ${p.name} to ${chain} and use the bridged funds in an app on the far side instead of bridging straight back.`,
    coreB: (p, cap) => `Bridge a second, smaller amount of about $${Math.max(25, Math.round(cap / 2))} on a different day and leave it working on the destination chain for at least a week.`,
    weekly: (p) => `Make one small ${p.name} bridge transfer each week, varying the amount and the day so the pattern reads as real use.`,
  };
  if (c.includes('staking') || c.includes('restak')) return {
    coreA: (p, cap, chain) => `Stake $${cap} of the staking asset through ${p.name} on ${chain} and keep the liquid receipt token in the same wallet.`,
    coreB: (p) => `Use the ${p.name} receipt token in one supported integration (a lending market or LP) so the position counts in two places at once.`,
    weekly: (p) => `Add a small top-up stake to ${p.name} each week and claim any staking rewards into the same wallet.`,
  };
  if (c.includes('curator') || c.includes('allocator')) return {
    coreA: (p, cap, chain) => `Deposit $${cap} of USDC into one ${p.name} curated vault on ${chain} and keep the vault shares.`,
    coreB: (p, cap) => `Split a second deposit of about $${Math.max(25, Math.round(cap / 2))} into a different ${p.name} vault so the wallet appears in more than one curator strategy.`,
    weekly: (p) => `Check the ${p.name} vault allocation each week and move a small amount between vaults when the curator rebalances.`,
  };
  if (c.includes('rwa')) return {
    coreA: (p, cap, chain) => `Mint $${cap} of ${p.name}'s yield-bearing asset on ${chain} through its own onboarding flow and hold it past one distribution date.`,
    coreB: (p) => `Hold the ${p.name} asset through a full yield distribution and keep the payout transaction in the farm log as proof of a completed cycle.`,
    weekly: (p) => `Check the ${p.name} distribution calendar each week and keep the position untouched until at least one payout lands.`,
  };
  if (c.includes('derivative') || c.includes('perpetual')) return {
    coreA: (p, cap, chain) => `Deposit $${cap} of USDC as margin on ${p.name} (${chain}) and open one small hedged position with tight size limits.`,
    coreB: (p) => `Open and close one small ${p.name} position each week, keeping total exposure under a quarter of the deposited margin.`,
    weekly: (p) => `Trade one small hedged ${p.name} position each week and withdraw nothing until the hold window ends.`,
  };
  if (c.includes('yield')) return {
    coreA: (p, cap, chain) => `Deposit $${cap} of USDC into ${p.name}'s main yield vault on ${chain} and keep the shares.`,
    coreB: (p, cap) => `Deposit a second $${Math.max(25, Math.round(cap / 2))} into a different ${p.name} strategy or vault a week later.`,
    weekly: (p) => `Claim and re-deposit ${p.name} yield each week so compounding transactions appear on the wallet.`,
  };
  if (c.includes('chain')) return {
    coreA: (p, cap, chain) => `Bridge $${cap} of funds onto ${chain} through ${p.name}'s canonical route and make real transactions on the chain itself: transfers, swaps and one contract interaction.`,
    coreB: (p) => `Use two different native apps on the chain reached through ${p.name} so the wallet history is not a single bridge-and-idle pattern.`,
    weekly: () => `Make a few genuine transactions on the chain each week, spread across different days.`,
  };
  if (c.includes('insurance')) return {
    coreA: (p, cap, chain) => `Buy $${cap} of cover from ${p.name} on ${chain} for a position you actually hold, and keep the policy to expiry.`,
    coreB: (p, cap) => `Stake about $${Math.max(25, Math.round(cap / 2))} into a ${p.name} capital pool if it offers one, alongside the cover.`,
    weekly: (p) => `Check the ${p.name} cover book each week and renew or extend one small policy before it lapses.`,
  };
  if (c.includes('prediction')) return {
    coreA: (p, cap, chain) => `Fund $${cap} on ${p.name} (${chain}) and place positions in at least three different markets.`,
    coreB: (p) => `Settle one completed ${p.name} market position and re-enter a new market with the proceeds.`,
    weekly: (p) => `Place one small ${p.name} market position each week in a market that resolves inside the hold window.`,
  };
  if (c.includes('stable') || c.includes('basis') || c.includes('leveraged')) return {
    coreA: (p, cap, chain) => `Mint or deposit $${cap} of the protocol's asset through ${p.name} on ${chain} and keep the position open.`,
    coreB: (p, cap) => `Add a second tranche of about $${Math.max(25, Math.round(cap / 2))} to ${p.name} after a week and hold both tranches together.`,
    weekly: (p) => `Check the ${p.name} backing and rate page each week and top up the position by a small amount.`,
  };
  return generic;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

export interface FactContext {
  categoryRank: number;
  categoryCount: number;
  categorySharePct: number;
}

/** A protocol's seven-step farm plan, parameterised by chain family, TVL tier, category playbook and age, plus one snapshot fact sentence. */
export function farmSteps(p: SnapshotProtocol, age: number | null, fact: FactContext): FarmStep[] {
  const chain = chainOf(p);
  const family = chainFamily(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(family, chain);
  const book = playbookFor(p.category);
  const walletStep =
    family === 'solana'
      ? `Create a fresh Solana wallet that holds only the funds you plan to farm, back up its seed phrase offline, and never reuse it for other airdrops.`
      : family === 'bitcoin'
        ? `Create a fresh Bitcoin wallet that holds only the funds you plan to farm, back up its seed phrase offline, and use a new address for this protocol.`
        : `Create a fresh EVM wallet that holds only the funds you plan to farm, back up its seed phrase offline, and never reuse it for other airdrops.`;
  const routeStep =
    p.chains.length > 1
      ? `Fund the wallet with $${capital} plus gas and route it to ${chain}, the primary chain; keep ${p.chains[1]} as the fallback venue if fees spike.`
      : `Fund the wallet with $${capital} plus gas on ${chain}, the only chain ${p.name} records in the snapshot.`;
  const factSentence = `Snapshot fact: ${p.name} ranks #${fact.categoryRank} of ${fact.categoryCount} ${p.category ?? 'uncategorised'} protocols by TVL, holding ${fact.categorySharePct}% of its category's TVL across ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}.`;
  return [
    { text: walletStep, cost: 'under $5 to fund the wallet', time: '10 minutes' },
    { text: routeStep, cost: `$${capital} of capital and ${gas}`, time: '15-30 minutes' },
    { text: book.coreA(p, capital, chain), cost: `$${capital} of capital stays in the position, plus ${gas}`, time: '15 minutes to set up' },
    { text: book.coreB(p, capital, chain), cost: 'the second tranche stated in the step, plus about $2 of gas', time: '10 minutes' },
    { text: book.weekly(p, chain), cost: 'about $2 of gas a week on an L2, more on mainnet as stated in step 2', time: '10 minutes a week' },
    {
      text: `Hold the position for at least ${hold} days so the activity spans more than one snapshot, and check the protocol's own points or rewards page every week. ${factSentence}`,
      cost: `the $${capital} stays in the position for the whole window`,
      time: `${hold} days`,
    },
    {
      text: `Claim only from the link on ${p.name}'s own page, never pay anyone to claim, and keep the farm log (wallet, dates, transactions) so you can unwind or repeat the position.`,
      cost: 'nothing to check, and never pay to claim',
      time: '10 minutes',
    },
  ];
}

// ---------- Board construction ----------

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** Category TVL facts over the rankable set, for the farm-plan fact sentence. */
function factContexts(snapshot: Snapshot): Map<string, FactContext> {
  const rankable = snapshot.protocols.filter(isRankable);
  const byCat = new Map<string, SnapshotProtocol[]>();
  for (const p of rankable) {
    const list = byCat.get(p.category ?? 'Uncategorised') ?? [];
    list.push(p);
    byCat.set(p.category ?? 'Uncategorised', list);
  }
  const out = new Map<string, FactContext>();
  for (const list of byCat.values()) {
    const total = list.reduce((s, p) => s + p.tvl_usd, 0);
    const sorted = [...list].sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
    sorted.forEach((p, i) => {
      out.set(p.slug, {
        categoryRank: i + 1,
        categoryCount: list.length,
        categorySharePct: total > 0 ? Math.round((p.tvl_usd / total) * 1000) / 10 : 0,
      });
    });
  }
  return out;
}

/** The protocols the board ranks: every rankable pre-token protocol, watchlist force-included first. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const cal = calibrateCategories(snapshot.protocols, model);
  const facts = factContexts(snapshot);
  const scored = [...chosen.values()].map((p) => {
    const r = impliedValueUsd(p, snapshot.as_of, cal, model);
    return { p, ...r };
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
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      category_multiple: round4(s.cal.multiple),
      peer_count: s.cal.peer_count,
      peer_raw_median: s.cal.raw_median === null ? null : round4(s.cal.raw_median),
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      reach_multiplier: round4(s.reachMult),
      age_days: s.age,
      age_unknown: s.age === null,
    },
    farm_steps: farmSteps(s.p, s.age, facts.get(s.p.slug) ?? { categoryRank: 1, categoryCount: 1, categorySharePct: 100 }).map(stepText),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

export function radarRow(row: BoardRow, cal: Map<string, CategoryCal>, watchlist: Set<string>): RadarRow {
  const c = cal.get(row.category ?? 'Uncategorised');
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    age_unknown: row.model.age_unknown,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    peer_count: row.model.peer_count,
    peer_raw_median: row.model.peer_raw_median,
    peers: c !== undefined ? c.peers : [],
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    reach_multiplier: row.model.reach_multiplier,
    watchlist: watchlist.has(row.slug),
  };
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const cal = calibrateCategories(snapshot.protocols, model);
  const watchlist = new Set(snapshot.watchlist);
  const early = board.filter((r) => !watchlist.has(r.slug)).length;
  const tokened = snapshot.protocols.filter((p) => !isPreToken(p)).length;
  const belowFloor = board.filter((r) => r.tvl_usd < snapshot.floor_usd).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    scanned_size: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    tokened_size: tokened,
    below_floor_size: belowFloor,
    rows: board.map((r) => radarRow(r, cal, watchlist)),
    live,
  };
  return { board, radar };
}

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

/** Why a board is not one the gate will take, or null. Same checks as the starter's boardIssue. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
