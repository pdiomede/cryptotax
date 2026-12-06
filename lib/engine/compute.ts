import { LST_ASSETS, STAKING_BY_KEY, UNDERLYING_VALUED, kindOf, type Registry, type StakingAsset } from "@/lib/config/staking";
import { CORE_ASSETS, ETH_KEY, EXPOSURE_GROUPS, STABLE_SYMBOLS, CORE_SYMBOLS_TEXT } from "@/lib/config/tokens";
import { D, type Dec, ZERO, fromRaw, str, sum } from "@/lib/decimal";
import { BASIS_NOTE, CATEGORY_LABEL, CLOSING_VALUE_LABEL, COST_METHOD_LABEL, ESTIMATE_LABEL, INTEREST_LABEL, NET_CLOSING_LABEL, NET_OPENING_LABEL, OPENING_VALUE_LABEL, PRICE_SOURCE, FLAG, GAS_GROUP_LABEL, REVIEW_QUESTION, REVIEW_REASON, SWAP_RESULT_LABEL } from "@/lib/labels";
import { fmtDate, fmtDateIso, fmtQty, shortAddr } from "@/lib/format";
import { SCHEMA_VERSION, computeReportId } from "@/lib/snapshot";
import { type ConsumeResult, type Lot, LotBook } from "./lots";
import { buildTaxSummary, holdingTerm, type ClosingLot } from "./tax";
import { explainDifference, perTokenRate, type StakingRates } from "./staking";
import type {
  AssetInfo,
  BalanceRow,
  BasisSource,
  BridgeLine,
  ClassificationStatus,
  CounterpartyType,
  ConversionRow,
  CoverageCheck,
  ExclusionReason,
  ExposureRow,
  FailedTxRow,
  FeeRow,
  FxRateRow,
  InflowEvidence,
  LedgerRow,
  LiabilityRow,
  LotRow,
  PositionFacts,
  PositionLink,
  PositionRow,
  PositionStatus,
  MovementType,
  OtherTokenRow,
  Report,
  ReportMeta,
  ReviewRow,
  RollRow,
  Scope,
  SwapLeg,
  Leg,
  CostMethod,
  DisposalKind,
  DisposalRow,
  IncomeKind,
  IncomeRow,
  StakingFacts,
  StakingRow,
  SwapRow,
  TokenMeta,
  TransferRow,
  TxGroup,
  UnpricedTokenRow,
  ValuationMethod,
} from "@/lib/types";

/** A price with the time of the data point actually used. */
export interface PriceQuote {
  price: Dec;
  /** Timestamp of the price point (null when the source does not say). */
  ts: number | null;
  confidence: number | null;
  /** market_quote unless the price was estimated from a conversion rate. */
  method?: ValuationMethod;
}

export interface PriceBook {
  /** USD price of the asset at the timestamp, or null when unknown. */
  at(asset: string, ts: number): Dec | null;
  /** Same price with its quote time and confidence, when the source has them. */
  quote?(asset: string, ts: number): PriceQuote | null;
}

export interface ComputeInput {
  meta: Omit<ReportMeta, "method" | "sources" | "scope" | "reportId" | "schemaVersion" | "currency" | "partial" | "requestedEndTs" | "startBlockHash" | "endBlockHash" | "costMethod" | "basisFrom" | "fx"> &
    Partial<Pick<ReportMeta, "requestedEndTs" | "startBlockHash" | "endBlockHash">>;
  scope: Scope;
  /** Every priced asset (core + priced tokens), by key. */
  assets: Map<string, AssetInfo>;
  /** Tokens seen in the period that have no reliable price, with why they are excluded. */
  /** Excluded tokens. Quantities (raw units) are summed from Transfer events when the history was loaded. */
  unpricedTokens: Map<string, TokenMeta & { exclusionReason?: ExclusionReason; openingQty?: bigint; closingQty?: bigint }>;
  groups: TxGroup[];
  opening: Record<string, bigint>;
  closing: Record<string, bigint>;
  prices: PriceBook;
  counterpartyType: (address: string) => CounterpartyType;
  /** Checks done while fetching data (lists, beacon, counterparties, balances). */
  coverage?: CoverageCheck[];
  /** Conversion rates (and shares) of the staking and savings tokens at both blocks. */
  stakingRates?: Map<string, StakingRates>;
  /** Staking tokens and DeFi positions (default: the static staking registry). */
  registry?: Registry;
  /** Liabilities (debt tokens, borrow positions): their info and raw balances at both blocks. */
  liabilities?: { assets: Map<string, AssetInfo>; opening: Record<string, bigint>; closing: Record<string, bigint> };
  /** Extra facts per position key and boundary: status (custody, failed read) and Uniswap collectible amounts. */
  positionStatus?: Map<string, { opening: PositionExtra; closing: PositionExtra }>;
  /** Cost basis method (default FIFO). */
  costMethod?: CostMethod;
  /** USD per EUR (ECB reference rate) of a timestamp's day; absent or null when unavailable. */
  fx?: (ts: number) => Dec | null;
  /** Day of the ECB fixing used for a timestamp's day (earlier on weekends and holidays). */
  fxFixingDay?: (ts: number) => string | null;
  /** Lots at the start block replayed from the wallet's full history (real acquisition cost and date). */
  openingLots?: Map<string, Lot[]>;
  /** Filled with the closing lot book, so a later period can start from it. */
  captureLots?: { lots?: Map<string, Lot[]> };
}

export interface PositionExtra {
  status: PositionStatus;
  collectible?: bigint | null;
  collectibleSource?: "static_collect" | "tokens_owed" | null;
}

type Bucket =
  | "transfersIn"
  | "transfersOut"
  | "contractIn"
  | "contractOut"
  | "swapIn"
  | "swapOut"
  | "wrapNet"
  | "gas"
  | "rebase"
  | "income"
  | "borrowNet"
  | "rebalance";

const BUCKETS: Bucket[] = ["transfersIn", "transfersOut", "contractIn", "contractOut", "swapIn", "swapOut", "wrapNet", "gas", "rebase", "income", "borrowNet", "rebalance"];

type Role = "in" | "out" | "gas" | "rebase" | "rate" | "income" | "interest" | "borrow" | "repay" | "rebalance";

/** Quantities this small are share rounding dust (stETH loses 1-2 wei per transfer). */
const DUST = new D("0.000000000001");

const abs = (x: bigint) => (x < BigInt(0) ? -x : x);

/** A full beacon withdrawal returns the 32 ETH stake; anything smaller is a partial (rewards) sweep. */
const FULL_WITHDRAWAL_ETH = new D(32);

export const eventId = (hash: string, asset: string, role: Role) => `${hash || "period"}:${asset}:${role}`;

const METHOD_TEXT: Record<CostMethod, string> = {
  fifo: "FIFO (oldest lots first)",
  lifo: "LIFO (newest lots first)",
  average: "average cost (every lot of an asset at the pooled unit cost)",
};

export function methodNotes(scope: Scope, opts: { costMethod?: CostMethod; basisFrom?: "history" | "period"; fx?: boolean } = {}): string[] {
  const m = opts.costMethod ?? "fifo";
  return [
    "Period boundaries are in UTC: the start date begins at 00:00:00 and the end date ends at 23:59:59. A period that ends today stops at the effective cutoff shown in the header (partial period).",
    "Opening and closing balances are read from an archive node at the last block before each boundary, so they are exact on-chain values, not reconstructed.",
    scope === "core"
      ? `Scope: the ${CORE_ASSETS.length} core assets (${CORE_SYMBOLS_TEXT}). Other tokens are listed but do not count in totals; a swap between a core asset and another token moves value in or out of scope and is shown on its own bridge line.`
      : "Scope: every token with a reliable USD price. Tokens are found from the wallet's full token transfer history up to the end block, so a holding with no activity in the period is still listed. Unpriced, unsupported and spam tokens are listed separately and excluded.",
    "Every asset is identified by chain id and contract address (CAIP-19, for example eip155:1/erc20:0x...); native ETH is eip155:1/slip44:60.",
    "Every balance change in between is grouped by transaction and classified from the wallet's net change per asset (gas excluded).",
    "External flows (transfers in and out, contract inflows and outflows, staking withdrawals) are separated from the period value change, so deposits never count as gains.",
    "Inflows are split by evidence: staking withdrawals under 32 ETH are partial withdrawals (likely staking rewards), 32 ETH or more is a full withdrawal (returned principal). The validator's status is not checked. Other contract inflows stay unresolved until reviewed.",
    opts.basisFrom === "history"
      ? `Cost basis: ${METHOD_TEXT[m]}. Opening lots are replayed from the wallet's first transaction, so each keeps its real acquisition date and cost; tokens received from outside the wallet enter at their value when received. Any opening quantity the history does not explain enters at the start-date price.`
      : `Cost basis: ${METHOD_TEXT[m]}. Opening balances enter as period-basis lots at the start-date price, because the acquisition cost before the start date is not known. Each disposal says whether it used period-basis lots, in-period lots or both.`,
    "Swap result = USD value of what was received minus the cost basis of what was sold. When neither side has a price, no result is posted and the cost basis carries to what was received. A lot with no price when it entered (or no lots at all) has an unknown cost basis of 0.",
    ...(opts.basisFrom === "history" ? ["With history lots, part of the value at opening is gain accrued before the start: the value bridge backs it out on its own line, so it closes on the net value."] : []),
    `Tax summary: per calendar year (UTC), realized gains and losses on swaps split by kind and holding term (over 365 days is long), income at value when received, costs, outflows whose treatment is unknown, and a cash-out scenario at cutoff prices. No jurisdiction rule is applied.${opts.fx ? " EUR amounts use the ECB daily reference rate of each event's day (the previous fixing on days without one); each lot keeps its EUR cost from its acquisition day." : ""}`,
    "Wrapping ETH into WETH (or back) is not treated as a disposal: lots and their dates carry over.",
    "Gas is reported at fair market value when paid; ETH spent on gas leaves the lots at cost.",
    `Staking and savings tokens (${LST_ASSETS.map((x) => x.symbol).join(", ")}, plus the allowlisted ERC-4626 vaults) are listed in their own group. Their conversion rate (and the share count of stETH and eETH) is read on-chain at both blocks; a failed read is a coverage gap, never a value.`,
    `Valuation of staking and savings tokens: their own market quote; when it is missing or its confidence is under 0.9, underlying price x conversion rate, labelled "${ESTIMATE_LABEL}". In-period movements use the nearest boundary rate.`,
    "stETH and eETH: a balance change without transfers is a rebase only when the share reads support it (share count at either block x the change in the share rate). A drop with a falling share rate (slashing) is a loss, not income. Each stETH transfer can lose 1-2 wei to share rounding; that dust is absorbed in the rebase. Anything else stays an unreconciled difference with an open question.",
    "wstETH, rETH, weETH, sUSDS and sUSDe keep a fixed quantity; the rise in underlying per token is shown as a rate change (closing quantity x change in rate), not as a quantity change.",
    "Conversions (stake, wrap, deposit, redeem) matched against the verified token contracts carry the cost lots to the new token with their dates; no swap result is posted. Each one is listed with an open question, because the treatment depends on the jurisdiction.",
    "DeFi positions (Aave V3, allowlisted ERC-4626 vaults incl. MetaMorpho, Morpho Blue markets, Uniswap v3 liquidity) are read on-chain at both blocks. The receipt (aToken, vault share, market position, LP side) is the position: its underlying is not counted again, and it maps to the underlying only in the exposure groups.",
    "Supply, withdraw, deposit and redeem are linked by the protocol's mint, burn or event in the same transaction and carry the cost basis. Interest on a supplied position is the growth backed by share evidence (aToken scaled balance x index, Morpho supply shares) and enters the lots at market value; the interest Aave mints on an aToken transfer is interest, not part of the transfer. Unmatched contract flows stay provisional.",
    "Borrowed funds are not external inflows and repayments are not external outflows: they change the liability. Debt tokens are never assets. Liabilities are valued at the underlying quote; their growth backed by the debt index or borrow shares is interest expense, the rest is a price effect. The value bridge closes on the net value (tracked assets minus tracked liabilities).",
    "Uniswap v3: amounts come from positions() and the pool's slot0 with the standard liquidity math. Fees count only when verified (a Collect event beyond the principal removed; uncollected fees from a static collect call are shown but not counted). A range rebalance carries the lots with their dates; no result is posted. An NFT held by a staking or lending contract is unsupported custody.",
    "Other rebasing tokens (other lending markets and similar) change balance without transfers; that change is shown as a rebase and flagged for review as likely yield.",
    "USD prices come from DefiLlama at the transaction time (5 minute buckets); the CSV files give the time of each price point used. Stablecoins use their market price, so depegs show up.",
    "Amounts are kept at full precision. Displayed figures are rounded after summing, so rows may not add up to the cent. The CSV files and the JSON snapshot keep full precision.",
    "This report is an analytical aid, not tax advice. The treatment of each category depends on your jurisdiction.",
  ];
}

export const FX_SOURCE = "ECB euro foreign exchange reference rates";
const FX_SOURCE_LINE = "European Central Bank data API: daily EUR/USD reference rate (tax figures in EUR)";

export const SOURCES = [
  "Etherscan V2 API: transactions, internal transactions, token transfers (the full history in the all-tokens scope), beacon withdrawals, date to block",
  "Ethereum archive node (Alchemy): balances and block hashes at the start and end blocks, counterparty code checks",
  "DefiLlama coins API: historical USD prices",
];

/** Which kind of lots a disposal used, ignoring any shortfall. */
function sliceSource(results: ConsumeResult[], startTs: number): "period" | "history" | "in-period" | "mixed" | null {
  const slices = results.flatMap((r) => r.slices);
  if (slices.length === 0) return null;
  const kinds = new Set(slices.map((s) => (s.source === "period" ? "period" : s.acquiredTs < startTs ? "history" : "in-period")));
  return kinds.size > 1 ? "mixed" : ([...kinds][0] as "period" | "history" | "in-period");
}

function basisSource(results: ConsumeResult[], startTs: number): BasisSource | null {
  // A lot with no known cost (no lots, or no price when it entered) counts as a shortfall.
  if (results.some((r) => r.shortfall.gt(0) || r.slices.some((x) => x.source === "unknown"))) return "shortfall";
  return sliceSource(results, startTs);
}

export function computeReport(input: ComputeInput): Report {
  const { assets, groups, prices, scope } = input;
  const { startTs, endTs } = input.meta;
  const requestedEndTs = input.meta.requestedEndTs ?? endTs;

  const registry = input.registry ?? STAKING_BY_KEY;
  const liab = input.liabilities ?? { assets: new Map<string, AssetInfo>(), opening: {}, closing: {} };
  const isLiability = (k: string) => liab.assets.has(k);
  const info = (k: string) => assets.get(k) ?? liab.assets.get(k)!;
  // Liabilities count only in the all-tokens scope, like the positions they finance.
  const inScope = (k: string) => (isLiability(k) ? scope === "all" : scope === "all" ? assets.has(k) : assets.get(k)?.core === true);
  const qty = (k: string, raw: bigint) => fromRaw(raw, info(k).decimals);

  // Prices: every lookup that values a nonzero amount in scope is counted, and misses are kept.
  let lookups = 0;
  const misses = new Map<string, string>(); // "asset@ts" -> symbol
  const quoteOf = (k: string, ts: number): PriceQuote | null => {
    if (prices.quote) return prices.quote(k, ts);
    const p = prices.at(k, ts);
    return p ? { price: p, ts: null, confidence: null } : null;
  };
  const need = (k: string, ts: number): PriceQuote | null => {
    const q = quoteOf(k, ts);
    if (inScope(k)) {
      lookups++;
      if (!q) misses.set(`${k}@${ts}`, info(k).symbol);
    }
    return q;
  };

  const coreKeys = CORE_ASSETS.map((a) => a.key);
  const otherKeys = [...assets.keys()]
    .filter((k) => !coreKeys.includes(k))
    .sort((a, b) => info(a).symbol.localeCompare(info(b).symbol));
  const scopeKeys = [...coreKeys, ...otherKeys].filter(inScope);

  const costMethod: CostMethod = input.costMethod ?? "fifo";
  const fxOf = (ts: number) => input.fx?.(ts) ?? null;
  const book = new LotBook(costMethod, input.fx);
  /** ETH lots held by open intent orders (CoW Swap ETH orders), keyed by order uid. */
  const pendingOrders = new LotBook("fifo", input.fx);
  const P0 = (k: string) => quoteOf(k, startTs)?.price ?? null;
  const P1 = (k: string) => quoteOf(k, endTs)?.price ?? null;
  const priceNotes: string[] = [];

  // Opening lots: the full-history lots when available (real cost and date), topped up at the
  // start-date price for any quantity the history does not explain, trimmed if it explains more.
  let openingBasis = ZERO;
  let historyLotsUsed = false;
  for (const k of scopeKeys) {
    const q0 = qty(k, input.opening[k] ?? BigInt(0));
    const hist = input.openingLots?.get(k) ?? [];
    let have = ZERO;
    if (hist.length > 0 && q0.gt(0)) {
      book.addSlices(k, hist);
      have = book.position(k).qty;
      historyLotsUsed = true;
      if (have.gt(q0)) {
        book.consume(k, have.sub(q0));
        have = q0;
      }
    }
    if (q0.gt(have)) {
      const p0 = need(k, startTs)?.price ?? null;
      book.add(k, q0.sub(have), p0 ?? ZERO, startTs, p0 ? "period" : "unknown");
      if (!p0) priceNotes.push(`No start-date price for ${info(k).symbol}: its opening value shows n/a and counts as 0 in totals, and its opening lots have an unknown cost basis (0).`);
    }
    openingBasis = openingBasis.add(book.position(k).basis);
    const q1 = qty(k, input.closing[k] ?? BigInt(0));
    if (q1.gt(0) && !need(k, endTs)) priceNotes.push(`No end-date price for ${info(k).symbol}: its closing value shows n/a and counts as 0 in totals.`);
  }
  /** The seeded opening book, kept for the lots table. */
  const openingBook = book.snapshot();

  const roll = new Map<string, Record<Bucket, bigint>>();
  const rollOf = (k: string) => {
    let r = roll.get(k);
    if (!r) {
      r = Object.fromEntries(BUCKETS.map((b) => [b, BigInt(0)])) as Record<Bucket, bigint>;
      roll.set(k, r);
    }
    return r;
  };

  let inEoa = ZERO;
  let inStakingRewards = ZERO;
  let inStakingPrincipal = ZERO;
  let inContract = ZERO;
  let outEoa = ZERO;
  let outContract = ZERO;
  let scopeSwaps = ZERO;
  let realized = ZERO;
  let gasFmv = ZERO;
  let gasEthTotal = ZERO;
  let holding = ZERO;
  let swapVolume = ZERO;

  const swaps: SwapRow[] = [];
  const conversions: ConversionRow[] = [];
  const stakingRates = input.stakingRates ?? new Map<string, StakingRates>();
  // Per asset, every leg regardless of scope: transfers (incl. swaps and gas) and linked conversions.
  const moved = new Map<string, bigint>();
  const converted = new Map<string, bigint>();
  const moveCount = new Map<string, number>();
  const addTo = (m: Map<string, bigint>, k: string, v: bigint) => m.set(k, (m.get(k) ?? BigInt(0)) + v);
  /** Underlying per token at the boundary nearest to ts (staking and savings tokens only). */
  const rateNear = (k: string, ts: number) => {
    const st = registry.get(k);
    if (!st || st.liability || UNDERLYING_VALUED.has(kindOf(st))) return null;
    const r = stakingRates.get(k);
    return perTokenRate(st, Math.abs(ts - startTs) <= Math.abs(ts - endTs) ? r?.opening : r?.closing);
  };
  const transfers: TransferRow[] = [];
  const review: ReviewRow[] = [];
  const ledger: LedgerRow[] = [];
  const failed: FailedTxRow[] = [];
  const fees: FeeRow[] = [];
  const gasByGroup = new Map<string, { count: number; eth: Dec; usd: Dec }>();
  const unpricedCounts = new Map<string, number>();
  const otherCounts = new Map<string, number>();
  // Positions and liabilities: income, fees and rebalances per key (raw units), liability rolls.
  const incomeQ = new Map<string, bigint>();
  const feesQ = new Map<string, bigint>();
  const feesUsdOf = new Map<string, Dec>();
  const incomeUsdOf = new Map<string, Dec>();
  const rebalQ = new Map<string, bigint>();
  let interestIncomeUsd = ZERO;
  let feesIncomeUsd = ZERO;
  let borrowedUsd = ZERO;
  let repaidUsd = ZERO;
  let unlinkedLiabUsd = ZERO;
  type LiabRoll = { borrowed: bigint; repaid: bigint; interest: bigint; unlinked: bigint; borrowedUsd: Dec; repaidUsd: Dec; interestUsd: Dec; unlinkedUsd: Dec; moves: number };
  const liabRolls = new Map<string, LiabRoll>();
  const liabRoll = (k: string): LiabRoll => {
    let r = liabRolls.get(k);
    if (!r) {
      r = { borrowed: BigInt(0), repaid: BigInt(0), interest: BigInt(0), unlinked: BigInt(0), borrowedUsd: ZERO, repaidUsd: ZERO, interestUsd: ZERO, unlinkedUsd: ZERO, moves: 0 };
      liabRolls.set(k, r);
    }
    return r;
  };

  const exclusionOf = (asset: string, priced: boolean): ExclusionReason => {
    if (!priced) return input.unpricedTokens.get(asset)?.exclusionReason ?? "spam_or_unlisted";
    return inScope(asset) ? "none" : "out_of_scope";
  };

  const ledgerRow = (
    g: TxGroup,
    o: {
      asset: string;
      symbol: string;
      q: Dec;
      quote: PriceQuote | null;
      priced: boolean;
      counterparty: string;
      role: Role;
      label?: string;
      flags?: string[];
      basis?: BasisSource | null;
      movementType?: MovementType;
    },
  ): LedgerRow => {
    const rate = rateNear(o.asset, g.ts);
    return {
    eventId: eventId(g.hash, o.asset, o.role),
    ts: g.ts,
    hash: g.hash,
    block: g.block,
    category: g.category,
    categoryLabel: o.label ?? CATEGORY_LABEL[g.category],
    asset: o.asset,
    symbol: o.symbol,
    qty: str(o.q),
    priceUsd: o.quote ? str(o.quote.price) : null,
    usd: o.quote ? str(o.q.mul(o.quote.price)) : null,
    priceSource: o.quote ? (o.quote.method === "conversion_estimate" ? ESTIMATE_LABEL : PRICE_SOURCE) : null,
    priceQuoteTs: o.quote?.ts ?? null,
    priceConfidence: o.quote?.confidence ?? null,
    basisSource: o.basis ?? null,
    classificationStatus: "confirmed",
    exclusionReason: exclusionOf(o.asset, o.priced),
    counterparty: o.counterparty,
    counterpartyType: o.counterparty ? input.counterpartyType(o.counterparty) : "unknown",
    venue: g.venue ?? "",
    inUniverse: o.priced,
    inScope: o.priced && inScope(o.asset),
    flags: [...g.flags, ...(o.flags ?? [])],
    movementType: o.movementType ?? "transfer",
    valuationMethod: o.quote ? (o.quote.method ?? "market_quote") : null,
    conversionRate: rate ? str(rate) : null,
    underlyingQty: rate ? str(o.q.mul(rate)) : null,
  };
  };
  const legRole = (delta: bigint) => (delta < BigInt(0) ? "out" : "in");

  // ---------- Tax rows: every lot slice that leaves the lots, and income when received ----------
  const disposals: DisposalRow[] = [];
  const incomeRows: IncomeRow[] = [];
  const eur = (usd: Dec | null, ts: number) => {
    const r = fxOf(ts);
    return usd !== null && r && r.gt(0) ? usd.div(r) : null;
  };
  const isStable = (k: string) => STABLE_SYMBOLS.has(info(k).symbol);
  const swapKind = (sold: string, bought: string[]): DisposalKind =>
    bought.length > 0 && bought.every(isStable) ? "swap_to_stable" : isStable(sold) ? "stable_to_crypto" : "swap_to_crypto";
  /** One row per lot slice taken by a disposal; proceeds split by quantity. A shortfall is a slice with unknown basis. */
  const dispose = (g: { hash: string; ts: number }, kind: DisposalKind, asset: string, c: ConsumeResult, proceedsUsd: Dec | null, evId: string) => {
    const pieces: Lot[] = [...c.slices, ...(c.shortfall.gt(0) ? [{ qty: c.shortfall, unitCost: ZERO, acquiredTs: 0, source: "unknown" as const, unitCostEur: ZERO }] : [])];
    const total = pieces.reduce((acc, x) => acc.add(x.qty), ZERO);
    if (total.isZero()) return;
    const rate = fxOf(g.ts);
    for (const x of pieces) {
      const source = x.source ?? "acquired";
      const proceeds = proceedsUsd ? proceedsUsd.mul(x.qty).div(total) : null;
      const basis = x.qty.mul(x.unitCost);
      const basisEur = x.unitCostEur != null ? x.qty.mul(x.unitCostEur) : null;
      const proceedsEur = eur(proceeds, g.ts);
      const { days, term } = holdingTerm(source === "unknown" ? null : x.acquiredTs, g.ts, source);
      disposals.push({
        eventId: evId,
        ts: g.ts,
        hash: g.hash,
        kind,
        asset,
        symbol: info(asset).symbol,
        qty: str(x.qty),
        acquiredTs: term === "unknown" ? null : x.acquiredTs,
        holdingDays: days,
        term,
        basisSource: source,
        proceedsUsd: proceeds ? str(proceeds) : null,
        basisUsd: str(basis),
        gainUsd: proceeds ? str(proceeds.sub(basis)) : null,
        fxRate: rate ? str(rate) : null,
        proceedsEur: proceedsEur ? str(proceedsEur) : null,
        basisEur: basisEur ? str(basisEur) : null,
        gainEur: proceedsEur && basisEur ? str(proceedsEur.sub(basisEur)) : null,
      });
    }
  };
  const addIncome = (g: { hash: string; ts: number }, kind: IncomeKind, asset: string, q: Dec, usd: Dec | null, evId: string) => {
    if (q.isZero()) return;
    const rate = fxOf(g.ts);
    const e = eur(usd, g.ts);
    incomeRows.push({ eventId: evId, ts: g.ts, hash: g.hash, kind, asset, symbol: info(asset).symbol, qty: str(q), usd: usd ? str(usd) : null, fxRate: rate ? str(rate) : null, eur: e ? str(e) : null });
  };

  // ---------- Position bookings: income, linked conversions, borrows, repays, rebalances ----------
  const usedIds = new Set<string>();
  /** Event id unique within the report (two links can touch the same asset in one transaction). */
  const uniqueId = (hash: string, asset: string, role: Role) => {
    let id = eventId(hash, asset, role);
    for (let i = 2; usedIds.has(id); i++) id = `${eventId(hash, asset, role)}:${i}`;
    usedIds.add(id);
    return id;
  };
  const withId = (row: LedgerRow, role: Role) => {
    row.eventId = uniqueId(row.hash, row.asset, role);
    return row;
  };

  /**
   * Income added to the lots at market value: interest realized on a supplied position or
   * fees collected from a liquidity position. Negative (a rounding wei, or a loss) leaves the lots.
   */
  const bookIncome = (g: TxGroup, k: string, raw: bigint, label: string, mt: "interest" | "fees", positionKey: string = k) => {
    if (raw === BigInt(0)) return;
    if (mt === "fees") addTo(feesQ, positionKey, raw);
    else addTo(incomeQ, k, raw);
    addTo(moved, k, mt === "fees" ? raw : BigInt(0));
    const q = qty(k, raw);
    const quote = inScope(k) ? need(k, g.ts) : quoteOf(k, g.ts);
    const v = quote ? q.mul(quote.price) : ZERO;
    if (mt === "fees") feesUsdOf.set(positionKey, (feesUsdOf.get(positionKey) ?? ZERO).add(v));
    else incomeUsdOf.set(k, (incomeUsdOf.get(k) ?? ZERO).add(v));
    const row = withId(
      ledgerRow(g, { asset: k, symbol: info(k).symbol, q, quote, priced: true, counterparty: "", role: mt === "fees" ? "income" : "interest", label, movementType: mt, flags: quote ? [] : [FLAG.priceMissing] }),
      mt === "fees" ? "income" : "interest",
    );
    ledger.push(row);
    if (!inScope(k)) return;
    rollOf(k).income += raw;
    addIncome(g, mt === "fees" ? "lp_fees" : "interest", k, q, quote ? v : null, row.eventId);
    // No price: the cost of the income is unknown, never a known zero.
    if (raw > BigInt(0)) book.add(k, q, quote?.price ?? ZERO, g.ts, quote ? "income" : "unknown");
    else {
      const c = book.consume(k, q.neg());
      holding = holding.add(v.neg().sub(c.basis));
    }
    if (mt === "fees") feesIncomeUsd = feesIncomeUsd.add(v);
    else interestIncomeUsd = interestIncomeUsd.add(v);
    if (v.abs().gte(new D("0.01"))) {
      review.push({
        ts: g.ts,
        hash: g.hash,
        category: g.category,
        categoryLabel: label,
        reason: mt === "fees" ? "Fees paid out of a Uniswap v3 position beyond the principal removed, from the Collect event." : "Interest on a supplied position, measured on-chain; added to the holdings at market value.",
        question: mt === "fees" ? REVIEW_QUESTION.fees : REVIEW_QUESTION.interest,
        details: `${fmtQty(str(q), { sign: true })} ${info(k).symbol}`,
        usd: str(v),
        eventIds: [row.eventId],
        classificationStatus: "provisional",
      });
    }
  };

  const bookConvert = (g: TxGroup, lk: PositionLink, extra: string[]) => {
    const [src, srcRaw, dst, dstRaw] = lk.direction === "in" ? [lk.asset, lk.assetQty, lk.position, lk.positionQty] : [lk.position, lk.positionQty, lk.asset, lk.assetQty];
    const st = registry.get(lk.position);
    // Interest realized inside the transaction is added to the position first (an aToken mint or burn includes it).
    bookIncome(g, lk.position, lk.interest, INTEREST_LABEL[kindOf(st ?? ({} as StakingAsset)) as keyof typeof INTEREST_LABEL] ?? "Interest on supplied position", "interest");
    addTo(converted, src, -srcRaw);
    addTo(converted, dst, dstRaw);
    const srcQ = qty(src, srcRaw);
    const dstQ = qty(dst, dstRaw);
    const srcIn = inScope(src);
    const dstIn = inScope(dst);
    const qSrc = srcIn ? need(src, g.ts) : quoteOf(src, g.ts);
    const qDst = dstIn ? need(dst, g.ts) : quoteOf(dst, g.ts);
    const value = qSrc ? srcQ.mul(qSrc.price) : qDst ? dstQ.mul(qDst.price) : null;
    const flags = [...extra];
    if (!value) flags.push(FLAG.priceMissing);
    let basis: Dec | null = null;
    let booking: ConversionRow["booking"] = "out_of_scope";
    if (srcIn && dstIn) {
      // Not a disposal: the lots move to the new token with their dates, scaled by the conversion ratio.
      booking = "carried_basis";
      const ratio = srcQ.isZero() ? new D(1) : dstQ.div(srcQ);
      const c = book.consume(src, srcQ);
      book.addSlices(
        dst,
        c.slices.map((x) => ({ ...x, qty: x.qty.mul(ratio), unitCost: x.unitCost.div(ratio), unitCostEur: x.unitCostEur != null ? x.unitCostEur.div(ratio) : x.unitCostEur })),
      );
      if (c.shortfall.gt(0)) {
        book.add(dst, c.shortfall.mul(ratio), ZERO, g.ts, "unknown");
        // A few wei short is share rounding, not a missing lot.
        if (c.shortfall.gt(DUST)) flags.push(FLAG.shortfall);
      }
      basis = c.basis;
      rollOf(src).wrapNet -= srcRaw;
      rollOf(dst).wrapNet += dstRaw;
    } else if (srcIn) {
      // The other side is outside the scope: value leaves the scope at market, no swap result.
      booking = "scope_flow";
      const c = book.consume(src, srcQ);
      const v = value ?? ZERO;
      dispose(g, "conversion_out_of_scope", src, c, value, `${g.hash}:${src}:out`);
      holding = holding.add(v.sub(c.basis));
      scopeSwaps = scopeSwaps.sub(v);
      basis = c.basis;
      if (c.shortfall.gt(DUST)) flags.push(FLAG.shortfall);
      rollOf(src).wrapNet -= srcRaw;
    } else if (dstIn) {
      booking = "scope_flow";
      const v = value ?? ZERO;
      // No price on either side: the cost of what came into scope is unknown.
      book.add(dst, dstQ, dstQ.isZero() ? ZERO : v.div(dstQ), g.ts, value ? "acquired" : "unknown");
      scopeSwaps = scopeSwaps.add(v);
      rollOf(dst).wrapNet += dstRaw;
    }
    const fromRow = withId(ledgerRow(g, { asset: src, symbol: info(src).symbol, q: srcQ.neg(), quote: quoteOf(src, g.ts), priced: true, counterparty: lk.direction === "in" ? lk.protocol : "", role: "out", flags, movementType: "conversion" }), "out");
    const toRow = withId(ledgerRow(g, { asset: dst, symbol: info(dst).symbol, q: dstQ, quote: quoteOf(dst, g.ts), priced: true, counterparty: lk.direction === "out" ? lk.protocol : "", role: "in", flags, movementType: "conversion" }), "in");
    ledger.push(fromRow, toRow);
    conversions.push({
      ts: g.ts,
      hash: g.hash,
      venue: lk.protocol || (g.venue ?? ""),
      fromAsset: src,
      fromSymbol: info(src).symbol,
      fromQty: str(srcQ),
      toAsset: dst,
      toSymbol: info(dst).symbol,
      toQty: str(dstQ),
      rate: srcQ.isZero() ? "0" : str(dstQ.div(srcQ)),
      valueUsd: value ? str(value) : null,
      basisUsd: basis ? str(basis) : null,
      booking,
      fromEventId: fromRow.eventId,
      toEventId: toRow.eventId,
      flags: [...g.flags, ...flags],
    });
    if (booking !== "out_of_scope") {
      review.push({
        ts: g.ts,
        hash: g.hash,
        category: g.category,
        categoryLabel: CATEGORY_LABEL.CONVERT,
        reason: [`Linked by the ${lk.protocol || "token"} mint or burn (or protocol event) in the same transaction; the cost basis is carried, no swap result.`, ...flags].join(" "),
        question: REVIEW_QUESTION.conversion,
        details: `${fmtQty(str(srcQ))} ${info(src).symbol} to ${fmtQty(str(dstQ))} ${info(dst).symbol}`,
        usd: str(value ?? ZERO),
        eventIds: [fromRow.eventId, toRow.eventId],
        classificationStatus: "provisional",
      });
    }
  };

  /** Interest realized on a liability inside a transaction (a debt token mint or burn includes it). */
  const bookLiabilityInterest = (g: TxGroup, k: string, raw: bigint) => {
    if (raw === BigInt(0)) return;
    const r = liabRoll(k);
    const q = qty(k, raw);
    const quote = quoteOf(k, g.ts);
    r.interest += raw;
    r.interestUsd = r.interestUsd.add(quote ? q.mul(quote.price) : ZERO);
    if (inScope(k)) addIncome(g, "interest_expense", k, q, quote ? q.mul(quote.price) : null, eventId(g.hash, k, "interest"));
    ledger.push(withId(ledgerRow(g, { asset: k, symbol: info(k).symbol, q, quote, priced: true, counterparty: "", role: "interest", label: INTEREST_LABEL[kindOf(registry.get(k)!) as keyof typeof INTEREST_LABEL] ?? "Interest on borrowed position", movementType: "interest" }), "interest"));
  };

  const bookLoan = (g: TxGroup, lk: PositionLink) => {
    const borrow = lk.kind === "borrow";
    const a = lk.asset;
    const L = lk.position;
    const q = qty(a, lk.assetQty);
    const quote = inScope(a) ? need(a, g.ts) : quoteOf(a, g.ts);
    const v = quote ? q.mul(quote.price) : ZERO;
    const flags: string[] = quote ? [] : [FLAG.priceMissing];
    addTo(moved, a, borrow ? lk.assetQty : -lk.assetQty);
    let basis: BasisSource | null = null;
    if (inScope(a)) {
      if (borrow) {
        // Borrowed funds enter the lots at market value (unknown without a price); they are not an external inflow.
        book.add(a, q, quote?.price ?? ZERO, g.ts, quote ? "acquired" : "unknown");
        rollOf(a).borrowNet += lk.assetQty;
      } else {
        const c = book.consume(a, q);
        basis = basisSource([c], startTs);
        dispose(g, "repay", a, c, quote ? v : null, eventId(g.hash, a, "out"));
        holding = holding.add(v.sub(c.basis));
        if (c.shortfall.gt(DUST)) flags.push(FLAG.shortfall);
        rollOf(a).borrowNet -= lk.assetQty;
      }
      if (inScope(L)) {
        if (borrow) borrowedUsd = borrowedUsd.add(v);
        else repaidUsd = repaidUsd.add(v);
      } else scopeSwaps = borrow ? scopeSwaps.add(v) : scopeSwaps.sub(v);
    }
    const r = liabRoll(L);
    if (borrow) {
      r.borrowed += lk.positionQty;
      r.borrowedUsd = r.borrowedUsd.add(v);
    } else {
      r.repaid += lk.positionQty;
      r.repaidUsd = r.repaidUsd.add(v);
    }
    bookLiabilityInterest(g, L, lk.interest);
    const label = borrow ? "Borrowed (adds a liability)" : "Repaid (reduces a liability)";
    ledger.push(
      withId(ledgerRow(g, { asset: a, symbol: info(a).symbol, q: borrow ? q : q.neg(), quote, priced: true, counterparty: lk.protocol, role: borrow ? "in" : "out", label, flags, basis, movementType: borrow ? "borrow" : "repay" }), borrow ? "in" : "out"),
      withId(ledgerRow(g, { asset: L, symbol: info(L).symbol, q: borrow ? qty(L, lk.positionQty) : qty(L, lk.positionQty).neg(), quote: quoteOf(L, g.ts), priced: true, counterparty: lk.protocol, role: borrow ? "borrow" : "repay", label: borrow ? "Liability opened or increased" : "Liability reduced", movementType: borrow ? "borrow" : "repay" }), borrow ? "borrow" : "repay"),
    );
  };

  const bookLink = (g: TxGroup, lk: PositionLink, extra: string[]) => {
    if (lk.kind === "convert") bookConvert(g, lk, extra);
    else if (lk.kind === "fees") bookIncome(g, lk.asset, lk.assetQty, INTEREST_LABEL.fees, "fees", lk.position);
    else bookLoan(g, lk);
  };

  /** A debt change with no matching asset leg (a liquidation, a repayment by someone else): an open question. */
  function bookUnlinkedLiability(g: TxGroup, d: { asset: string; delta: bigint; counterparty: string }) {
    const r = liabRoll(d.asset);
    const q = qty(d.asset, d.delta);
    const quote = inScope(d.asset) ? need(d.asset, g.ts) : quoteOf(d.asset, g.ts);
    const v = quote ? q.mul(quote.price) : ZERO;
    r.unlinked += d.delta;
    r.unlinkedUsd = r.unlinkedUsd.add(v);
    if (inScope(d.asset)) unlinkedLiabUsd = unlinkedLiabUsd.add(v);
    const row = withId(
      ledgerRow(g, { asset: d.asset, symbol: info(d.asset).symbol, q, quote, priced: true, counterparty: d.counterparty, role: d.delta > BigInt(0) ? "borrow" : "repay", label: "Liability change without a matching asset leg", movementType: d.delta > BigInt(0) ? "borrow" : "repay" }),
      d.delta > BigInt(0) ? "borrow" : "repay",
    );
    ledger.push(row);
    review.push({
      ts: g.ts,
      hash: g.hash,
      category: g.category,
      categoryLabel: "Unlinked liability change",
      reason: `${info(d.asset).symbol} changed by ${fmtQty(str(q), { sign: true })} with no matching asset leg in the wallet (for example a liquidation or a repayment by someone else).`,
      question: REVIEW_QUESTION.liabilityUnlinked,
      details: `${fmtQty(str(q), { sign: true })} ${info(d.asset).symbol}`,
      usd: str(v),
      eventIds: [row.eventId],
      classificationStatus: "needs_review",
    });
  }

  /** Uniswap v3: the pool moved the position between its tokens. The lots carry over at cost, no result. */
  const bookRebalance = (g: TxGroup) => {
    const outs = g.legs.filter((l) => l.delta < BigInt(0));
    const ins = g.legs.filter((l) => l.delta > BigInt(0));
    let basis = ZERO;
    let valueOut = ZERO;
    /** The slices that left the side that shrank (a shortfall is an unknown-cost slice). */
    const taken: Lot[] = [];
    let scopedOuts = 0;
    for (const l of outs) {
      addTo(rebalQ, l.asset, l.delta);
      if (!inScope(l.asset)) continue;
      const q = qty(l.asset, -l.delta);
      const c = book.consume(l.asset, q);
      scopedOuts++;
      taken.push(...c.slices, ...(c.shortfall.gt(0) ? [{ qty: c.shortfall, unitCost: ZERO, acquiredTs: g.ts, source: "unknown" as const, unitCostEur: ZERO }] : []));
      basis = basis.add(c.basis);
      valueOut = valueOut.add(q.mul(quoteOf(l.asset, g.ts)?.price ?? ZERO));
      rollOf(l.asset).rebalance += l.delta;
    }
    const inVals = ins.map((l) => qty(l.asset, l.delta).mul(quoteOf(l.asset, g.ts)?.price ?? ZERO));
    const totalIn = sum(inVals);
    const scopedIns = ins.filter((l) => inScope(l.asset));
    ins.forEach((l, i) => {
      addTo(rebalQ, l.asset, l.delta);
      if (!inScope(l.asset)) return;
      const q = qty(l.asset, l.delta);
      const share = totalIn.gt(0) ? inVals[i].div(totalIn) : new D(1).div(scopedIns.length || 1);
      const takenQty = sum(taken.map((x) => x.qty));
      if (scopedOuts === 1 && takenQty.gt(0)) {
        // Not a disposal: the lots of the side that shrank carry over with their dates and sources, scaled to
        // the quantity received and to this side's share of the basis.
        const k = q.div(takenQty);
        book.addSlices(l.asset, taken.map((x) => ({ ...x, qty: x.qty.mul(k), unitCost: x.unitCost.mul(share).div(k), unitCostEur: x.unitCostEur != null ? x.unitCostEur.mul(share).div(k) : x.unitCostEur })));
      } else book.add(l.asset, q, basis.mul(share).div(q), g.ts);
      rollOf(l.asset).rebalance += l.delta;
    });
    // Basis with nowhere to go (only one side changed, rounding) leaves the lots as a holding result.
    if (scopedIns.length === 0) holding = holding.sub(basis);
    const ids: string[] = [];
    for (const l of g.legs) {
      const row = withId(ledgerRow(g, { asset: l.asset, symbol: info(l.asset).symbol, q: qty(l.asset, l.delta), quote: quoteOf(l.asset, g.ts), priced: true, counterparty: "", role: "rebalance", label: INTEREST_LABEL.rebalance, movementType: "rebalance" }), "rebalance");
      ledger.push(row);
      ids.push(row.eventId);
    }
    const valueIn = totalIn;
    if (g.legs.some((l) => inScope(l.asset)) && valueOut.add(valueIn).gte(new D("0.01"))) {
      review.push({
        ts: g.ts,
        hash: g.hash,
        category: g.category,
        categoryLabel: CATEGORY_LABEL.REBALANCE,
        reason: "The pool price moved the liquidity between the position's two tokens; measured from the liquidity math. The cost basis is carried, no result is posted.",
        question: REVIEW_QUESTION.rebalance,
        details: g.legs.map((l) => `${fmtQty(str(qty(l.asset, l.delta)), { sign: true })} ${info(l.asset).symbol}`).join(", "),
        usd: str(valueOut),
        eventIds: ids,
        classificationStatus: "provisional",
      });
    }
  };

  for (const g of groups) {
    const extra: string[] = [];

    // Gas is paid before the call executes, so it leaves the lots first.
    let gasEth = ZERO;
    let gasUsd = ZERO;
    if (g.gasWei > BigInt(0)) {
      gasEth = fromRaw(g.gasWei, 18);
      rollOf(ETH_KEY).gas -= g.gasWei;
      const c = book.consume(ETH_KEY, gasEth);
      const q = need(ETH_KEY, g.ts);
      gasUsd = q ? gasEth.mul(q.price) : ZERO;
      gasFmv = gasFmv.add(gasUsd);
      gasEthTotal = gasEthTotal.add(gasEth);
      holding = holding.add(gasUsd.sub(c.basis));
      dispose(g, "gas", ETH_KEY, c, q ? gasUsd : null, eventId(g.hash, ETH_KEY, "gas"));
      if (c.shortfall.gt(0)) extra.push(FLAG.shortfall);
      const label = GAS_GROUP_LABEL[g.category];
      const e = gasByGroup.get(label) ?? { count: 0, eth: ZERO, usd: ZERO };
      gasByGroup.set(label, { count: e.count + 1, eth: e.eth.add(gasEth), usd: e.usd.add(gasUsd) });
      const basis = basisSource([c], startTs) ?? "shortfall";
      ledger.push(
        ledgerRow(g, { asset: ETH_KEY, symbol: "ETH", q: gasEth.neg(), quote: q, priced: true, counterparty: "", role: "gas", label: `Gas fee (${CATEGORY_LABEL[g.category]})`, flags: q ? [] : [FLAG.priceMissing], basis }),
      );
      fees.push({
        eventId: eventId(g.hash, ETH_KEY, "gas"),
        ts: g.ts,
        hash: g.hash,
        category: g.category,
        receiptStatus: g.meta?.isError ? "failed" : "success",
        gasUsed: (g.meta?.gasUsed ?? BigInt(0)).toString(),
        effectiveGasPriceWei: (g.meta?.gasPrice ?? BigInt(0)).toString(),
        feeEth: str(gasEth),
        ethPriceUsd: q ? str(q.price) : null,
        priceQuoteTs: q?.ts ?? null,
        feeUsd: q ? str(gasUsd) : null,
        basisSource: basis,
      });
    }
    const gasEventId = g.gasWei > BigInt(0) ? eventId(g.hash, ETH_KEY, "gas") : null;

    if (g.category === "FAILED") {
      failed.push({
        ts: g.ts,
        hash: g.hash,
        to: g.meta?.to ?? "",
        method: g.meta?.functionName?.split("(")[0] || g.meta?.methodId || "",
        gasEth: str(gasEth),
        gasUsd: str(gasUsd),
      });
    }

    for (const l of g.unpricedLegs) {
      unpricedCounts.set(l.asset, (unpricedCounts.get(l.asset) ?? 0) + 1);
      const meta = input.unpricedTokens.get(l.asset);
      const q = meta ? fromRaw(l.delta, meta.decimals) : new D(l.delta.toString());
      ledger.push(ledgerRow(g, { asset: l.asset, symbol: meta?.symbol ?? "?", q, quote: null, priced: false, counterparty: l.counterparty, role: legRole(l.delta) }));
    }
    for (const l of g.legs) {
      if (!info(l.asset).core) otherCounts.set(l.asset, (otherCounts.get(l.asset) ?? 0) + 1);
      // Linked groups and rebalances add their quantities per link below.
      if (!g.links && g.category !== "REBALANCE") addTo(g.category === "CONVERT" ? converted : moved, l.asset, l.delta);
      moveCount.set(l.asset, (moveCount.get(l.asset) ?? 0) + 1);
    }
    for (const d of g.liabilityLegs ?? []) {
      liabRoll(d.asset).moves++;
      if (!g.links) bookUnlinkedLiability(g, d);
    }
    // Interest Aave minted on an aToken transfer: income, not part of the transfer.
    for (const l of g.interestLegs ?? []) bookIncome(g, l.asset, l.delta, INTEREST_LABEL.aave_supply, "interest");
    if (g.gasWei > BigInt(0)) addTo(moved, ETH_KEY, -g.gasWei);

    switch (g.category) {
      case "SWAP": {
        // A CoW Swap ETH order fill sells the ETH that left the wallet when the order was placed.
        const orderOut: Leg[] = g.intent?.kind === "fill" ? [{ asset: ETH_KEY, delta: -g.intent.ethRaw, counterparty: "" }] : [];
        const outs = [...orderOut, ...g.legs.filter((l) => l.delta < BigInt(0))];
        const ins = g.legs.filter((l) => l.delta > BigInt(0));
        const outQ = outs.map((l) => qty(l.asset, abs(l.delta)));
        const inQ = ins.map((l) => qty(l.asset, l.delta));
        const outP = outs.map((l) => need(l.asset, g.ts));
        const inP = ins.map((l) => need(l.asset, g.ts));
        const outV = outs.map((_, i) => (outP[i] ? outQ[i].mul(outP[i]!.price) : null));
        const inV = ins.map((_, i) => (inP[i] ? inQ[i].mul(inP[i]!.price) : null));
        const sumIn = inV.every((v) => v) ? sum(inV as Dec[]) : null;
        const sumOut = outV.every((v) => v) ? sum(outV as Dec[]) : null;

        // Neither side fully priced: no swap result is posted and the sold basis carries to the bought legs.
        const unpricedSwap = !sumIn && !sumOut;
        let proceeds: Dec;
        if (sumIn) proceeds = sumIn;
        else if (sumOut) {
          proceeds = sumOut;
          extra.push(FLAG.boughtUnpriced);
        } else {
          proceeds = sum(inV.filter((v): v is Dec => !!v));
          extra.push(FLAG.priceMissing);
        }

        const swapLegs = [...orderOut, ...g.legs];
        const touchesScope = swapLegs.some((l) => inScope(l.asset));
        if (!touchesScope) extra.push("No asset in the report scope: listed for completeness, not in totals");
        else if (swapLegs.some((l) => !inScope(l.asset))) {
          extra.push("Other leg is outside the core scope: its value moves in or out of scope");
        }

        // Proceeds are split across sold legs by their market value.
        let basisScope = ZERO;
        let proceedsScopeOut = ZERO;
        let anyScopeOut = false;
        const consumed: ConsumeResult[] = [];
        const legBasis = new Map<string, BasisSource | null>();
        const sold: SwapLeg[] = [];
        outs.forEach((l, i) => {
          const share = sumOut && sumOut.gt(0) ? outV[i]!.div(sumOut) : new D(1).div(outs.length);
          if (inScope(l.asset)) {
            anyScopeOut = true;
            const fromOrder = orderOut.includes(l);
            // The order's ETH left the lots (and the roll-forward) when the order was placed.
            const c = fromOrder ? pendingOrders.consume(g.intent!.uid, outQ[i]) : book.consume(l.asset, outQ[i]);
            consumed.push(c);
            dispose(
              g,
              swapKind(l.asset, ins.map((x) => x.asset)),
              l.asset,
              c,
              sumIn || sumOut ? proceeds.mul(share) : null,
              fromOrder ? eventId(g.intent!.placeHash, ETH_KEY, "out") : eventId(g.hash, l.asset, "out"),
            );
            legBasis.set(l.asset, basisSource([c], startTs));
            basisScope = basisScope.add(c.basis);
            proceedsScopeOut = proceedsScopeOut.add(unpricedSwap ? c.basis : proceeds.mul(share));
            if (c.shortfall.gt(0)) extra.push(FLAG.shortfall);
            if (!fromOrder) rollOf(l.asset).swapOut += l.delta;
          }
          sold.push({ asset: l.asset, symbol: info(l.asset).symbol, qty: str(outQ[i]), usd: outV[i] ? str(outV[i]!) : null });
        });

        // Bought legs take their share of the proceeds as cost basis.
        let scopeInValue = ZERO;
        const bought: SwapLeg[] = [];
        ins.forEach((l, i) => {
          const share = sumIn && sumIn.gt(0) ? inV[i]!.div(sumIn) : new D(1).div(ins.length);
          const legCost = (unpricedSwap ? basisScope : proceeds).mul(share);
          if (inScope(l.asset)) {
            book.add(l.asset, inQ[i], legCost.div(inQ[i]), g.ts);
            rollOf(l.asset).swapIn += l.delta;
            scopeInValue = scopeInValue.add(legCost);
          }
          bought.push({ asset: l.asset, symbol: info(l.asset).symbol, qty: str(inQ[i]), usd: inV[i] ? str(inV[i]!) : null });
        });

        const realizedTx = anyScopeOut && !unpricedSwap ? proceedsScopeOut.sub(basisScope) : null;
        if (realizedTx) realized = realized.add(realizedTx);
        scopeSwaps = scopeSwaps.add(scopeInValue.sub(proceedsScopeOut));
        // A swap with no leg in scope is listed for completeness but stays out of every total.
        if (touchesScope) swapVolume = swapVolume.add(proceeds);

        let priceText = "";
        if (outs.length === 1 && ins.length === 1) {
          const sSym = info(outs[0].asset).symbol;
          const bSym = info(ins[0].asset).symbol;
          if (STABLE_SYMBOLS.has(sSym) && !STABLE_SYMBOLS.has(bSym)) {
            priceText = `1 ${bSym} = ${fmtQty(str(outQ[0].div(inQ[0])))} ${sSym}`;
          } else {
            priceText = `1 ${sSym} = ${fmtQty(str(inQ[0].div(outQ[0])))} ${bSym}`;
          }
        }

        const slices = anyScopeOut ? sliceSource(consumed, startTs) : null;
        const basisNotes: string[] = [];
        if (slices === "period" || slices === "mixed") basisNotes.push(BASIS_NOTE.historical);
        if (consumed.some((c) => c.shortfall.gt(0))) basisNotes.push(BASIS_NOTE.shortfall);
        const eventIds = [
          ...(g.intent?.kind === "fill" ? [eventId(g.intent.placeHash, ETH_KEY, "out")] : []),
          ...g.legs.map((l) => eventId(g.hash, l.asset, legRole(l.delta))),
        ];

        // A solver or filler sent the transaction: the wallet paid no gas for it.
        const solverPaid = !g.meta || g.meta.from !== input.meta.wallet.toLowerCase();
        const flags = [...g.flags, ...extra, ...(solverPaid && g.intent?.kind !== "fill" ? [FLAG.solverPaid] : [])];
        swaps.push({
          ts: g.ts,
          hash: g.hash,
          venue: g.venue ?? "",
          sold,
          bought,
          valueUsd: str(proceeds),
          priceText,
          gasEth: str(gasEth),
          gasUsd: str(gasUsd),
          costBasisUsd: anyScopeOut ? str(basisScope) : null,
          realizedUsd: realizedTx ? str(realizedTx) : null,
          basisSource: anyScopeOut ? basisSource(consumed, startTs) : null,
          resultLabel: SWAP_RESULT_LABEL[slices ?? "none"],
          basisNotes,
          eventIds,
          gasEventId,
          flags,
        });
        const reviewFlags = [...g.flags, ...extra.filter((f) => f === FLAG.shortfall || f === FLAG.priceMissing || f === FLAG.boughtUnpriced)];
        if (touchesScope && reviewFlags.length > 0) {
          review.push({
            ts: g.ts,
            hash: g.hash,
            category: g.category,
            categoryLabel: CATEGORY_LABEL.SWAP,
            reason: reviewFlags.join(". "),
            question: REVIEW_QUESTION.SWAP,
            details: `Sold ${sold.map((x) => `${fmtQty(x.qty)} ${x.symbol}`).join(" + ")} for ${bought.map((x) => `${fmtQty(x.qty)} ${x.symbol}`).join(" + ")}`,
            usd: str(proceeds),
            eventIds,
            classificationStatus: "needs_review",
          });
        }
        g.legs.forEach((l) => {
          const out = l.delta < BigInt(0);
          ledger.push(
            ledgerRow(g, {
              asset: l.asset,
              symbol: info(l.asset).symbol,
              q: qty(l.asset, l.delta),
              quote: quoteOf(l.asset, g.ts),
              priced: true,
              counterparty: l.counterparty,
              role: legRole(l.delta),
              flags: extra,
              basis: out ? (legBasis.get(l.asset) ?? null) : null,
            }),
          );
        });
        break;
      }

      case "WRAP":
      case "UNWRAP": {
        // ETH and WETH are both core assets, so a wrap is always in scope.
        const src = g.legs.find((l) => l.delta < BigInt(0))!;
        const dst = g.legs.find((l) => l.delta > BigInt(0))!;
        const q = qty(src.asset, abs(src.delta));
        const c = book.consume(src.asset, q);
        book.addSlices(dst.asset, c.slices);
        if (c.shortfall.gt(0)) {
          book.add(dst.asset, c.shortfall, ZERO, g.ts, "unknown");
          extra.push(FLAG.shortfall);
        }
        rollOf(src.asset).wrapNet += src.delta;
        rollOf(dst.asset).wrapNet += dst.delta;
        g.legs.forEach((l) =>
          ledger.push(
            ledgerRow(g, { asset: l.asset, symbol: info(l.asset).symbol, q: qty(l.asset, l.delta), quote: quoteOf(l.asset, g.ts), priced: true, counterparty: l.counterparty, role: legRole(l.delta), flags: extra }),
          ),
        );
        break;
      }

      case "CONVERT":
      case "BORROW":
      case "REPAY":
      case "POSITION": {
        for (const lk of g.links ?? []) bookLink(g, lk, extra);
        break;
      }

      case "REBALANCE": {
        bookRebalance(g);
        break;
      }

      case "ORDER": {
        // CoW Swap ETH order: the ETH waits in the order (not a disposal, not an external flow)
        // until a solver fills it (a swap at the fill) or the order expires (the lots come back).
        const it = g.intent!;
        for (const l of g.legs) {
          const q = qty(l.asset, abs(l.delta));
          let basis: BasisSource | null = null;
          if (it.kind === "place") {
            const c = book.consume(l.asset, q);
            pendingOrders.addSlices(it.uid, c.slices);
            if (c.shortfall.gt(0)) {
              pendingOrders.add(it.uid, c.shortfall, ZERO, g.ts, "unknown");
              extra.push(FLAG.shortfall);
            }
            basis = basisSource([c], startTs);
          } else {
            const c = pendingOrders.consume(it.uid, q);
            book.addSlices(l.asset, c.slices);
            if (c.shortfall.gt(0)) book.add(l.asset, c.shortfall, ZERO, g.ts, "unknown");
          }
          rollOf(l.asset).swapOut += l.delta;
          const label = it.kind === "place" ? "CoW Swap ETH order placed (ETH held until filled)" : "CoW Swap ETH order refunded";
          ledger.push(ledgerRow(g, { asset: l.asset, symbol: info(l.asset).symbol, q: qty(l.asset, l.delta), quote: quoteOf(l.asset, g.ts), priced: true, counterparty: l.counterparty, role: legRole(l.delta), label, flags: extra, basis }));
        }
        break;
      }

      case "TRANSFER_IN":
      case "INFLOW_CONTRACT":
      case "STAKING_WITHDRAWAL": {
        for (const l of g.legs) {
          const q = qty(l.asset, l.delta);
          const quote = need(l.asset, g.ts);
          const p = quote?.price ?? null;
          const flagsHere = p ? [] : [FLAG.priceMissing];
          let evidence: InflowEvidence = g.category === "TRANSFER_IN" ? "transfer" : "unresolved";
          let label = CATEGORY_LABEL[g.category];
          if (g.category === "STAKING_WITHDRAWAL") {
            evidence = q.lt(FULL_WITHDRAWAL_ETH) ? "likely_staking_rewards" : "returned_principal";
            label = evidence === "likely_staking_rewards" ? "Staking withdrawal (likely rewards)" : "Staking withdrawal (returned principal)";
          }
          const id = eventId(g.hash, l.asset, "in");
          ledger.push(ledgerRow(g, { asset: l.asset, symbol: info(l.asset).symbol, q, quote, priced: true, counterparty: l.counterparty, role: "in", label, flags: flagsHere }));
          if (!inScope(l.asset)) continue;
          const v = p ? q.mul(p) : ZERO;
          const legFlags = [...g.flags, ...flagsHere];
          book.add(l.asset, q, p ?? ZERO, g.ts, !p ? "unknown" : g.category === "TRANSFER_IN" ? "received" : "income");
          if (evidence === "likely_staking_rewards") addIncome(g, "staking_rewards", l.asset, q, p ? v : null, id);
          else if (evidence === "unresolved") addIncome(g, "unresolved_inflow", l.asset, q, p ? v : null, id);
          if (g.category === "TRANSFER_IN") {
            inEoa = inEoa.add(v);
            rollOf(l.asset).transfersIn += l.delta;
          } else {
            if (evidence === "likely_staking_rewards") inStakingRewards = inStakingRewards.add(v);
            else if (evidence === "returned_principal") inStakingPrincipal = inStakingPrincipal.add(v);
            else inContract = inContract.add(v);
            rollOf(l.asset).contractIn += l.delta;
          }
          transfers.push({
            ts: g.ts,
            hash: g.hash,
            direction: "in",
            category: g.category,
            categoryLabel: label,
            asset: l.asset,
            symbol: info(l.asset).symbol,
            qty: str(q),
            priceUsd: p ? str(p) : null,
            usd: p ? str(v) : null,
            counterparty: l.counterparty,
            counterpartyType: g.category === "STAKING_WITHDRAWAL" ? "contract" : input.counterpartyType(l.counterparty),
            basisUsd: null,
            holdingResultUsd: null,
            basisSource: null,
            evidence,
            eventId: id,
            classificationStatus: "confirmed",
            flags: legFlags,
          });
          if (g.category !== "TRANSFER_IN") {
            const from = l.counterparty === "beacon-chain" ? `beacon chain${g.validatorIndex !== undefined ? ` (validator ${g.validatorIndex})` : ""}` : shortAddr(l.counterparty);
            review.push({
              ts: g.ts,
              hash: g.hash,
              category: g.category,
              categoryLabel: label,
              reason: [REVIEW_REASON[g.category], ...legFlags].filter(Boolean).join(" "),
              question:
                g.category === "INFLOW_CONTRACT"
                  ? REVIEW_QUESTION.INFLOW_CONTRACT
                  : evidence === "likely_staking_rewards"
                    ? REVIEW_QUESTION.stakingRewards
                    : REVIEW_QUESTION.stakingPrincipal,
              details: `+${fmtQty(str(q))} ${info(l.asset).symbol} from ${from}`,
              usd: str(v),
              eventIds: [id],
              classificationStatus: "provisional",
            });
          }
        }
        break;
      }

      case "TRANSFER_OUT":
      case "OUTFLOW_CONTRACT": {
        for (const l of g.legs) {
          const q = qty(l.asset, abs(l.delta));
          const id = eventId(g.hash, l.asset, "out");
          if (!inScope(l.asset)) {
            ledger.push(ledgerRow(g, { asset: l.asset, symbol: info(l.asset).symbol, q: q.neg(), quote: quoteOf(l.asset, g.ts), priced: true, counterparty: l.counterparty, role: "out" }));
            continue;
          }
          const quote = need(l.asset, g.ts);
          const p = quote?.price ?? null;
          const c = book.consume(l.asset, q);
          const basis = basisSource([c], startTs);
          const v = p ? q.mul(p) : ZERO;
          const legExtra = [...(p ? [] : [FLAG.priceMissing]), ...(c.shortfall.gt(0) ? [FLAG.shortfall] : [])];
          const legFlags = [...g.flags, ...legExtra];
          dispose(g, g.category === "TRANSFER_OUT" ? "transfer_out" : "contract_outflow", l.asset, c, p ? v : null, id);
          holding = holding.add(v.sub(c.basis));
          if (g.category === "TRANSFER_OUT") {
            outEoa = outEoa.add(v);
            rollOf(l.asset).transfersOut += l.delta;
          } else {
            outContract = outContract.add(v);
            rollOf(l.asset).contractOut += l.delta;
          }
          transfers.push({
            ts: g.ts,
            hash: g.hash,
            direction: "out",
            category: g.category,
            categoryLabel: CATEGORY_LABEL[g.category],
            asset: l.asset,
            symbol: info(l.asset).symbol,
            qty: str(q),
            priceUsd: p ? str(p) : null,
            usd: p ? str(v) : null,
            counterparty: l.counterparty,
            counterpartyType: input.counterpartyType(l.counterparty),
            basisUsd: str(c.basis),
            holdingResultUsd: p ? str(v.sub(c.basis)) : null,
            basisSource: basis,
            evidence: null,
            eventId: id,
            classificationStatus: "confirmed",
            flags: legFlags,
          });
          ledger.push(ledgerRow(g, { asset: l.asset, symbol: info(l.asset).symbol, q: q.neg(), quote, priced: true, counterparty: l.counterparty, role: "out", flags: legExtra, basis }));
          if (g.category === "OUTFLOW_CONTRACT") {
            review.push({
              ts: g.ts,
              hash: g.hash,
              category: g.category,
              categoryLabel: CATEGORY_LABEL[g.category],
              reason: [REVIEW_REASON.OUTFLOW_CONTRACT, ...legFlags].filter(Boolean).join(" "),
              question: REVIEW_QUESTION.OUTFLOW_CONTRACT,
              details: `-${fmtQty(str(q))} ${info(l.asset).symbol} to ${shortAddr(l.counterparty)}${g.venue ? ` (${g.venue})` : ""}`,
              usd: str(v),
              eventIds: [id],
              classificationStatus: "provisional",
            });
          }
        }
        break;
      }

      default:
        break;
    }
  }

  // ---------- Staking and savings tokens: facts at both blocks and the three kinds of movement ----------
  const staking: StakingRow[] = [];
  const rateGaps: string[] = [];
  const periodGroup = (): TxGroup => ({ hash: "", block: input.meta.endBlock, ts: endTs, txIndex: 0, category: "INFLOW_CONTRACT", legs: [], unpricedLegs: [], gasWei: BigInt(0), venue: null, counterparty: null, counterpartyType: "unknown", flags: [], meta: null });
  // Liquid staking tokens and ERC-4626 vaults (the other positions have their own table).
  const stakingList = [...registry.values()].filter((x) => kindOf(x) === "staking" || kindOf(x) === "vault");
  for (const st of stakingList) {
    const k = st.key;
    if (!assets.has(k)) continue;
    const a = info(k);
    const o = input.opening[k] ?? BigInt(0);
    const cl = input.closing[k] ?? BigInt(0);
    const mv = moved.get(k) ?? BigInt(0);
    const cv = converted.get(k) ?? BigInt(0);
    const moves = moveCount.get(k) ?? 0;
    if (o === BigInt(0) && cl === BigInt(0) && moves === 0) continue;
    const rr = stakingRates.get(k);
    const failed = input.stakingRates ? !rr || rr.failed.opening || rr.failed.closing : false;
    const chk = explainDifference(st, cl - o - mv - cv - (incomeQ.get(k) ?? BigInt(0)), rr, moves);
    const facts = (raw: bigint, fact: StakingRates["opening"] | undefined, ts: number): StakingFacts => {
      const q = qty(k, raw);
      const pq = quoteOf(k, ts);
      const rate = perTokenRate(st, fact);
      return {
        qty: str(q),
        shares: fact && fact.shares !== null ? str(fromRaw(fact.shares, 18)) : null,
        conversionRate: fact ? str(new D(fact.rate)) : null,
        underlyingQty: rate ? str(q.mul(rate)) : null,
        priceUsd: pq ? str(pq.price) : null,
        usd: pq ? str(q.mul(pq.price)) : q.isZero() ? "0" : null,
        valuationMethod: pq ? (pq.method ?? "market_quote") : null,
      };
    };
    const opening = facts(o, rr?.opening, startTs);
    const closing = facts(cl, rr?.closing, endTs);
    let rateChange: Dec | null = null;
    if (st.read.kind === "rate" && rr?.opening && rr?.closing) {
      rateChange = qty(k, cl).mul(new D(rr.closing.rate).sub(new D(rr.opening.rate)));
    }
    const up = quoteOf(st.underlying, endTs);
    if (chk.rebase !== BigInt(0)) {
      const dq = qty(k, chk.rebase);
      const label = chk.evidence === "shares_unchanged" ? "Rebase (evidence: shares unchanged)" : "Rebase (evidence: share rate)";
      ledger.push(ledgerRow(periodGroup(), { asset: k, symbol: a.symbol, q: dq, quote: quoteOf(k, endTs), priced: true, counterparty: "", role: "rebase", label, movementType: "rebase" }));
    }
    if (rateChange && !rateChange.isZero()) {
      const row = ledgerRow(periodGroup(), { asset: k, symbol: a.symbol, q: ZERO, quote: null, priced: true, counterparty: "", role: "rate", label: `Rate change (${st.underlyingSymbol} per ${a.symbol}; quantity unchanged)`, movementType: "rate_change" });
      row.conversionRate = str(new D(rr!.closing!.rate));
      row.underlyingQty = str(rateChange);
      ledger.push(row);
    }
    if (failed) {
      const where = [rr?.failed.opening !== false ? `opening block ${input.meta.startBlock}` : "", rr?.failed.closing !== false ? `closing block ${input.meta.endBlock}` : ""].filter(Boolean).join(" and ");
      rateGaps.push(`${a.symbol}: the conversion rate (${st.rateSource}) could not be read at the ${where}. Values that need it show n/a.`);
      // A shares token with an unexplained difference already has its open question (closing loop).
      if (inScope(k) && chk.unexplained === BigInt(0)) {
        review.push({
          ts: endTs,
          hash: "",
          category: "INFLOW_CONTRACT",
          categoryLabel: "Conversion rate missing",
          reason: `${a.symbol}: the conversion rate could not be read, so the rate change and any estimate are not available.`,
          question: REVIEW_QUESTION.rateMissing,
          details: `${a.symbol} held or moved in the period`,
          usd: "0",
          eventIds: [],
          classificationStatus: "needs_review",
        });
      }
    }
    const types: MovementType[] = [];
    if (mv !== BigInt(0) || moves > 0) types.push("transfer");
    if (cv !== BigInt(0)) types.push("conversion");
    if (chk.rebase !== BigInt(0)) types.push("rebase");
    if (rateChange && !rateChange.isZero()) types.push("rate_change");
    staking.push({
      asset: k,
      symbol: a.symbol,
      underlying: st.underlying,
      underlyingSymbol: st.underlyingSymbol,
      kind: st.read.kind === "rate" ? "rate" : "shares",
      rateSource: st.rateSource,
      inScope: inScope(k),
      opening,
      closing,
      transferQty: str(qty(k, mv)),
      conversionQty: str(qty(k, cv)),
      rebaseQty: str(qty(k, chk.rebase)),
      rebaseEvidence: chk.evidence,
      rateChangeUnderlying: rateChange ? str(rateChange) : null,
      rateChangeUsd: rateChange && up ? str(rateChange.mul(up.price)) : null,
      valueChangeUsd: opening.usd !== null && closing.usd !== null ? str(new D(closing.usd).sub(new D(opening.usd))) : null,
      unexplainedQty: str(qty(k, chk.unexplained)),
      movementTypes: types,
    });
  }

  // Running balance of each supplied or borrowed position through the period, for the share evidence.
  const path = new Map<string, { cur: bigint; min: bigint; max: bigint }>();
  const walk = (k: string, start: bigint, delta: bigint) => {
    const p = path.get(k) ?? { cur: start, min: start, max: start };
    p.cur += delta;
    if (p.cur < p.min) p.min = p.cur;
    if (p.cur > p.max) p.max = p.cur;
    path.set(k, p);
  };
  for (const g of groups) {
    for (const l of [...(g.interestLegs ?? []), ...g.legs]) if (registry.get(l.asset)?.read.kind === "aave" || registry.get(l.asset)?.read.kind === "computed") walk(l.asset, input.opening[l.asset] ?? BigInt(0), l.delta);
    for (const l of g.liabilityLegs ?? []) walk(l.asset, liab.opening[l.asset] ?? BigInt(0), l.delta);
  }
  const pathOf = (k: string, open: bigint, close: bigint) => {
    const p = path.get(k);
    return { min: [open, close, p?.min ?? open].reduce((a, b) => (b < a ? b : a)), max: [open, close, p?.max ?? open].reduce((a, b) => (b > a ? b : a)) };
  };

  // ---------- Closing: values, rebases, unrealized, reconciliation ----------
  let v0 = ZERO;
  let v1 = ZERO;
  let lotValue = ZERO;
  let lotBasis = ZERO;
  let rebaseUsd = ZERO;
  let reconciled = true;
  const reconNotes: string[] = [];
  const rollforward: RollRow[] = [];

  for (const k of scopeKeys) {
    const a = info(k);
    const o = input.opening[k] ?? BigInt(0);
    const cl = input.closing[k] ?? BigInt(0);
    const r = rollOf(k);
    const p0 = P0(k);
    const p1 = P1(k);
    v0 = v0.add(p0 ? qty(k, o).mul(p0) : ZERO);
    v1 = v1.add(p1 ? qty(k, cl).mul(p1) : ZERO);
    let computed = BUCKETS.reduce((acc, b) => acc + r[b], o);
    let diff = cl - computed;
    const st = registry.get(k);
    const stKind = st ? kindOf(st) : null;
    if (diff !== BigInt(0) && st && (stKind === "aave_supply" || stKind === "morpho_supply")) {
      // Supplied positions: the growth backed by share evidence is interest, added to the lots at the cutoff price.
      // Aave mint and burn amounts include interest accrued since the user's last action, part of it before the
      // start date (already in the opening balance), so the evidence is checked on the period's total interest:
      // what the transactions booked plus this difference (which may then be a negative correction).
      const embedded = incomeQ.get(k) ?? BigInt(0);
      const total = diff + embedded;
      const chk = explainDifference(st, total, stakingRates.get(k), moveCount.get(k) ?? 0, pathOf(k, o, cl));
      if (total === BigInt(0) || chk.rebase !== BigInt(0)) {
        bookIncome(periodGroup(), k, diff, INTEREST_LABEL[stKind], "interest");
        computed += diff;
        diff = BigInt(0);
      }
      if (diff !== BigInt(0)) {
        review.push({
          ts: endTs,
          hash: "",
          category: "INFLOW_CONTRACT",
          categoryLabel: "Unreconciled difference",
          reason: `${a.symbol}: the balance changed by more than the transactions and the share evidence explain.`,
          question: REVIEW_QUESTION.rateMissing,
          details: `${fmtQty(str(qty(k, diff)), { sign: true })} ${a.symbol} not explained`,
          usd: str(p1 ? qty(k, diff).mul(p1) : ZERO),
          eventIds: [],
          classificationStatus: "needs_review",
        });
      }
    } else if (diff !== BigInt(0) && st && (stKind === "morpho_collateral" || stKind === "uniswap_v3")) {
      // Collateral never accrues and Uniswap sides are re-measured at the cutoff: any difference is unexplained.
      review.push({
        ts: endTs,
        hash: "",
        category: "INFLOW_CONTRACT",
        categoryLabel: "Unreconciled difference",
        reason: `${a.symbol}: the position quantity changed by more than its protocol events explain.`,
        question: REVIEW_QUESTION.rateMissing,
        details: `${fmtQty(str(qty(k, diff)), { sign: true })} ${a.symbol} not explained`,
        usd: str(p1 ? qty(k, diff).mul(p1) : ZERO),
        eventIds: [],
        classificationStatus: "needs_review",
      });
    } else if (diff !== BigInt(0) && st) {
      // Registry tokens: a rebase only with share evidence (stETH, eETH); the rest stays unexplained.
      const chk = explainDifference(st, diff, stakingRates.get(k), moveCount.get(k) ?? 0);
      if (chk.rebase !== BigInt(0)) {
        r.rebase = chk.rebase;
        computed += chk.rebase;
        const dq = qty(k, chk.rebase);
        const dv = p1 ? dq.mul(p1) : ZERO;
        rebaseUsd = rebaseUsd.add(dv);
        // A falling share rate (slashing) shrinks the balance: a loss, never rewards income.
        const fell = chk.rebase < BigInt(0);
        if (!fell) addIncome({ hash: "", ts: endTs }, "rebase", k, dq, p1 ? dv : null, eventId("", k, "rebase"));
        if (dv.abs().gte(new D("0.01"))) {
          review.push({
            ts: endTs,
            hash: "",
            category: "INFLOW_CONTRACT",
            categoryLabel: fell ? "Rebase (balance decrease)" : "Rebase",
            reason: fell
              ? "The share rate fell: the balance shrank with it (for example slashing). This is a loss, not income."
              : chk.evidence === "shares_unchanged"
                ? "Share count unchanged and the share rate rose: the balance grew from protocol rewards, so it may be income."
                : "The balance change matches the share rate change on the shares held: likely protocol rewards, so it may be income.",
            question: fell ? REVIEW_QUESTION.rebaseLoss : REVIEW_QUESTION.rebase,
            details: `${fmtQty(str(dq), { sign: true })} ${a.symbol} over the period`,
            usd: str(dv),
            eventIds: [eventId("", k, "rebase")],
            classificationStatus: "provisional",
          });
        }
      }
      diff = chk.unexplained;
      if (diff !== BigInt(0)) {
        const rr = stakingRates.get(k);
        const rateMissing = !rr || rr.failed.opening || rr.failed.closing;
        review.push({
          ts: endTs,
          hash: "",
          category: "INFLOW_CONTRACT",
          categoryLabel: "Unreconciled difference",
          reason: rateMissing
            ? `${a.symbol}: the conversion rate or share count could not be read, so the balance change cannot be explained.`
            : `${a.symbol}: the balance changed by more than transfers and share evidence explain.`,
          question: REVIEW_QUESTION.rateMissing,
          details: `${fmtQty(str(qty(k, diff)), { sign: true })} ${a.symbol} not explained`,
          usd: str(p1 ? qty(k, diff).mul(p1) : ZERO),
          eventIds: [],
          classificationStatus: "needs_review",
        });
      }
    } else if (diff !== BigInt(0) && a.rebasing) {
      // Rebasing tokens change balance with no Transfer event: show it, flag it.
      r.rebase = diff;
      computed += diff;
      const dq = qty(k, diff);
      const dv = p1 ? dq.mul(p1) : ZERO;
      rebaseUsd = rebaseUsd.add(dv);
      const id = eventId("", k, "rebase");
      addIncome({ hash: "", ts: endTs }, "rebase", k, dq, p1 ? dv : null, id);
      const period: TxGroup = { hash: "", block: input.meta.endBlock, ts: endTs, txIndex: 0, category: "INFLOW_CONTRACT", legs: [], unpricedLegs: [], gasWei: BigInt(0), venue: null, counterparty: null, counterpartyType: "unknown", flags: [], meta: null };
      ledger.push(ledgerRow(period, { asset: k, symbol: a.symbol, q: dq, quote: quoteOf(k, endTs), priced: true, counterparty: "", role: "rebase", label: "Rebase (balance change without transfer)", movementType: "rebase" }));
      // Share-based tokens leave 1-wei rounding dust; only real changes need review.
      if (dv.abs().gte(new D("0.01"))) {
        review.push({
          ts: endTs,
          hash: "",
          category: "INFLOW_CONTRACT",
          categoryLabel: "Rebase",
          reason: "Rebasing token: the balance changed without any transfer. Usually staking or lending yield, so it may be income.",
          question: REVIEW_QUESTION.rebase,
          details: `${fmtQty(str(dq), { sign: true })} ${a.symbol} over the period`,
          usd: str(dv),
          eventIds: [id],
          classificationStatus: "provisional",
        });
      }
      diff = BigInt(0);
    }
    // After the period-end interest, which is added to the lots.
    const pos = book.position(k);
    lotValue = lotValue.add(p1 ? pos.qty.mul(p1) : ZERO);
    lotBasis = lotBasis.add(pos.basis);
    if (diff !== BigInt(0)) {
      reconciled = false;
      reconNotes.push(
        `${a.symbol}: on-chain closing balance differs from the computed closing by ${fmtQty(str(qty(k, diff)), { sign: true })} ${a.symbol}. Some flow was not captured (for example a mint or burn without a Transfer event, or block rewards).`,
      );
    }
    const touched = o !== BigInt(0) || cl !== BigInt(0) || BUCKETS.some((b) => r[b] !== BigInt(0));
    if (!a.core && !touched) continue;
    rollforward.push({
      asset: k,
      symbol: a.symbol,
      core: a.core,
      opening: str(qty(k, o)),
      transfersIn: str(qty(k, r.transfersIn)),
      transfersOut: str(qty(k, r.transfersOut)),
      contractIn: str(qty(k, r.contractIn)),
      contractOut: str(qty(k, r.contractOut)),
      swapIn: str(qty(k, r.swapIn)),
      swapOut: str(qty(k, r.swapOut)),
      wrapNet: str(qty(k, r.wrapNet)),
      gas: str(qty(k, r.gas)),
      rebase: str(qty(k, r.rebase)),
      income: str(qty(k, r.income)),
      borrowNet: str(qty(k, r.borrowNet)),
      rebalance: str(qty(k, r.rebalance)),
      computedClosing: str(qty(k, computed)),
      onchainClosing: str(qty(k, cl)),
      difference: str(qty(k, diff)),
      differenceUsd: str(p1 ? qty(k, diff).mul(p1) : ZERO),
    });
  }

  // ---------- Liabilities: debt tokens and borrow positions, in underlying units ----------
  const liabilities: LiabilityRow[] = [];
  let l0 = ZERO;
  let l1 = ZERO;
  let interestExpenseUsd = ZERO;
  let liabPriceChange = ZERO;
  let liabUnexplainedUsd = ZERO;
  const liabInterestQ = new Map<string, bigint>();
  const liabUnexplainedQ = new Map<string, bigint>();
  for (const [k, a] of liab.assets) {
    const st = registry.get(k);
    const o = liab.opening[k] ?? BigInt(0);
    const cl = liab.closing[k] ?? BigInt(0);
    const r = liabRoll(k);
    // A failed protocol read (Morpho borrow) leaves the debt at 0: listed with its value n/a, like the position.
    const unread = { opening: input.positionStatus?.get(k)?.opening.status === "read_failed", closing: input.positionStatus?.get(k)?.closing.status === "read_failed" };
    if (o === BigInt(0) && cl === BigInt(0) && r.moves === 0 && !unread.opening && !unread.closing) continue;
    const scoped = inScope(k);
    const q0 = scoped ? need(k, startTs) : quoteOf(k, startTs);
    const q1 = scoped ? need(k, endTs) : quoteOf(k, endTs);
    const diff = cl - o - r.borrowed + r.repaid - r.interest - r.unlinked;
    // Debt growth backed by the scaled balance and the borrow index (Aave) or borrow shares (Morpho) is interest.
    // As for supplied positions, the evidence is checked on the period's total (the mints and burns include
    // interest from before the start date), and this difference is booked as the rest of it.
    const total = diff + r.interest;
    const ev = explainDifference(st, total, stakingRates.get(k), r.moves, pathOf(k, o, cl));
    const chk = total === BigInt(0) || ev.rebase !== BigInt(0) ? { rebase: diff, unexplained: BigInt(0) } : { rebase: BigInt(0), unexplained: diff };
    let interestRaw = r.interest;
    let interestUsd = r.interestUsd;
    let evidence: string | null = r.interest !== BigInt(0) ? "debt token mint or burn" : null;
    if (chk.rebase !== BigInt(0)) {
      interestRaw += chk.rebase;
      const dv = q1 ? qty(k, chk.rebase).mul(q1.price) : ZERO;
      interestUsd = interestUsd.add(dv);
      if (scoped) addIncome({ hash: "", ts: endTs }, "interest_expense", k, qty(k, chk.rebase), q1 ? dv : null, eventId("", k, "interest"));
      evidence = st ? (kindOf(st) === "morpho_borrow" ? "Morpho borrow shares" : "debt token scaled balance") : evidence;
      ledger.push(withId(ledgerRow(periodGroup(), { asset: k, symbol: a.symbol, q: qty(k, chk.rebase), quote: q1, priced: true, counterparty: "", role: "interest", label: INTEREST_LABEL[kindOf(st!) as keyof typeof INTEREST_LABEL] ?? "Interest on borrowed position", movementType: "interest" }), "interest"));
    }
    liabInterestQ.set(k, interestRaw);
    liabUnexplainedQ.set(k, chk.unexplained);
    const unexplainedUsd = q1 ? qty(k, chk.unexplained).mul(q1.price) : ZERO;
    if (chk.unexplained !== BigInt(0)) {
      const rr = stakingRates.get(k);
      review.push({
        ts: endTs,
        hash: "",
        category: "INFLOW_CONTRACT",
        categoryLabel: "Unreconciled liability difference",
        reason: !rr || rr.failed.opening || rr.failed.closing ? `${a.symbol}: the debt index or shares could not be read, so the change cannot be explained.` : `${a.symbol}: the debt changed by more than borrows, repays and the share evidence explain.`,
        question: !rr || rr.failed.opening || rr.failed.closing ? REVIEW_QUESTION.rateMissing : REVIEW_QUESTION.liabilityUnexplained,
        details: `${fmtQty(str(qty(k, chk.unexplained)), { sign: true })} ${a.symbol} not explained`,
        usd: str(unexplainedUsd),
        eventIds: [],
        classificationStatus: "needs_review",
      });
    }
    const u0 = q0 ? qty(k, o).mul(q0.price) : ZERO;
    const u1 = q1 ? qty(k, cl).mul(q1.price) : ZERO;
    const priceChange = u1.sub(u0).sub(r.borrowedUsd).add(r.repaidUsd).sub(interestUsd).sub(r.unlinkedUsd).sub(unexplainedUsd);
    if (scoped) {
      l0 = l0.add(u0);
      l1 = l1.add(u1);
      interestExpenseUsd = interestExpenseUsd.add(interestUsd);
      liabPriceChange = liabPriceChange.add(priceChange);
      liabUnexplainedUsd = liabUnexplainedUsd.add(unexplainedUsd);
      if (interestUsd.abs().gte(new D("0.01"))) {
        review.push({
          ts: endTs,
          hash: "",
          category: "INFLOW_CONTRACT",
          categoryLabel: "Interest on borrowed position",
          reason: `${a.symbol}: interest accrued on the debt over the period (evidence: ${evidence ?? "on-chain balance"}).`,
          question: REVIEW_QUESTION.interestExpense,
          details: `${fmtQty(str(qty(k, interestRaw)), { sign: true })} ${a.symbol} owed`,
          usd: str(interestUsd),
          eventIds: [],
          classificationStatus: "provisional",
        });
      }
    }
    liabilities.push({
      asset: k,
      assetId: a.assetId,
      symbol: a.symbol,
      protocol: st?.protocol ?? "",
      underlying: st?.underlying ?? "",
      underlyingSymbol: st?.underlyingSymbol ?? "",
      inScope: scoped,
      openingQty: str(qty(k, o)),
      openingPrice: q0 ? str(q0.price) : null,
      openingUsd: unread.opening ? null : q0 ? str(u0) : o === BigInt(0) ? "0" : null,
      closingQty: str(qty(k, cl)),
      closingPrice: q1 ? str(q1.price) : null,
      closingUsd: unread.closing ? null : q1 ? str(u1) : cl === BigInt(0) ? "0" : null,
      borrowedQty: str(qty(k, r.borrowed)),
      borrowedUsd: str(r.borrowedUsd),
      repaidQty: str(qty(k, r.repaid)),
      repaidUsd: str(r.repaidUsd),
      interestQty: str(qty(k, interestRaw)),
      interestUsd: str(interestUsd),
      interestEvidence: evidence,
      unlinkedQty: str(qty(k, r.unlinked)),
      unlinkedUsd: str(r.unlinkedUsd),
      unexplainedQty: str(qty(k, chk.unexplained)),
      unexplainedUsd: str(unexplainedUsd),
      priceChangeUsd: str(priceChange),
    });
  }

  // ---------- Positions: one row per position with its facts at both blocks ----------
  const positions: PositionRow[] = [];
  for (const st of registry.values()) {
    const kind = kindOf(st);
    if (kind === "staking") continue;
    const k = st.key;
    const isL = !!st.liability;
    if (isL ? !liab.assets.has(k) : !assets.has(k)) continue;
    const o = (isL ? liab.opening[k] : input.opening[k]) ?? BigInt(0);
    const cl = (isL ? liab.closing[k] : input.closing[k]) ?? BigInt(0);
    const moves = isL ? liabRoll(k).moves : (moveCount.get(k) ?? 0);
    const extra = input.positionStatus?.get(k);
    // A position in unsupported custody or with a failed read is listed even at zero: it is a coverage gap.
    const flagged = !!extra && [extra.opening.status, extra.closing.status].some((x) => x === "unsupported_custody" || x === "read_failed");
    if (o === BigInt(0) && cl === BigInt(0) && moves === 0 && !flagged) continue;
    const rr = stakingRates.get(k);
    const facts = (raw: bigint, fact: StakingRates["opening"] | undefined, ts: number, ex: PositionExtra | undefined, failedRate: boolean): PositionFacts => {
      const q = qty(k, raw);
      const pq = quoteOf(k, ts);
      // A failed share read, or a failed protocol read (Morpho collateral, Uniswap sides): the quantity is unknown.
      const failedRead = failedRate || ex?.status === "read_failed";
      const rate = failedRead ? null : st.read.kind === "rate" ? (fact ? new D(fact.rate) : null) : new D(1);
      return {
        qty: str(q),
        underlyingQty: rate ? str(q.mul(rate)) : null,
        shares: fact && fact.shares !== null ? str(fromRaw(fact.shares, st.read.kind === "computed" ? 0 : (st.decimals ?? 18))) : null,
        conversionRate: fact ? str(new D(fact.rate)) : null,
        priceUsd: pq ? str(pq.price) : null,
        // A failed read has no quantity to value: n/a, never a silent 0.
        usd: failedRead ? null : pq ? str(q.mul(pq.price)) : q.isZero() ? "0" : null,
        valuationMethod: pq ? (pq.method ?? "market_quote") : null,
        status: ex?.status ?? (failedRead ? "read_failed" : raw === BigInt(0) ? "not_held" : "held"),
        collectible: ex?.collectible !== undefined && ex.collectible !== null ? str(qty(k, ex.collectible)) : null,
        collectibleSource: ex?.collectibleSource ?? null,
      };
    };
    const interestRaw = isL ? (liabInterestQ.get(k) ?? BigInt(0)) : (incomeQ.get(k) ?? BigInt(0));
    const liabRow = isL ? liabilities.find((x) => x.asset === k) : undefined;
    const flow = isL ? liabRoll(k).borrowed - liabRoll(k).repaid + liabRoll(k).unlinked : (moved.get(k) ?? BigInt(0)) + (converted.get(k) ?? BigInt(0));
    const rebal = rebalQ.get(k) ?? BigInt(0);
    const unexplained = isL ? (liabUnexplainedQ.get(k) ?? BigInt(0)) : cl - o - flow - interestRaw - rebal;
    positions.push({
      asset: k,
      assetId: info(k).assetId,
      symbol: st.symbol,
      name: st.name,
      protocol: st.protocol ?? "",
      kind,
      positionId: st.positionId ?? k,
      underlying: st.underlying,
      underlyingSymbol: st.underlyingSymbol,
      liability: isL,
      inScope: inScope(k),
      // Vaults and Aave tokens are read with balanceOf: a failed rate or index read (missing evidence) leaves them
      // valued. Only a computed position (Morpho) loses its quantity with the read.
      opening: facts(o, rr?.opening, startTs, extra?.opening, st.read.kind === "computed" && !!rr?.failed.opening),
      closing: facts(cl, rr?.closing, endTs, extra?.closing, st.read.kind === "computed" && !!rr?.failed.closing),
      flowQty: str(qty(k, flow)),
      interestQty: str(qty(k, interestRaw)),
      interestUsd: isL ? (liabRow?.interestUsd ?? null) : str(incomeUsdOf.get(k) ?? ZERO),
      interestEvidence: isL ? (liabRow?.interestEvidence ?? null) : interestRaw === BigInt(0) ? null : kind === "aave_supply" ? "aToken balance" : kind === "morpho_supply" ? "Morpho supply shares" : null,
      feesQty: str(qty(k, feesQ.get(k) ?? BigInt(0))),
      feesUsd: feesUsdOf.has(k) ? str(feesUsdOf.get(k)!) : "0",
      rebalanceQty: str(qty(k, rebal)),
      unexplainedQty: str(qty(k, unexplained)),
    });
  }

  const unrealized = lotValue.sub(lotBasis);
  // History lots: part of the opening value is gain accrued before the start (0 with start-date lots).
  const openingUnrealized = historyLotsUsed ? v0.sub(openingBasis) : ZERO;
  const gapAssets = v1.sub(lotValue).sub(rebaseUsd);
  // Net value: tracked assets minus tracked liabilities. Borrows and repays move both sides equally.
  const gap = gapAssets.sub(liabUnexplainedUsd);
  const nv0 = v0.sub(l0);
  const nv1 = v1.sub(l1);
  const inflows = inEoa.add(inStakingRewards).add(inStakingPrincipal).add(inContract);
  const netExternal = inflows.sub(outEoa).sub(outContract).add(scopeSwaps);
  const periodChange = nv1.sub(nv0).sub(netExternal);

  const bridge: BridgeLine[] = [
    {
      key: "opening",
      label: `${NET_OPENING_LABEL} (start-date prices)`,
      usd: str(nv0),
      kind: "start",
      note: l0.isZero() && l1.isZero() ? undefined : `${OPENING_VALUE_LABEL} ${v0.toFixed(2)} USD minus tracked liabilities ${l0.toFixed(2)} USD.`,
    },
    { key: "inEoa", label: "Transfers in from wallets", usd: str(inEoa), kind: "delta" },
  ];
  if (!inStakingRewards.isZero()) {
    bridge.push({ key: "inStakingRewards", label: "Likely staking rewards (partial withdrawals, review)", usd: str(inStakingRewards), kind: "delta", note: "Beacon withdrawals under 32 ETH." });
  }
  if (!inStakingPrincipal.isZero()) {
    bridge.push({ key: "inStakingPrincipal", label: "Returned staking principal (full withdrawals, review)", usd: str(inStakingPrincipal), kind: "delta", note: "Beacon withdrawals of 32 ETH or more." });
  }
  bridge.push(
    { key: "inContract", label: "Unresolved inflows from contracts (review)", usd: str(inContract), kind: "delta" },
    { key: "outEoa", label: "Transfers out to wallets", usd: str(outEoa.neg()), kind: "delta" },
    { key: "outContract", label: "Provisional outflows to contracts (review)", usd: str(outContract.neg()), kind: "delta" },
  );
  if (scope === "core") {
    bridge.push({
      key: "scopeSwaps",
      label: "Swaps, conversions and loans with other tokens (net value into core assets)",
      usd: str(scopeSwaps),
      kind: "delta",
      note: "Value received from or paid to tokens and positions outside the core assets (staking tokens, DeFi positions and loans included). Their P&L is outside this report.",
    });
  }
  bridge.push(
    { key: "beforeResult", label: "Net value at opening plus net external flows", usd: str(nv0.add(netExternal)), kind: "subtotal" },
    { key: "realized", label: `Swap results vs. ${COST_METHOD_LABEL[costMethod]} basis`, usd: str(realized), kind: "delta", note: "Each swap shows whether it used period-basis or in-period lots." },
    { key: "unrealized", label: "Unrealized P&L on holdings at end", usd: str(unrealized), kind: "delta" },
    ...(openingUnrealized.isZero()
      ? []
      : [{ key: "openingUnrealized", label: "Less: unrealized P&L already accrued at opening", usd: str(openingUnrealized.neg()), kind: "delta" as const, note: "Opening value minus the history cost of the opening lots: gain from before the start date, inside the swap results and unrealized P&L above." }]),
    { key: "gas", label: "Gas fees", usd: str(gasFmv.neg()), kind: "delta" },
    {
      key: "holding",
      label: "Price change on assets sent out or spent on gas",
      usd: str(holding),
      kind: "delta",
      note: "Market value when they left the wallet minus their cost basis.",
    },
  );
  if (!rebaseUsd.isZero()) {
    bridge.push(
      rebaseUsd.lt(0)
        ? { key: "rebase", label: "Rebasing balance decrease (review)", usd: str(rebaseUsd), kind: "delta", note: "A falling share rate, for example slashing." }
        : { key: "rebase", label: "Likely yield: rebasing balance change (review)", usd: str(rebaseUsd), kind: "delta", note: "Likely staking or lending yield." },
    );
  }
  if (!interestIncomeUsd.isZero()) {
    bridge.push({ key: "interestIncome", label: "Interest on supplied positions (review)", usd: str(interestIncomeUsd), kind: "delta", note: "Aave aToken and Morpho supply growth backed by share evidence, at market value when measured." });
  }
  if (!feesIncomeUsd.isZero()) {
    bridge.push({ key: "feesIncome", label: "Fees collected from liquidity positions (review)", usd: str(feesIncomeUsd), kind: "delta", note: "Uniswap v3 collects beyond the principal removed." });
  }
  if (!interestExpenseUsd.isZero()) {
    bridge.push({ key: "interestExpense", label: "Interest on borrowed positions (review)", usd: str(interestExpenseUsd.neg()), kind: "delta", note: "Growth of the debt backed by the debt index or borrow shares." });
  }
  if (!liabPriceChange.isZero()) {
    bridge.push({ key: "liabilityPrice", label: "Price change on liabilities", usd: str(liabPriceChange.neg()), kind: "delta", note: "A debt grows in USD when the borrowed asset's price rises." });
  }
  if (!unlinkedLiabUsd.isZero()) {
    bridge.push({ key: "liabilityUnlinked", label: "Liability changes without an asset leg (review)", usd: str(unlinkedLiabUsd.neg()), kind: "delta", note: "For example a liquidation or a repayment made by someone else." });
  }
  bridge.push(
    {
      key: "gap",
      label: "Unreconciled difference",
      usd: str(gap),
      kind: "delta",
      note: "Value of on-chain balances not explained by captured flows. Should be 0.",
    },
    {
      key: "closing",
      label: `${NET_CLOSING_LABEL} (cutoff prices)`,
      usd: str(nv1),
      kind: "end",
      note: l0.isZero() && l1.isZero() ? undefined : `${CLOSING_VALUE_LABEL} ${v1.toFixed(2)} USD minus tracked liabilities ${l1.toFixed(2)} USD.`,
    },
  );

  const bridgeSum = nv0
    .add(netExternal)
    .add(realized)
    .add(unrealized)
    .sub(openingUnrealized)
    .sub(gasFmv)
    .add(holding)
    .add(rebaseUsd)
    .add(interestIncomeUsd)
    .add(feesIncomeUsd)
    .sub(interestExpenseUsd)
    .sub(liabPriceChange)
    .sub(unlinkedLiabUsd)
    .add(gap);
  if (bridgeSum.sub(nv1).abs().gt(new D("0.000001"))) {
    reconNotes.push(`Value bridge does not close: lines sum to ${bridgeSum.toFixed(2)} vs net value at cutoff ${nv1.toFixed(2)}.`);
  }

  // ---------- Balance breakdown ----------
  const activeAsset = (k: string) => {
    const r = roll.get(k);
    return (input.opening[k] ?? BigInt(0)) !== BigInt(0) || (input.closing[k] ?? BigInt(0)) !== BigInt(0) || (!!r && BUCKETS.some((b) => r[b] !== BigInt(0)));
  };
  const balanceRow = (k: string): BalanceRow => {
    const a = info(k);
    const q0 = qty(k, input.opening[k] ?? BigInt(0));
    const q1 = qty(k, input.closing[k] ?? BigInt(0));
    const p0 = P0(k);
    const p1 = P1(k);
    // A zero balance is worth 0 even without a price; a held amount without a price is n/a.
    const u0 = p0 ? q0.mul(p0) : q0.isZero() ? ZERO : null;
    const u1 = p1 ? q1.mul(p1) : q1.isZero() ? ZERO : null;
    return {
      asset: k,
      symbol: a.symbol,
      openingQty: str(q0),
      openingPrice: p0 ? str(p0) : null,
      openingUsd: u0 ? str(u0) : null,
      closingQty: str(q1),
      closingPrice: p1 ? str(p1) : null,
      closingUsd: u1 ? str(u1) : null,
      deltaQty: str(q1.sub(q0)),
      deltaUsd: u0 && u1 ? str(u1.sub(u0)) : null,
      active: activeAsset(k),
    };
  };
  const balances = coreKeys.map(balanceRow);
  const dec = (v: string | null) => new D(v ?? "0");
  // Positions in scope count toward the exposure of their underlying (liabilities subtract);
  // this mapping exists only here, so the totals still count each position once.
  const coreSymbolOf = new Map(CORE_ASSETS.map((c) => [c.key, c.symbol]));
  const exposures: ExposureRow[] = EXPOSURE_GROUPS.map((grp) => {
    const rows = balances.filter((b) => grp.symbols.includes(b.symbol));
    const s = (f: "openingQty" | "openingUsd" | "closingQty" | "closingUsd" | "deltaQty" | "deltaUsd") => sum(rows.map((r) => dec(r[f])));
    let oq = s("openingQty");
    let ou = s("openingUsd");
    let cq = s("closingQty");
    let cu = s("closingUsd");
    // A held quantity without a price makes the group's value n/a at that boundary.
    const unpriced = (qty: string | null, usd: string | null) => usd === null && !dec(qty).isZero();
    let openNa = rows.some((r) => unpriced(r.openingQty, r.openingUsd));
    let closeNa = rows.some((r) => unpriced(r.closingQty, r.closingUsd));
    // A held position whose underlying quantity is unknown (failed rate read) makes the group's quantity n/a.
    const qtyUnknown = (f: { qty: string; underlyingQty: string | null }) => f.underlyingQty === null && !dec(f.qty).isZero();
    let openQtyNa = false;
    let closeQtyNa = false;
    for (const p of positions) {
      const sym = coreSymbolOf.get(p.underlying);
      if (!p.inScope || !sym || !grp.symbols.includes(sym)) continue;
      const sign = p.liability ? -1 : 1;
      oq = oq.add(dec(p.opening.underlyingQty).mul(sign));
      cq = cq.add(dec(p.closing.underlyingQty).mul(sign));
      ou = ou.add(dec(p.opening.usd).mul(sign));
      cu = cu.add(dec(p.closing.usd).mul(sign));
      // A failed read leaves the quantity at 0 with no value: unknown, never a silent 0.
      const unread = (f: PositionFacts) => f.status === "read_failed";
      openNa ||= unread(p.opening) || unpriced(p.opening.qty, p.opening.usd);
      closeNa ||= unread(p.closing) || unpriced(p.closing.qty, p.closing.usd);
      openQtyNa ||= unread(p.opening) || qtyUnknown(p.opening);
      closeQtyNa ||= unread(p.closing) || qtyUnknown(p.closing);
    }
    return {
      label: grp.label,
      openingQty: openQtyNa ? null : str(oq),
      openingUsd: openNa ? null : str(ou),
      closingQty: closeQtyNa ? null : str(cq),
      closingUsd: closeNa ? null : str(cu),
      deltaQty: openQtyNa || closeQtyNa ? null : str(cq.sub(oq)),
      deltaUsd: openNa || closeNa ? null : str(cu.sub(ou)),
    };
  });
  const coreOpen = sum(balances.map((b) => dec(b.openingUsd)));
  const coreClose = sum(balances.map((b) => dec(b.closingUsd)));

  // Staking and savings tokens have their own table, so they are not repeated here.
  const otherTokens: OtherTokenRow[] = otherKeys
    .filter((k) => !registry.has(k))
    .map((k) => {
      const b = balanceRow(k);
      return {
        asset: k,
        symbol: info(k).symbol,
        name: info(k).name,
        openingQty: b.openingQty,
        closingQty: b.closingQty,
        openingUsd: b.openingUsd,
        closingUsd: b.closingUsd,
        movements: otherCounts.get(k) ?? 0,
        inScope: inScope(k),
      };
    })
    .filter((r) => r.movements > 0 || r.openingQty !== "0" || r.closingQty !== "0");

  const unpricedTokens: UnpricedTokenRow[] = [...input.unpricedTokens.entries()]
    .map(([k, m]) => {
      const raw = (v: bigint | undefined) => (v === undefined ? null : str(new D(v.toString()).div(new D(10).pow(m.decimals))));
      return {
        asset: k,
        symbol: m.symbol,
        name: m.name,
        movements: unpricedCounts.get(k) ?? 0,
        exclusionReason: m.exclusionReason ?? "spam_or_unlisted",
        openingQty: raw(m.openingQty),
        closingQty: raw(m.closingQty),
      };
    })
    // Moved in the period, held at either boundary (an inactive holding), or held by an unknown amount.
    .filter((r) => r.movements > 0 || r.openingQty === null || r.closingQty === null || r.openingQty !== "0" || r.closingQty !== "0")
    .sort((a, b) => b.movements - a.movements || a.symbol.localeCompare(b.symbol));

  const gasOrder = ["Swaps", "Transfers", "Wrap and unwrap", "Contract inflows and outflows", "Approvals and other calls", "Failed transactions", "Unpriced token activity", "Other"];
  const byCategory = [...gasByGroup.entries()]
    .sort((a, b) => gasOrder.indexOf(a[0]) - gasOrder.indexOf(b[0]))
    .map(([label, e]) => ({ label, txCount: e.count, eth: str(e.eth), usd: str(e.usd) }));

  // ---------- Classification status: reviewed events stay provisional or need review ----------
  review.sort((a, b) => a.ts - b.ts);
  const statusOf = new Map<string, ClassificationStatus>();
  for (const r of review) for (const id of r.eventIds) statusOf.set(id, r.classificationStatus);
  for (const l of ledger) l.classificationStatus = statusOf.get(l.eventId) ?? "confirmed";
  for (const t of transfers) t.classificationStatus = statusOf.get(t.eventId) ?? "confirmed";

  // ---------- Coverage ----------
  const partial = endTs < requestedEndTs;
  const missList = [...new Set(misses.values())];
  const coverage: CoverageCheck[] = [
    {
      key: "period",
      label: "Requested period covered",
      status: partial ? "partial" : "complete",
      detail: partial ? `Partial period, data to ${fmtDateIso(endTs)}` : `Full period to ${fmtDateIso(endTs)}`,
      count: null,
      messages: partial ? [`Partial period: the end date is today, so data runs to ${fmtDate(endTs)} UTC (block ${input.meta.endBlock}).`] : [],
    },
    ...(input.coverage ?? []),
    {
      key: "prices",
      label: "USD prices",
      status: misses.size === 0 ? "complete" : "partial",
      detail: misses.size === 0 ? `All ${lookups} needed prices found` : `${misses.size} of ${lookups} needed prices missing (${missList.join(", ")})`,
      count: misses.size,
      messages: [
        ...priceNotes,
        ...(misses.size > priceNotes.length ? [`${misses.size} price lookups found no USD price (${missList.join(", ")}). Those amounts show n/a and count as 0 in totals.`] : []),
      ],
    },
    {
      key: "unpriced_tokens",
      label: "Unpriced and unsupported tokens excluded",
      status: "complete",
      detail:
        unpricedTokens.length === 0
          ? "No excluded tokens"
          : (["unpriced", "unsupported", "spam_or_unlisted"] as const)
              .map((reason) => [reason, unpricedTokens.filter((t) => t.exclusionReason === reason).length] as const)
              .filter(([, n]) => n > 0)
              .map(([reason, n]) => `${n} ${reason}`)
              .join(", ") + " excluded from totals",
      count: unpricedTokens.length,
      messages: [],
    },
    {
      key: "conversion_rates",
      label: "Conversion rates read at both blocks",
      status: !input.stakingRates || staking.length === 0 ? "skipped" : rateGaps.length > 0 ? "partial" : "complete",
      detail: !input.stakingRates
        ? "Conversion rates not read"
        : staking.length === 0
          ? "No staking or savings tokens held or moved"
          : rateGaps.length > 0
            ? `${rateGaps.length} of ${staking.length} staking and savings tokens missing a rate`
            : `${staking.length} staking and savings tokens, rates read at both blocks`,
      count: staking.length - rateGaps.length,
      messages: rateGaps,
    },
    {
      key: "reconciliation",
      label: "Quantity reconciliation",
      status: reconNotes.length === 0 ? "complete" : "partial",
      detail: `${rollforward.filter((r) => r.difference === "0").length} of ${rollforward.length} tracked assets reconcile`,
      count: rollforward.length,
      messages: reconNotes,
    },
  ];

  // ---------- Tax summary in a nutshell ----------
  const basisFrom = input.openingLots ? "history" : "period";
  const fxAvailable = !!input.fx && fxOf(endTs) !== null;
  const closingLots: ClosingLot[] = scopeKeys.flatMap((k) =>
    book.lotsOf(k).map((l) => ({ qty: l.qty, unitCost: l.unitCost, unitCostEur: l.unitCostEur, acquiredTs: l.acquiredTs, source: l.source ?? "acquired", price: P1(k) })),
  );
  const tax = buildTaxSummary({
    method: costMethod,
    basisFrom,
    scope,
    startDate: input.meta.startDate,
    endDate: input.meta.endDate,
    startTs,
    endTs,
    disposals,
    income: incomeRows,
    fees,
    fx: fxOf,
    fxAvailable,
    closingLots,
    netValueUsd: nv1,
    // n/a when a token still held has no rate change value (a failed rate read or a missing quote), never a partial sum.
    rateChangesUsd: staking.some((r) => r.inScope && r.kind === "rate" && r.rateChangeUsd === null && !new D(r.closing.qty).isZero())
      ? null
      : staking.filter((r) => r.inScope && r.rateChangeUsd).reduce((acc, r) => acc.add(r.rateChangeUsd!), ZERO),
  });
  if (input.captureLots) input.captureLots.lots = book.snapshot();

  // ---------- Lot book at both boundaries, daily FX rates ----------
  const lotRow = (boundary: LotRow["boundary"], k: string, l: Lot, ts: number, price: Dec | null): LotRow => {
    const source = l.source ?? "acquired";
    const { days, term } = holdingTerm(source === "unknown" ? null : l.acquiredTs, ts, source);
    const cost = l.qty.mul(l.unitCost);
    const costEur = fxAvailable && l.unitCostEur != null ? l.qty.mul(l.unitCostEur) : null;
    const value = price ? l.qty.mul(price) : null;
    const rate = fxAvailable ? fxOf(ts) : null;
    const valueEur = value && rate && rate.gt(0) ? value.div(rate) : null;
    return {
      boundary,
      asset: k,
      assetId: info(k).assetId,
      symbol: info(k).symbol,
      qty: str(l.qty),
      acquiredTs: term === "unknown" ? null : l.acquiredTs,
      holdingDays: days,
      term,
      source,
      unitCostUsd: str(l.unitCost),
      costUsd: str(cost),
      unitCostEur: costEur && l.unitCostEur != null ? str(l.unitCostEur) : null,
      costEur: costEur ? str(costEur) : null,
      priceUsd: price ? str(price) : null,
      valueUsd: value ? str(value) : null,
      unrealizedUsd: value ? str(value.sub(cost)) : null,
      valueEur: valueEur ? str(valueEur) : null,
      unrealizedEur: valueEur && costEur ? str(valueEur.sub(costEur)) : null,
    };
  };
  const lots: LotRow[] = [
    ...scopeKeys.flatMap((k) => (openingBook.get(k) ?? []).map((l) => lotRow("opening", k, l, startTs, P0(k)))),
    ...scopeKeys.flatMap((k) => book.lotsOf(k).map((l) => lotRow("closing", k, l, endTs, P1(k)))),
  ];
  const fxRates: FxRateRow[] = [];
  if (fxAvailable) {
    const day = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
    const last = day(endTs);
    for (let d = day(startTs); d <= last; d = day(Date.parse(`${d}T00:00:00Z`) / 1000 + 86400)) {
      const ts = Date.parse(`${d}T12:00:00Z`) / 1000;
      const rate = fxOf(ts);
      fxRates.push({ date: d, usdPerEur: rate ? str(rate) : null, fixingDate: input.fxFixingDay?.(ts) ?? null });
    }
  }

  const report: Report = {
    meta: {
      ...input.meta,
      reportId: "",
      schemaVersion: SCHEMA_VERSION,
      requestedEndTs,
      partial,
      startBlockHash: input.meta.startBlockHash ?? null,
      endBlockHash: input.meta.endBlockHash ?? null,
      scope,
      currency: "USD",
      costMethod,
      basisFrom,
      fx: fxAvailable ? { currency: "EUR", source: FX_SOURCE } : null,
      sources: fxAvailable ? [...SOURCES, FX_SOURCE_LINE] : SOURCES,
      method: methodNotes(scope, { costMethod, basisFrom, fx: fxAvailable }),
    },
    summary: {
      openingUsd: str(v0),
      closingUsd: str(v1),
      changeUsd: str(v1.sub(v0)),
      inflowsUsd: str(inflows),
      outflowsUsd: str(outEoa.add(outContract)),
      netExternalUsd: str(netExternal),
      scopeSwapsUsd: str(scopeSwaps),
      stakingRewardsUsd: str(inStakingRewards),
      stakingPrincipalUsd: str(inStakingPrincipal),
      unresolvedInflowsUsd: str(inContract),
      transfersInUsd: str(inEoa),
      rebaseUsd: str(rebaseUsd),
      periodChangeUsd: str(periodChange),
      realizedUsd: str(realized),
      unrealizedUsd: str(unrealized),
      gasUsd: str(gasFmv),
      gasEth: str(gasEthTotal),
      swapCount: swaps.length,
      swapVolumeUsd: str(swapVolume),
      txCount: groups.length,
      reviewCount: review.length,
      liabilitiesOpeningUsd: str(l0),
      liabilitiesClosingUsd: str(l1),
      netOpeningUsd: str(nv0),
      netClosingUsd: str(nv1),
      interestIncomeUsd: str(interestIncomeUsd),
      feesIncomeUsd: str(feesIncomeUsd),
      interestExpenseUsd: str(interestExpenseUsd),
      positionCount: positions.filter((p) => !p.liability).length,
      liabilityCount: liabilities.length,
      reconciled,
      assetsReconciled: rollforward.filter((r) => r.difference === "0").length,
      assetsTracked: rollforward.length,
    },
    balances,
    balanceTotals: { openingUsd: str(coreOpen), closingUsd: str(coreClose), deltaUsd: str(coreClose.sub(coreOpen)) },
    exposures,
    rollforward,
    bridge,
    swaps,
    transfers,
    review,
    gas: { totalEth: str(gasEthTotal), totalUsd: str(gasFmv), byCategory, failed },
    fees,
    otherTokens,
    unpricedTokens,
    ledger,
    staking,
    conversions,
    positions,
    liabilities,
    disposals,
    income: incomeRows,
    tax,
    lots,
    fxRates,
    coverage,
  };
  report.meta.reportId = computeReportId(report);
  return report;
}
