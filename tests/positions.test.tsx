// Phase 3: DeFi positions. Aave V3 supply and borrow, ERC-4626 vaults (MetaMorpho), Morpho Blue
// markets, Uniswap v3 liquidity, liabilities and the net value bridge. Fixture data only: no network.
import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { MORPHO, UNISWAP_V3, morphoKey, uniswapKey } from "@/lib/config/positions";
import { STAKING_BY_KEY, ZERO_ADDRESS, type StakingAsset } from "@/lib/config/staking";
import { CORE_ASSETS, ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { D } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport, type PositionExtra, type PriceQuote } from "@/lib/engine/compute";
import { assetsPerShare, expectedMarket, toAssetsDown, toSharesDown } from "@/lib/engine/morpho";
import { normalize } from "@/lib/engine/normalize";
import { findPositions } from "@/lib/engine/positionsReport";
import {
  aaveEntries,
  custodyNote,
  isDebtLike,
  morphoEntries,
  morphoMovements,
  parseMorphoLogs,
  parseUniswapLogs,
  splitRegistry,
  uniswapEntries,
  uniswapMovements,
  uniswapStatus,
  vaultEntry,
  type Collects,
} from "@/lib/engine/positions";
import { type StakingRates, withConversionEstimates } from "@/lib/engine/staking";
import { amountsForLiquidity, MAX_TICK, MIN_TICK, sqrtRatioAtTick } from "@/lib/engine/uniswap";
import { fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { ESTIMATE_LABEL, FLAG, INTEREST_LABEL, REVIEW_QUESTION } from "@/lib/labels";
import type { UniswapFacts } from "@/lib/providers/positions";
import { coverageStatus } from "@/lib/status";
import type { CounterpartyType, CoverageCheck, EsLog, EsNftTx, EsNormalTx, EsTokenTx, Movement, Report, Scope } from "@/lib/types";
import { END_TS, EOA, START_TS, USDC, W, prices as basePrices } from "./fixtures";
import { parseCsv } from "./helpers/csv";
import { csvFacts, mismatches, pdfFacts } from "./helpers/exportFacts";
import { pdfText } from "./helpers/pdfText";

const E18 = BigInt(10) ** BigInt(18);
const e18 = (x: string) => BigInt(new D(x).mul(new D(10).pow(18)).toFixed(0));
const e6 = (x: string) => BigInt(new D(x).mul(new D(10).pow(6)).toFixed(0));
const ts = (block: number) => START_TS + (block - 100) * 12;
const flat = (s: string) => s.replace(/\s+/g, " ");
const word = (v: bigint | string) => (typeof v === "string" ? v.replace(/^0x/, "").padStart(64, "0") : v.toString(16).padStart(64, "0"));
const topicOf = (a: string) => `0x${word(a)}`;

// Fixture contracts (not real deployments: the verified addresses live in lib/config/positions.ts).
const A_USDC = "0xa000000000000000000000000000000000000001";
const A_WETH = "0xa000000000000000000000000000000000000002";
const VD_WETH = "0xa000000000000000000000000000000000000003";
const VD_USDC = "0xa000000000000000000000000000000000000004";
const VAULT = "0xbee0000000000000000000000000000000000001";
const OTHER_DEBT = "0xdeb0000000000000000000000000000000000001";
const RANDOM_CONTRACT = "0xc0de000000000000000000000000000000000001";
const STAKER = "0xe34139463ba50bd61336e0c446bd8c0867c6fe65";
const MARKET = `0x${"ab".repeat(32)}`;
const CONTRACTS = new Set([A_USDC, A_WETH, VAULT, RANDOM_CONTRACT, MORPHO.blue, UNISWAP_V3.npm, STAKER]);
const cp = (a: string): CounterpartyType => (a === EOA ? "eoa" : CONTRACTS.has(a) || a === ZERO_ADDRESS ? "contract" : "unknown");

const meta: Record<string, { symbol: string; decimals: number }> = {
  [USDC]: { symbol: "USDC", decimals: 6 },
  [WETH_ADDRESS]: { symbol: "WETH", decimals: 18 },
  [A_USDC]: { symbol: "aEthUSDC", decimals: 6 },
  [A_WETH]: { symbol: "aEthWETH", decimals: 18 },
  [VD_WETH]: { symbol: "variableDebtEthWETH", decimals: 18 },
  [VD_USDC]: { symbol: "variableDebtEthUSDC", decimals: 6 },
};
const metaOf = (a: string) => meta[a];
const RESERVES = [
  { asset: USDC, aToken: A_USDC, variableDebt: VD_USDC, stableDebt: ZERO_ADDRESS },
  { asset: WETH_ADDRESS, aToken: A_WETH, variableDebt: VD_WETH, stableDebt: ZERO_ADDRESS },
];

function tok(block: number, hash: string, contract: string, from: string, to: string, value: bigint): EsTokenTx {
  const m = meta[contract] ?? { symbol: "TKN", decimals: 18 };
  return { blockNumber: String(block), timeStamp: String(ts(block)), hash, from, to, value: value.toString(), contractAddress: contract, tokenName: m.symbol, tokenSymbol: m.symbol, tokenDecimal: String(m.decimals), transactionIndex: "0" };
}
function tx(block: number, hash: string, to: string): EsNormalTx {
  return { blockNumber: String(block), timeStamp: String(ts(block)), hash, transactionIndex: "0", from: W, to, value: "0", gasPrice: "0", gasUsed: "0", isError: "0", input: "0x", methodId: "0x" };
}

/** Market quotes: ETH and WETH 2,000 then 2,500, USDC 1. `extra` overrides (e.g. a priced debt token). */
type Market = (asset: string, t: number) => PriceQuote | null;
const market =
  (extra: Market = () => null, drop: (asset: string, t: number) => boolean = () => false): Market =>
  (asset, t) => {
    if (drop(asset, t)) return null;
    const x = extra(asset, t);
    if (x) return x;
    const p = basePrices.at(asset, t);
    return p ? { price: p, ts: t, confidence: 0.99 } : null;
  };

interface Fixture {
  entries?: StakingAsset[];
  tokens?: EsTokenTx[];
  txs?: EsNormalTx[];
  movements?: Movement[];
  opening: Record<string, bigint>;
  closing: Record<string, bigint>;
  rates?: Map<string, StakingRates>;
  collects?: Collects;
  positionStatus?: Map<string, { opening: PositionExtra; closing: PositionExtra }>;
  coverage?: CoverageCheck[];
  extra?: Market;
  /** Market quotes to remove (a price gap). */
  drop?: (asset: string, t: number) => boolean;
  scope?: Scope;
}

/** The same wiring as lib/engine/report.ts, from fetched data onwards. */
function build(f: Fixture): Report {
  const registry = new Map(STAKING_BY_KEY);
  for (const e of f.entries ?? []) registry.set(e.key, e);
  const universe = new Map(CORE_ASSETS.map((a) => [a.key, a]));
  const liab = splitRegistry(registry, universe);
  const n = normalize(W, { txs: f.txs ?? [], internals: [], tokenTransfers: f.tokens ?? [], beacon: [] });
  n.movements.push(...(f.movements ?? []));
  n.movements.sort((a, b) => a.block - b.block || a.txIndex - b.txIndex);
  const symbolOf = (k: string) => universe.get(k)?.symbol ?? liab.get(k)?.symbol ?? "?";
  const groups = groupAndClassify(n, { wallet: W, universe: new Set(universe.keys()), symbolOf, counterpartyType: cp, registry, liabilities: new Set(liab.keys()), collects: f.collects });
  const rates = f.rates ?? new Map();
  const quote = withConversionEstimates(market(f.extra, f.drop), rates, { startTs: START_TS, endTs: END_TS }, 0.9, registry);
  const pick = (src: Record<string, bigint>) => Object.fromEntries([...liab.keys()].map((k) => [k, src[k] ?? BigInt(0)]));
  return computeReport({
    scope: f.scope ?? "all",
    meta: { version: "test", generatedAt: "", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "2023-11-14", endDate: "2023-11-15", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
    assets: universe,
    unpricedTokens: new Map(),
    groups,
    opening: f.opening,
    closing: f.closing,
    prices: { at: (k, t) => quote(k, t)?.price ?? null, quote },
    counterpartyType: cp,
    coverage: f.coverage,
    stakingRates: rates,
    registry,
    liabilities: { assets: liab, opening: pick(f.opening), closing: pick(f.closing) },
    positionStatus: f.positionStatus,
  });
}

const groupOf = (r: Report, hash: string) => r.ledger.filter((l) => l.hash === hash).map((l) => l.category);
/** The bridge closes on net value with no unreconciled gap line. */
const bridgeAddsUp = (r: Report) => {
  const lines = r.bridge.filter((b) => b.kind === "start" || b.kind === "delta");
  const end = r.bridge.find((b) => b.kind === "end")!;
  const gap = r.bridge.find((b) => b.key === "gap");
  return lines.reduce((a, b) => a.add(new D(b.usd)), new D(0)).sub(new D(end.usd)).abs().lt("0.000001") && new D(end.usd).eq(r.summary.netClosingUsd) && (!gap || new D(gap.usd).isZero());
};
const allReconcile = (r: Report) => r.rollforward.every((x) => x.difference === "0");
/** Provisional contract flows and unreconciled differences (interest and conversion questions are expected). */
const provisional = (r: Report) => r.review.filter((x) => x.question === REVIEW_QUESTION.OUTFLOW_CONTRACT || x.question === REVIEW_QUESTION.INFLOW_CONTRACT || x.categoryLabel === "Unreconciled difference");
const csvOf = (r: Report, id: string) => parseCsv(zipFiles(r)[`${fileBase(r)}_${id}.csv`]);

// ---------- Aave V3 ----------

/** 1,000 USDC supplied, 500 withdrawn with 0.30 interest inside the burn, 0.20 more accrued by the cutoff. */
function aaveSupply(): Fixture {
  return {
    entries: aaveEntries(RESERVES, new Set([A_USDC]), metaOf),
    txs: [tx(110, "0xsupply", "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"), tx(150, "0xwithdraw", "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2")],
    tokens: [
      tok(110, "0xsupply", USDC, W, A_USDC, e6("1000")),
      tok(110, "0xsupply", A_USDC, ZERO_ADDRESS, W, e6("1000")),
      // Aave V3 burns amount minus the interest accrued since the last action (500 - 0.30).
      tok(150, "0xwithdraw", A_USDC, W, ZERO_ADDRESS, e6("499.7")),
      tok(150, "0xwithdraw", USDC, A_USDC, W, e6("500")),
    ],
    opening: { [USDC]: e6("1000"), [A_USDC]: BigInt(0) },
    closing: { [USDC]: e6("500"), [A_USDC]: e6("500.5") },
    // scaledBalanceOf and the normalized income (ray / 1e27) at both blocks.
    rates: new Map([[A_USDC, { opening: { rate: "1", shares: BigInt(0) }, closing: { rate: "1.0007", shares: BigInt(500149895) }, failed: { opening: false, closing: false } }]]),
  };
}

/** 1 WETH borrowed, 0.5 repaid (0.001 interest inside the burn), 0.0005 more accrued by the cutoff. */
function aaveBorrow(): Fixture {
  return {
    entries: aaveEntries(RESERVES, new Set([VD_WETH]), metaOf),
    txs: [tx(120, "0xborrow", "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"), tx(160, "0xrepay", "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2")],
    tokens: [
      tok(120, "0xborrow", VD_WETH, ZERO_ADDRESS, W, E18),
      tok(120, "0xborrow", WETH_ADDRESS, A_WETH, W, E18),
      tok(160, "0xrepay", VD_WETH, W, ZERO_ADDRESS, e18("0.499")),
      tok(160, "0xrepay", WETH_ADDRESS, W, A_WETH, e18("0.5")),
    ],
    opening: { [ETH_KEY]: BigInt(10) * E18, [WETH_ADDRESS]: BigInt(0), [VD_WETH]: BigInt(0) },
    closing: { [ETH_KEY]: BigInt(10) * E18, [WETH_ADDRESS]: e18("0.5"), [VD_WETH]: e18("0.5015") },
    rates: new Map([[VD_WETH, { opening: { rate: "1", shares: BigInt(0) }, closing: { rate: "1.002", shares: BigInt("500499001996007984") }, failed: { opening: false, closing: false } }]]),
  };
}

describe("Aave V3 supply", () => {
  const r = build(aaveSupply());

  it("links supply and withdraw, carries the cost basis and posts no swap", () => {
    expect(groupOf(r, "0xsupply").every((c) => c === "CONVERT")).toBe(true);
    expect(groupOf(r, "0xwithdraw").filter((c) => c !== "CONVERT")).toEqual([]);
    expect(r.swaps).toHaveLength(0);
    expect(r.summary.realizedUsd).toBe("0");
    expect(r.conversions.map((c) => c.booking)).toEqual(["carried_basis", "carried_basis"]);
    expect(provisional(r)).toEqual([]);
  });

  it("labels the interest, inside the burn and up to the cutoff, with its evidence", () => {
    const interest = r.ledger.filter((l) => l.movementType === "interest");
    expect(interest.every((l) => l.categoryLabel === INTEREST_LABEL.aave_supply)).toBe(true);
    expect(INTEREST_LABEL.aave_supply).toBe("Interest on supplied position (evidence: aToken balance)");
    expect(interest.reduce((a, l) => a.add(new D(l.qty)), new D(0)).toFixed()).toBe("0.5");
    expect(r.summary.interestIncomeUsd).toBe("0.5");
    const p = r.positions.find((x) => x.asset === A_USDC)!;
    expect(p).toMatchObject({ protocol: "Aave V3", kind: "aave_supply", interestQty: "0.5", interestEvidence: "aToken balance", unexplainedQty: "0" });
    expect(r.bridge.find((b) => b.key === "interestIncome")!.usd).toBe("0.5");
  });

  it("keeps net external flows unchanged and every quantity reconciled", () => {
    expect(r.summary.netExternalUsd).toBe("0");
    expect(r.summary.inflowsUsd).toBe("0");
    expect(r.transfers).toHaveLength(0);
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("counts aEthUSDC and USDC once: total = plain holdings + positions, exposure maps the receipt to USDC", () => {
    expect(r.summary.openingUsd).toBe("1000");
    expect(r.summary.closingUsd).toBe("1000.5");
    const balances = csvOf(r, "balances").filter((b) => b.counted_in_totals === "yes");
    const positions = csvOf(r, "positions").filter((p) => p.block_label === "closing" && p.counted_in_totals === "yes");
    const total = [...balances.map((b) => b.closing_usd), ...positions.map((p) => p.usd)].reduce((a, v) => a.add(new D(v || "0")), new D(0));
    expect(total.eq(r.summary.closingUsd)).toBe(true);
    const usd = r.exposures.find((x) => x.label.includes("USDC"))!;
    expect(usd.closingQty).toBe("1000.5");
    expect(usd.closingUsd).toBe("1000.5");
    expect(r.exposures.reduce((a, x) => a.add(new D(x.closingUsd!)), new D(0)).eq(r.summary.closingUsd)).toBe(true);
  });
});

describe("Aave V3 interest accrued before the start date", () => {
  // Held at the start; the in-period supply mints 100 + 5 of interest accrued since the last action,
  // most of it before the start (already in the opening balance). Index 1.01 -> 1.0102.
  const held = (closing: string): Fixture => ({
    entries: aaveEntries(RESERVES, new Set([A_USDC]), metaOf),
    txs: [tx(120, "0xsupply2", "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2")],
    tokens: [tok(120, "0xsupply2", USDC, W, A_USDC, e6("100")), tok(120, "0xsupply2", A_USDC, ZERO_ADDRESS, W, e6("105"))],
    opening: { [USDC]: e6("100"), [A_USDC]: e6("1000") },
    closing: { [USDC]: BigInt(0), [A_USDC]: e6(closing) },
    rates: new Map([[A_USDC, { opening: { rate: "1.01", shares: BigInt(990099009) }, closing: { rate: "1.0102", shares: BigInt(1089091269) }, failed: { opening: false, closing: false } }]]),
  });

  it("checks the evidence on the period total and books the cutoff difference as a correction", () => {
    const r = build(held("1100.2"));
    const p = r.positions.find((x) => x.asset === A_USDC)!;
    expect(p.interestQty).toBe("0.2");
    expect(p.unexplainedQty).toBe("0");
    expect(r.summary.interestIncomeUsd).toBe("0.2");
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("leaves growth the index cannot explain as an unreconciled difference", () => {
    const r = build(held("1110"));
    expect(r.review.some((x) => x.categoryLabel === "Unreconciled difference" && x.details.includes("aEthUSDC"))).toBe(true);
    expect(r.rollforward.find((x) => x.asset === A_USDC)!.difference).toBe("5");
  });
});

describe("Aave V3 borrow and repay", () => {
  const r = build(aaveBorrow());

  it("raises and lowers the liability; the borrowed WETH is not an inflow", () => {
    expect(groupOf(r, "0xborrow").every((c) => c === "BORROW")).toBe(true);
    expect(groupOf(r, "0xrepay").every((c) => c === "REPAY")).toBe(true);
    const l = r.liabilities.find((x) => x.asset === VD_WETH)!;
    expect(l).toMatchObject({ protocol: "Aave V3", underlyingSymbol: "WETH", openingQty: "0", borrowedQty: "1", repaidQty: "0.5", interestQty: "0.0015", closingQty: "0.5015", unexplainedQty: "0", unlinkedQty: "0" });
    expect(r.summary.inflowsUsd).toBe("0");
    expect(r.summary.outflowsUsd).toBe("0");
    expect(r.transfers).toHaveLength(0);
    expect(provisional(r)).toEqual([]);
  });

  it("values the debt at the underlying quote and closes the bridge on net value", () => {
    expect(r.summary.liabilitiesOpeningUsd).toBe("0");
    expect(r.summary.liabilitiesClosingUsd).toBe("1253.75");
    expect(r.summary.closingUsd).toBe("26250");
    expect(r.summary.netClosingUsd).toBe("24996.25");
    expect(r.summary.netOpeningUsd).toBe("20000");
    expect(new D(r.summary.interestExpenseUsd).eq("3.25")).toBe(true); // 0.001 at 2,000 + 0.0005 at 2,500
    expect(bridgeAddsUp(r)).toBe(true);
    expect(allReconcile(r)).toBe(true);
  });

  it("never lists the debt token as an asset", () => {
    expect(r.balances.some((b) => b.asset === VD_WETH)).toBe(false);
    expect(r.otherTokens.some((b) => b.asset === VD_WETH)).toBe(false);
    expect(r.rollforward.some((b) => b.asset === VD_WETH)).toBe(false);
    expect(r.positions.find((p) => p.asset === VD_WETH)!.liability).toBe(true);
  });
});

describe("debt tokens", () => {
  it("are never assets, even when the market prices them", () => {
    const r = build({ ...aaveBorrow(), extra: (a) => (a === VD_WETH ? { price: new D(9999), ts: END_TS, confidence: 0.99 } : null) });
    expect(r.summary.closingUsd).toBe("26250");
    expect(r.liabilities[0].closingPrice).toBe("2500");
    expect(r.ledger.filter((l) => l.asset === VD_WETH).every((l) => !l.inScope || l.movementType !== "transfer")).toBe(true);
  });

  it("of other lending markets are excluded as unsupported; verified ones stay liabilities", () => {
    const registry = new Map(STAKING_BY_KEY);
    for (const e of aaveEntries(RESERVES, new Set([VD_WETH]), metaOf)) registry.set(e.key, e);
    expect(isDebtLike(registry, OTHER_DEBT, { symbol: "variableDebtUSDT", name: "Spark Variable Debt USDT" })).toBe(true);
    expect(isDebtLike(registry, VD_WETH, { symbol: "variableDebtEthWETH", name: "Aave Ethereum Variable Debt WETH" })).toBe(false);
    expect(isDebtLike(registry, USDC, { symbol: "USDC", name: "USD Coin" })).toBe(false);
    const universe = new Map([[VD_WETH, { ...CORE_ASSETS[0], key: VD_WETH }]]);
    const liab = splitRegistry(registry, universe);
    expect(universe.has(VD_WETH)).toBe(false);
    expect(liab.has(VD_WETH)).toBe(true);
  });
});

// ---------- ERC-4626 vaults ----------

describe("ERC-4626 vault (MetaMorpho through the verified factory)", () => {
  const entry = vaultEntry({ key: VAULT, asset: USDC, assetDecimals: 6, source: "MetaMorpho v1.0" }, { symbol: "steakUSDC", decimals: 18 }, "USDC");
  const r = build({
    entries: [entry],
    txs: [tx(110, "0xdeposit", VAULT), tx(150, "0xredeem", VAULT)],
    tokens: [
      tok(110, "0xdeposit", USDC, W, VAULT, e6("1000")),
      tok(110, "0xdeposit", VAULT, ZERO_ADDRESS, W, e18("990")),
      tok(150, "0xredeem", VAULT, W, ZERO_ADDRESS, e18("495")),
      tok(150, "0xredeem", USDC, VAULT, W, e6("501")),
    ],
    opening: { [USDC]: e6("1000"), [VAULT]: BigInt(0) },
    closing: { [USDC]: e6("501"), [VAULT]: e18("495") },
    rates: new Map([[VAULT, { opening: { rate: "1.01", shares: null }, closing: { rate: "1.0122", shares: null }, failed: { opening: false, closing: false } }]]),
  });

  it("links the deposit and the redemption with the asset leg", () => {
    expect(groupOf(r, "0xdeposit").every((c) => c === "CONVERT")).toBe(true);
    expect(groupOf(r, "0xredeem").every((c) => c === "CONVERT")).toBe(true);
    expect(r.swaps).toHaveLength(0);
    expect(r.summary.netExternalUsd).toBe("0");
    expect(allReconcile(r)).toBe(true);
  });

  it("labels the value an estimate from the conversion rate (no market quote for the share)", () => {
    const p = r.positions.find((x) => x.asset === VAULT)!;
    expect(p).toMatchObject({ kind: "vault", protocol: "ERC-4626 (MetaMorpho v1.0)" });
    expect(p.closing.valuationMethod).toBe("conversion_estimate");
    expect(p.closing.usd).toBe("501.039");
    const rows = csvOf(r, "positions").filter((x) => x.position_id === VAULT);
    expect(rows.map((x) => x.valuation_method)).toEqual([ESTIMATE_LABEL, ESTIMATE_LABEL].slice(0, rows.filter((x) => x.valuation_method).length));
    expect(rows.find((x) => x.block_label === "closing")!.totals_file).toBe("balances.csv");
    // Counted once: through balances.csv (staking and savings rows), not again in positions.csv.
    expect(r.summary.closingUsd).toBe("1002.039");
  });
});

// ---------- Morpho Blue ----------

const log = (block: number, hash: string, name: keyof typeof MORPHO.topics, topics: string[], data: (bigint | string)[], logIndex = 0): EsLog => ({
  address: MORPHO.blue,
  topics: [MORPHO.topics[name], MARKET, ...topics],
  data: `0x${data.map(word).join("")}`,
  blockNumber: `0x${block.toString(16)}`,
  timeStamp: `0x${ts(block).toString(16)}`,
  logIndex: `0x${logIndex.toString(16)}`,
  transactionHash: hash,
  transactionIndex: "0x0",
});

function morphoFixture(): Fixture {
  const mp = { id: MARKET, loanToken: USDC, collateralToken: WETH_ADDRESS, oracle: RANDOM_CONTRACT, irm: MORPHO.adaptiveCurveIrm, lltv: BigInt("860000000000000000") };
  const caller = topicOf(W);
  const logs = [
    // Supply(id, caller, onBehalf | assets, shares): onBehalf in topic3.
    log(110, "0xmsupply", "Supply", [caller, topicOf(W)], [e6("1000"), BigInt(1000) * BigInt(10) ** BigInt(12)]),
    log(120, "0xmcoll", "SupplyCollateral", [caller, topicOf(W)], [E18]),
    // Borrow(id, onBehalf, receiver | caller, assets, shares): onBehalf in topic2.
    log(130, "0xmborrow", "Borrow", [topicOf(W), topicOf(W)], [W, e6("500"), BigInt(500) * BigInt(10) ** BigInt(12)]),
    // Withdraw of 600 shares worth 600.6 USDC: 1.00 of interest earned since the supply.
    log(150, "0xmwithdraw", "Withdraw", [topicOf(W), topicOf(W)], [W, e6("600.6"), BigInt(600) * BigInt(10) ** BigInt(12)]),
    // Somebody else's supply in the same market is ignored.
    log(150, "0xother", "Supply", [caller, topicOf(EOA)], [e6("5"), BigInt(5) * BigInt(10) ** BigInt(12)], 1),
  ];
  const events = parseMorphoLogs(logs, W);
  const movements = morphoMovements(events, new Map([[MARKET, null]]), 100, 200);
  const shares = (n: number) => BigInt(n) * BigInt(10) ** BigInt(12);
  const fact = (rate: string, s: bigint) => ({ rate, shares: s });
  return {
    entries: morphoEntries(mp, { symbol: "USDC", decimals: 6 }, { symbol: "WETH", decimals: 18 }),
    movements,
    txs: ["0xmsupply", "0xmcoll", "0xmborrow", "0xmwithdraw"].map((h, i) => tx([110, 120, 130, 150][i], h, MORPHO.blue)),
    tokens: [
      tok(110, "0xmsupply", USDC, W, MORPHO.blue, e6("1000")),
      tok(120, "0xmcoll", WETH_ADDRESS, W, MORPHO.blue, E18),
      tok(130, "0xmborrow", USDC, MORPHO.blue, W, e6("500")),
      tok(150, "0xmwithdraw", USDC, MORPHO.blue, W, e6("600.6")),
    ],
    opening: { [USDC]: e6("1000"), [WETH_ADDRESS]: E18 },
    closing: {
      [USDC]: e6("1100.6"),
      [WETH_ADDRESS]: BigInt(0),
      [morphoKey(MARKET, "supply")]: e6("400.6"),
      [morphoKey(MARKET, "collateral")]: E18,
      [morphoKey(MARKET, "borrow")]: e6("500.25"),
    },
    // Market assets per share at both blocks, with the wallet's shares (Morpho.position).
    rates: new Map([
      [morphoKey(MARKET, "supply"), { opening: fact("0.000001", BigInt(0)), closing: fact("0.0000010015", shares(400)), failed: { opening: false, closing: false } }],
      [morphoKey(MARKET, "collateral"), { opening: null, closing: null, failed: { opening: false, closing: false } }],
      [morphoKey(MARKET, "borrow"), { opening: fact("0.000001", BigInt(0)), closing: fact("0.0000010005", shares(500)), failed: { opening: false, closing: false } }],
    ]),
  };
}

describe("Morpho Blue market (supply, collateral, borrow)", () => {
  const r = build(morphoFixture());

  it("reads the wallet's events by onBehalf and links each to its asset leg", () => {
    expect(groupOf(r, "0xmsupply").every((c) => c === "CONVERT")).toBe(true);
    expect(groupOf(r, "0xmcoll").every((c) => c === "CONVERT")).toBe(true);
    expect(groupOf(r, "0xmborrow").every((c) => c === "BORROW")).toBe(true);
    expect(groupOf(r, "0xmwithdraw").every((c) => c === "CONVERT")).toBe(true);
    expect(r.ledger.some((l) => l.hash === "0xother")).toBe(false);
    expect(provisional(r)).toEqual([]);
    expect(r.summary.netExternalUsd).toBe("0");
  });

  it("books supply interest (in the withdrawal and up to the cutoff) and borrow interest with share evidence", () => {
    const supply = r.positions.find((p) => p.kind === "morpho_supply")!;
    expect(supply).toMatchObject({ protocol: "Morpho Blue", interestQty: "1.2", flowQty: "399.4", interestEvidence: "Morpho supply shares", unexplainedQty: "0" });
    expect(supply.closing.qty).toBe("400.6");
    const coll = r.positions.find((p) => p.kind === "morpho_collateral")!;
    expect(coll.closing.qty).toBe("1");
    expect(coll.closing.usd).toBe("2500");
    const debt = r.liabilities[0];
    expect(debt).toMatchObject({ borrowedQty: "500", repaidQty: "0", interestQty: "0.25", closingQty: "500.25", unexplainedQty: "0" });
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });
});

// ---------- Uniswap v3 ----------

const uniFacts = (o: Partial<UniswapFacts>): UniswapFacts => ({
  owner: W,
  token0: USDC,
  token1: WETH_ADDRESS,
  fee: 500,
  tickLower: -200000,
  tickUpper: -190000,
  liquidity: BigInt(1000),
  tick: -195000,
  amount0: BigInt(0),
  amount1: BigInt(0),
  collectible0: null,
  collectible1: null,
  tokensOwed0: BigInt(0),
  tokensOwed1: BigInt(0),
  feeSource: "static_collect",
  ...o,
});

function uniswapFixture(): Fixture {
  const npmLog = (name: keyof typeof UNISWAP_V3.topics, tokenId: number, data: bigint[], logIndex: number): EsLog => ({
    address: UNISWAP_V3.npm,
    topics: [UNISWAP_V3.topics[name], topicOf(`0x${tokenId.toString(16)}`)],
    data: `0x${data.map(word).join("")}`,
    blockNumber: "0x96",
    timeStamp: `0x${ts(150).toString(16)}`,
    logIndex: `0x${logIndex.toString(16)}`,
    transactionHash: "0xdecrease",
    transactionIndex: "0x0",
  });
  const events = parseUniswapLogs([
    // Half the liquidity removed; the price moved since the start, so the composition changed.
    npmLog("DecreaseLiquidity", 7, [BigInt(500), e6("400"), e18("0.6")], 0),
    // Collect: the principal plus 10 USDC and 0.01 WETH of fees.
    npmLog("Collect", 7, [BigInt(W), e6("410"), e18("0.61")], 1),
  ]);
  const opening = new Map([
    ["7", uniFacts({ amount0: e6("1000"), amount1: e18("0.5") })],
    ["8", uniFacts({ owner: STAKER, amount0: e6("300"), amount1: e18("0.1") })],
  ]);
  const closing = new Map([
    ["7", uniFacts({ liquidity: BigInt(500), amount0: e6("450"), amount1: e18("0.55"), collectible0: e6("2"), collectible1: e18("0.001") })],
    ["8", uniFacts({ owner: STAKER, amount0: e6("310"), amount1: e18("0.1") })],
  ]);
  const t = uniswapMovements({ wallet: W, tokenIds: ["7", "8"], opening, closing, atTransfer: new Map(), events, nftTransfers: [], startBlock: 100, endBlock: 200, endTs: END_TS });
  const m = { symbol: "USDC", decimals: 6 };
  const n = { symbol: "WETH", decimals: 18 };
  const status = new Map<string, { opening: PositionExtra; closing: PositionExtra }>();
  for (const id of ["7", "8"]) {
    for (const side of [0, 1] as const) {
      const extra = (f: UniswapFacts): PositionExtra => ({ status: uniswapStatus(f, W, false), collectible: side === 0 ? f.collectible0 : f.collectible1, collectibleSource: f.feeSource });
      status.set(uniswapKey(id, side), { opening: extra(opening.get(id)!), closing: extra(closing.get(id)!) });
    }
  }
  const note = custodyNote("8", [opening.get("8"), closing.get("8")], metaOf)!;
  return {
    entries: [...uniswapEntries("7", USDC, WETH_ADDRESS, m, n), ...uniswapEntries("8", USDC, WETH_ADDRESS, m, n)],
    movements: t.movements,
    collects: t.collects,
    txs: [tx(150, "0xdecrease", UNISWAP_V3.npm)],
    tokens: [tok(150, "0xdecrease", USDC, UNISWAP_V3.npm, W, e6("410")), tok(150, "0xdecrease", WETH_ADDRESS, UNISWAP_V3.npm, W, e18("0.61"))],
    opening: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [uniswapKey("7", 0)]: e6("1000"), [uniswapKey("7", 1)]: e18("0.5") },
    closing: { [USDC]: e6("410"), [WETH_ADDRESS]: e18("0.61"), [uniswapKey("7", 0)]: e6("450"), [uniswapKey("7", 1)]: e18("0.55") },
    positionStatus: status,
    coverage: [{ key: "positions_checked", subject: "uniswap_v3", label: "Uniswap v3 positions checked", status: "partial", detail: "2 position NFT(s) in the history, 2 read at both blocks, 1 in unsupported custody", count: 2, messages: [note] }],
  };
}

describe("Uniswap v3 position", () => {
  const f = uniswapFixture();
  const r = build(f);

  it("splits the decrease into principal, verified fees and a rebalance that carries basis", () => {
    expect(groupOf(r, "0xdecrease").every((c) => c === "POSITION")).toBe(true);
    expect(r.ledger.some((l) => l.category === "REBALANCE")).toBe(true);
    const s0 = r.positions.find((p) => p.asset === uniswapKey("7", 0))!;
    const s1 = r.positions.find((p) => p.asset === uniswapKey("7", 1))!;
    expect(s0).toMatchObject({ opening: expect.objectContaining({ qty: "1000" }), feesQty: "10", rebalanceQty: "-150", flowQty: "-400", unexplainedQty: "0" });
    expect(s0.closing.qty).toBe("450");
    expect(s1).toMatchObject({ feesQty: "0.01", rebalanceQty: "0.65", flowQty: "-0.6", unexplainedQty: "0" });
    expect(r.summary.feesIncomeUsd).toBe("30"); // 10 USDC + 0.01 WETH at 2,000
    expect(r.ledger.filter((l) => l.movementType === "fees").every((l) => l.categoryLabel === INTEREST_LABEL.fees)).toBe(true);
    expect(r.swaps).toHaveLength(0);
    expect(r.summary.netExternalUsd).toBe("0");
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("shows uncollected fees from the static collect without counting them", () => {
    const s0 = r.positions.find((p) => p.asset === uniswapKey("7", 0))!;
    expect(s0.closing).toMatchObject({ collectible: "2", collectibleSource: "static_collect", status: "held" });
    expect(r.summary.closingUsd).toBe(new D(410).add(new D("0.61").mul(2500)).add(450).add(new D("0.55").mul(2500)).toFixed());
  });

  it("flags the staked NFT as unsupported custody in the coverage, listed and not counted", () => {
    const staked = r.positions.filter((p) => p.positionId === "8");
    expect(staked.map((p) => p.closing.status)).toEqual(["unsupported_custody", "unsupported_custody"]);
    expect(staked.every((p) => p.closing.qty === "0")).toBe(true);
    expect(coverageStatus(r).level).toBe("Partial");
    expect(r.coverage.find((c) => c.subject === "uniswap_v3")!.messages[0]).toBe(
      "Uniswap v3 position #8 is held by UniswapV3Staker (unsupported custody): read and listed, not counted; 310 USDC and 0.1 WETH in the liquidity are not counted.",
    );
    expect(uniswapStatus(uniFacts({ owner: EOA }), W, false)).toBe("not_held");
    expect(uniswapStatus(null, W, true)).toBe("read_failed");
  });
});

// ---------- Unmatched contract flows ----------

describe("a contract outflow that matches no supported position", () => {
  it("stays a provisional outflow with its question and counts in net external flows", () => {
    const f = aaveSupply();
    const r = build({ ...f, txs: [...f.txs!, tx(170, "0xmystery", RANDOM_CONTRACT)], tokens: [...f.tokens!, tok(170, "0xmystery", USDC, W, RANDOM_CONTRACT, e6("100"))], closing: { ...f.closing, [USDC]: e6("400") } });
    const q = r.review.find((x) => x.hash === "0xmystery")!;
    expect(q.category).toBe("OUTFLOW_CONTRACT");
    expect(q.classificationStatus).toBe("provisional");
    expect(q.question).toBe(REVIEW_QUESTION.OUTFLOW_CONTRACT);
    expect(r.summary.netExternalUsd).toBe("-100");
    expect(groupOf(r, "0xsupply").every((c) => c === "CONVERT")).toBe(true);
  });
});

// ---------- Exports ----------

describe("exports with positions and liabilities", () => {
  const borrow = aaveBorrow();
  const uni = uniswapFixture();
  const r = build({
    entries: [...borrow.entries!, ...uni.entries!],
    txs: [...borrow.txs!, ...uni.txs!],
    tokens: [...borrow.tokens!, ...uni.tokens!],
    movements: uni.movements,
    collects: uni.collects,
    opening: { ...uni.opening, ...borrow.opening, [WETH_ADDRESS]: BigInt(0) },
    closing: { ...uni.closing, ...borrow.closing, [WETH_ADDRESS]: e18("1.11") },
    rates: borrow.rates,
    positionStatus: uni.positionStatus,
    coverage: [
      { key: "positions_checked", subject: "aave_v3", label: "Aave V3 positions checked", status: "complete", detail: "2 reserves read", count: 1, messages: [] },
      ...uni.coverage!,
    ],
  });

  it("is schema 7 with positions.csv and liabilities.csv in the manifest", () => {
    expect(r.meta.schemaVersion).toBe(7);
    const files = zipFiles(r);
    const manifest = JSON.parse(files[`${fileBase(r)}_manifest.json`]);
    const roles = Object.fromEntries((manifest.files as { file: string; role: string }[]).map((x) => [x.file.replace(`${fileBase(r)}_`, ""), x.role]));
    expect(roles["positions.csv"]).toBe("per_position_per_block");
    expect(roles["liabilities.csv"]).toBe("per_liability");
    expect(manifest.coverage.filter((c: CoverageCheck) => c.key === "positions_checked").map((c: CoverageCheck) => [c.subject, c.status])).toEqual([
      ["aave_v3", "complete"],
      ["uniswap_v3", "partial"],
    ]);
    const positions = csvOf(r, "positions");
    expect(positions).toHaveLength(r.positions.length * 2);
    expect(positions.filter((p) => p.block_label === "opening").every((p) => p.fees_qty === "" && p.interest_qty === "")).toBe(true);
    const liab = csvOf(r, "liabilities");
    expect(liab).toHaveLength(1);
    expect(liab[0]).toMatchObject({ asset: "variableDebtEthWETH", borrowed_qty: "1", repaid_qty: "0.5", interest_qty: "0.0015", closing_qty: "0.5015", closing_usd: "1253.75" });
    const sum = Object.fromEntries(csvOf(r, "summary").map((x) => [x.field, x.value]));
    expect(sum.tracked_liabilities_cutoff_usd).toBe("1253.75");
    expect(new D(sum.net_value_cutoff_usd).eq(new D(sum.tracked_assets_cutoff_usd).sub(sum.tracked_liabilities_cutoff_usd))).toBe(true);
    const roll = csvOf(r, "rollforward");
    expect(Object.keys(roll[0])).toEqual(expect.arrayContaining(["income", "borrow_net", "rebalance"]));
  });

  it("PDF and CSV agree on the headlines, liabilities and the positions checked", async () => {
    const text = pdfText(await renderToBuffer(<ReportPdf r={r} />));
    const files = zipFiles(r);
    const pdf = pdfFacts(text);
    const csv = csvFacts(files[`${fileBase(r)}_summary.csv`]);
    expect(pdf.liabilitiesCents).toBeDefined();
    expect(pdf.netClosingCents).toBeDefined();
    expect(pdf.openingCents).toBeDefined();
    expect(mismatches(csv, pdf)).toEqual([]);
    const t = flat(text);
    expect(t).toContain("Tracked liabilities (1)");
    expect(t).toContain("DeFi positions");
    expect(t).toContain("Uniswap v3 positions checked partial");
    expect(t).toContain("Aave V3 positions checked complete");
    expect(t).toContain("Unsupported custody");
    expect(t).toContain("Net value at cutoff");
  }, 60_000);

  it("gives position keys their position asset id in every CSV, never a fake erc20 id or token address", () => {
    for (const rep of [r, build(morphoFixture())]) {
      const ids = new Map([...rep.positions, ...rep.liabilities].map((p) => [p.asset, p.assetId]));
      expect(rep.ledger.some((l) => ids.has(l.asset) && !l.asset.startsWith("0x"))).toBe(true);
      for (const [name, content] of Object.entries(zipFiles(rep))) {
        if (!name.endsWith(".csv")) continue;
        for (const row of parseCsv(content))
          for (const [col, v] of Object.entries(row)) {
            if (col.endsWith("asset_id")) expect(v, `${name} ${col}`).not.toMatch(/erc20:(?!0x[0-9a-f]{40}$)/);
            if (col.endsWith("token_address")) expect(v, `${name} ${col}`).toMatch(/^(0x[0-9a-f]{40})?$/);
          }
      }
      const ledger = csvOf(rep, "ledger");
      rep.ledger.forEach((l, i) => {
        if (ids.has(l.asset)) expect(ledger[i].asset_id).toBe(ids.get(l.asset));
      });
    }
  });
});

// ---------- Math ----------

describe("position math", () => {
  it("Uniswap TickMath and liquidity amounts", () => {
    expect(sqrtRatioAtTick(0)).toBe(BigInt(2) ** BigInt(96));
    expect(sqrtRatioAtTick(MIN_TICK)).toBe(BigInt("4295128739"));
    expect(sqrtRatioAtTick(MAX_TICK)).toBe(BigInt("1461446703485210103287273052203988822378723970342"));
    const L = BigInt(10) ** BigInt(18);
    const p = sqrtRatioAtTick(0);
    // Below the range: all token0; above: all token1; inside: both.
    expect(amountsForLiquidity(p, 10, 20, L).amount1).toBe(BigInt(0));
    expect(amountsForLiquidity(p, -20, -10, L).amount0).toBe(BigInt(0));
    const inside = amountsForLiquidity(p, -10, 10, L);
    expect(inside.amount0 > BigInt(0) && inside.amount1 > BigInt(0)).toBe(true);
    // Symmetric range around tick 0: the two amounts are equal up to rounding.
    expect(inside.amount0 - inside.amount1 <= BigInt(1) && inside.amount1 - inside.amount0 <= BigInt(1)).toBe(true);
  });

  it("Morpho share math with virtual shares and accrued interest", () => {
    expect(toAssetsDown(BigInt(10) ** BigInt(12), e6("1000"), BigInt(1000) * BigInt(10) ** BigInt(12))).toBe(BigInt(1000000));
    expect(toSharesDown(e6("1"), e6("1000"), BigInt(1000) * BigInt(10) ** BigInt(12))).toBe(BigInt(10) ** BigInt(12));
    expect(assetsPerShare(BigInt(999999), BigInt(10) ** BigInt(12) - BigInt(10) ** BigInt(6))).toBe("0.000001");
    const m = { totalSupplyAssets: e6("1000"), totalSupplyShares: BigInt(10) ** BigInt(15), totalBorrowAssets: e6("500"), totalBorrowShares: BigInt(5) * BigInt(10) ** BigInt(14), lastUpdate: BigInt(0), fee: BigInt(10) ** BigInt(17) };
    const next = expectedMarket(m, BigInt(1585489599), BigInt(86400 * 365));
    expect(next.totalBorrowAssets > m.totalBorrowAssets).toBe(true);
    expect(next.totalSupplyAssets - m.totalSupplyAssets).toBe(next.totalBorrowAssets - m.totalBorrowAssets);
    expect(next.totalSupplyShares > m.totalSupplyShares).toBe(true); // fee shares minted
    expect(expectedMarket(m, null, BigInt(100))).toBe(m);
  });
});

// ---------- Bug hunt 3: booking and disclosure ----------

describe("bug hunt 3: positions and liabilities booking", () => {
  /** A Morpho market held at the start (1,000 USDC supplied, 1 WETH collateral, 500 USDC borrowed) whose closing read failed. */
  function morphoFailedClose(): Fixture {
    const mp = { id: MARKET, loanToken: USDC, collateralToken: WETH_ADDRESS, oracle: RANDOM_CONTRACT, irm: MORPHO.adaptiveCurveIrm, lltv: BigInt("860000000000000000") };
    const entries = morphoEntries(mp, { symbol: "USDC", decimals: 6 }, { symbol: "WETH", decimals: 18 });
    const [sup, col, bor] = entries.map((e) => e.key);
    const shares = (n: number) => BigInt(n) * BigInt(10) ** BigInt(12);
    const st = (closing: "read_failed") => ({ opening: { status: "held" as const }, closing: { status: closing } });
    return {
      entries,
      // As findPositions: a failed read leaves the quantity at 0 and the status read_failed; only supply and borrow have share facts.
      opening: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [sup]: e6("1000"), [col]: E18, [bor]: e6("500") },
      closing: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [sup]: BigInt(0), [col]: BigInt(0), [bor]: BigInt(0) },
      rates: new Map([
        [sup, { opening: { rate: "0.000001", shares: shares(1000) }, closing: null, failed: { opening: false, closing: true } }],
        [bor, { opening: { rate: "0.000001", shares: shares(500) }, closing: null, failed: { opening: false, closing: true } }],
      ]),
      positionStatus: new Map([[sup, st("read_failed")], [col, st("read_failed")], [bor, st("read_failed")]]),
    };
  }

  it("a failed position read shows n/a in positions, liabilities and exposures, never a silent 0", () => {
    const r = build(morphoFailedClose());
    const col = r.positions.find((p) => p.kind === "morpho_collateral")!;
    expect(col.closing.status).toBe("read_failed");
    expect(col.closing.usd).toBeNull();
    const debt = r.liabilities.find((x) => x.asset === morphoKey(MARKET, "borrow"))!;
    expect(debt.closingUsd).toBeNull();
    const eth = r.exposures.find((x) => x.label.startsWith("ETH exposure"))!;
    const usd = r.exposures.find((x) => x.label.startsWith("USD stablecoins"))!;
    expect(eth.closingUsd).toBeNull();
    expect(usd.closingUsd).toBeNull();
    expect(usd.closingQty).toBeNull();
  });

  it("links a batch that supplies and borrows (or withdraws and repays) the same asset, with no swap result", () => {
    const entries = aaveEntries(RESERVES, new Set([A_WETH, VD_WETH]), metaOf);
    const POOL_V3 = "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2";
    // 5 WETH held; one batch borrows 5 WETH and supplies 10: only 5 WETH leaves the wallet, net.
    const loop = build({
      entries,
      txs: [tx(150, "0xloop", POOL_V3)],
      tokens: [
        tok(150, "0xloop", VD_WETH, ZERO_ADDRESS, W, BigInt(5) * E18),
        tok(150, "0xloop", WETH_ADDRESS, A_WETH, W, BigInt(5) * E18),
        tok(150, "0xloop", WETH_ADDRESS, W, A_WETH, BigInt(10) * E18),
        tok(150, "0xloop", A_WETH, ZERO_ADDRESS, W, BigInt(10) * E18),
      ],
      opening: { [WETH_ADDRESS]: BigInt(5) * E18, [A_WETH]: BigInt(0), [VD_WETH]: BigInt(0) },
      closing: { [WETH_ADDRESS]: BigInt(0), [A_WETH]: BigInt(10) * E18, [VD_WETH]: BigInt(5) * E18 },
    });
    expect(groupOf(loop, "0xloop").every((c) => c === "POSITION")).toBe(true);
    expect(loop.swaps).toHaveLength(0);
    expect(loop.summary.realizedUsd).toBe("0");
    expect(loop.summary.netExternalUsd).toBe("0");
    expect(loop.liabilities[0]).toMatchObject({ borrowedQty: "5", unlinkedQty: "0" });
    // The borrowed WETH funds half of the supply: its lots carry, no shortfall.
    expect(loop.conversions.map((c) => [c.fromQty, c.toQty, c.flags.includes(FLAG.shortfall)])).toEqual([["10", "10", false]]);
    expect(allReconcile(loop)).toBe(true);
    expect(bridgeAddsUp(loop)).toBe(true);

    // The unwind: withdraw 10 WETH and repay the 5 WETH debt in one batch.
    const unwind = build({
      entries,
      txs: [tx(150, "0xunwind", POOL_V3)],
      tokens: [
        tok(150, "0xunwind", A_WETH, W, ZERO_ADDRESS, BigInt(10) * E18),
        tok(150, "0xunwind", WETH_ADDRESS, A_WETH, W, BigInt(10) * E18),
        tok(150, "0xunwind", WETH_ADDRESS, W, A_WETH, BigInt(5) * E18),
        tok(150, "0xunwind", VD_WETH, W, ZERO_ADDRESS, BigInt(5) * E18),
      ],
      opening: { [WETH_ADDRESS]: BigInt(0), [A_WETH]: BigInt(10) * E18, [VD_WETH]: BigInt(5) * E18 },
      closing: { [WETH_ADDRESS]: BigInt(5) * E18, [A_WETH]: BigInt(0), [VD_WETH]: BigInt(0) },
    });
    expect(groupOf(unwind, "0xunwind").every((c) => c === "POSITION")).toBe(true);
    expect(unwind.swaps).toHaveLength(0);
    expect(unwind.liabilities[0]).toMatchObject({ repaidQty: "5", unlinkedQty: "0", closingQty: "0" });
    expect(unwind.summary.netExternalUsd).toBe("0");
    expect(allReconcile(unwind)).toBe(true);
    expect(bridgeAddsUp(unwind)).toBe(true);

    // A payment hidden in the same batch is never folded into the supply: the batch stays unlinked.
    const paid = build({
      entries,
      txs: [tx(150, "0xpaid", POOL_V3)],
      tokens: [
        tok(150, "0xpaid", VD_WETH, ZERO_ADDRESS, W, BigInt(5) * E18),
        tok(150, "0xpaid", WETH_ADDRESS, A_WETH, W, BigInt(5) * E18),
        tok(150, "0xpaid", WETH_ADDRESS, W, A_WETH, BigInt(10) * E18),
        tok(150, "0xpaid", A_WETH, ZERO_ADDRESS, W, BigInt(10) * E18),
        tok(150, "0xpaid", WETH_ADDRESS, W, EOA, E18),
      ],
      opening: { [WETH_ADDRESS]: BigInt(6) * E18, [A_WETH]: BigInt(0), [VD_WETH]: BigInt(0) },
      closing: { [WETH_ADDRESS]: BigInt(0), [A_WETH]: BigInt(10) * E18, [VD_WETH]: BigInt(5) * E18 },
    });
    expect(groupOf(paid, "0xpaid").some((c) => c === "POSITION" || c === "CONVERT")).toBe(false);
  });

  it("an Aave position whose index read failed keeps its value: the balance was read, only the interest evidence is missing", () => {
    const f = aaveSupply();
    const r = build({ ...f, rates: new Map([[A_USDC, { opening: { rate: "1", shares: BigInt(0) }, closing: null, failed: { opening: false, closing: true } }]]) });
    const p = r.positions.find((x) => x.asset === A_USDC)!;
    expect(p.closing.status).toBe("held");
    expect(p.closing.usd).toBe("500.5");
    expect(r.summary.closingUsd).toBe("1000.5");
    expect(r.exposures.find((x) => x.label.startsWith("USD stablecoins"))!.closingUsd).toBe("1000.5");
    // The growth the index cannot back stays an open question.
    expect(r.review.some((x) => x.categoryLabel === "Unreconciled difference" && x.details.includes("aEthUSDC"))).toBe(true);
  });

  it("splits the interest Aave V3 mints on an aToken transfer from the transfer itself", () => {
    // aEthUSDC held at the start (index 1.01). At block 150 (index 1.0101) the wallet sends all of it to another
    // wallet: Aave mints the 10 USDC of interest accrued since the last action (0x0 to the wallet), then transfers
    // the whole balance, 1,000.099009. Only 0.099009 of interest falls inside the period.
    const r = build({
      entries: aaveEntries(RESERVES, new Set([A_USDC]), metaOf),
      txs: [tx(150, "0xmove", A_USDC)],
      tokens: [tok(150, "0xmove", A_USDC, ZERO_ADDRESS, W, e6("10")), tok(150, "0xmove", A_USDC, W, EOA, e6("1000.099009"))],
      opening: { [USDC]: BigInt(0), [A_USDC]: e6("1000") },
      closing: { [USDC]: BigInt(0), [A_USDC]: BigInt(0) },
      rates: new Map([[A_USDC, { opening: { rate: "1.01", shares: BigInt(990099009) }, closing: { rate: "1.0102", shares: BigInt(0) }, failed: { opening: false, closing: false } }]]),
    });
    const out = r.transfers.find((t) => t.hash === "0xmove")!;
    expect(out.qty).toBe("1000.099009");
    expect(r.positions.find((p) => p.asset === A_USDC)!.interestQty).toBe("0.099009");
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("the PDF labels the liability price column as the screen does", async () => {
    const r = build(aaveBorrow());
    const t = flat(pdfText(await renderToBuffer(<ReportPdf r={r} />)));
    expect(t.includes("Effect on net value")).toBe(false);
    expect(t.includes("Price effect")).toBe(true);
  }, 60_000);

  it("a range rebalance carries the lots with their dates and sources, like a conversion", () => {
    // The pool moved 150 USDC of the position into 0.65 WETH. The WETH side's new lots come from the USDC side's
    // start-date lots: they keep that source and date, never become lots bought on the rebalance day.
    const r = build(uniswapFixture());
    const weth = r.lots.filter((l) => l.boundary === "closing" && l.asset === uniswapKey("7", 1));
    expect(weth.length).toBeGreaterThan(0);
    expect(weth.map((l) => l.source)).toEqual(weth.map(() => "period"));
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("borrowed funds and interest without a price enter the lots with an unknown basis, never as a known zero cost", () => {
    // No WETH quote at the borrow; no USDC quote at the cutoff (when the period-end interest is measured).
    const b = build({ ...aaveBorrow(), drop: (a, t) => a === WETH_ADDRESS && t === ts(120) });
    expect(b.lots.filter((l) => l.boundary === "closing" && l.asset === WETH_ADDRESS).map((l) => l.source)).toEqual(["unknown"]);
    const s = build({ ...aaveSupply(), drop: (a, t) => a === USDC && t === END_TS });
    // The 0.20 of interest measured at the cutoff, when USDC has no quote.
    expect(s.lots.filter((l) => l.boundary === "closing" && l.asset === A_USDC && l.source === "unknown").map((l) => l.qty)).toEqual(["0.2"]);
  });

});

// ---------- DeFi fix: Uniswap v3 position timeline ----------

const npmAt = (name: keyof typeof UNISWAP_V3.topics, tokenId: number, data: bigint[], block: number, hash: string, logIndex = 0): EsLog => ({
  address: UNISWAP_V3.npm,
  topics: [UNISWAP_V3.topics[name], topicOf(`0x${tokenId.toString(16)}`)],
  data: `0x${data.map(word).join("")}`,
  blockNumber: `0x${block.toString(16)}`,
  timeStamp: `0x${ts(block).toString(16)}`,
  logIndex: `0x${logIndex.toString(16)}`,
  transactionHash: hash,
  transactionIndex: "0x0",
});

describe("DeFi fix: Uniswap v3 position timeline", () => {
  it("counts principal removed before the start and collected in the period as principal, not fees", () => {
    // Position #9 was closed before the start (DecreaseLiquidity at block 90): 400 USDC and 0.2 WETH of principal
    // stay owed, with 5 USDC of fees credited. The period's collect pays 405 USDC and 0.2 WETH: only 5 USDC is fees.
    const events = parseUniswapLogs([
      npmAt("DecreaseLiquidity", 9, [BigInt(1000), e6("400"), e18("0.2")], 90, "0xclose"),
      npmAt("Collect", 9, [BigInt(W), e6("405"), e18("0.2")], 150, "0xcollect"),
    ]);
    const open = uniFacts({ liquidity: BigInt(0), tokensOwed0: e6("405"), tokensOwed1: e18("0.2") });
    const close = uniFacts({ liquidity: BigInt(0) });
    const t = uniswapMovements({ wallet: W, tokenIds: ["9"], opening: new Map([["9", open]]), closing: new Map([["9", close]]), atTransfer: new Map(), events, nftTransfers: [], startBlock: 100, endBlock: 200, endTs: END_TS });
    const k0 = uniswapKey("9", 0);
    const k1 = uniswapKey("9", 1);
    const owedAtStart = (t as { owedAtStart?: Map<string, bigint> }).owedAtStart ?? new Map<string, bigint>();
    const r = build({
      entries: uniswapEntries("9", USDC, WETH_ADDRESS, { symbol: "USDC", decimals: 6 }, { symbol: "WETH", decimals: 18 }),
      movements: t.movements,
      collects: t.collects,
      txs: [tx(150, "0xcollect", UNISWAP_V3.npm)],
      tokens: [tok(150, "0xcollect", USDC, UNISWAP_V3.npm, W, e6("405")), tok(150, "0xcollect", WETH_ADDRESS, UNISWAP_V3.npm, W, e18("0.2"))],
      opening: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [k0]: owedAtStart.get(k0) ?? BigInt(0), [k1]: owedAtStart.get(k1) ?? BigInt(0) },
      closing: { [USDC]: e6("405"), [WETH_ADDRESS]: e18("0.2"), [k0]: BigInt(0), [k1]: BigInt(0) },
    });
    expect(r.summary.feesIncomeUsd).toBe("5");
    expect(r.positions.find((p) => p.asset === k0)).toMatchObject({ opening: expect.objectContaining({ qty: "400" }), feesQty: "5", flowQty: "-400" });
    expect(r.positions.find((p) => p.asset === k1)).toMatchObject({ opening: expect.objectContaining({ qty: "0.2" }), feesQty: "0", flowQty: "-0.2" });
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("a Morpho withdrawal too small to price the shares books no interest from its rounding", () => {
    // 1,000,000 USDC supplied (10^18 shares at 10^-6 USDC per share). A withdrawal of 1.9 million shares pays 1
    // raw unit (rounded down from 1.9): its own assets per share is half the market's, which priced the whole
    // position at about 526,000 USDC and booked -473,000 USDC of interest. The 0.199999 USDC of real interest
    // shows at the cutoff from the share evidence.
    const mp = { id: MARKET, loanToken: USDC, collateralToken: WETH_ADDRESS, oracle: RANDOM_CONTRACT, irm: MORPHO.adaptiveCurveIrm, lltv: BigInt("860000000000000000") };
    const S0 = E18;
    const dust = BigInt(1_900_000);
    const events = parseMorphoLogs([log(150, "0xdust", "Withdraw", [topicOf(W), topicOf(W)], [W, BigInt(1), dust])], W);
    const open = { supplyShares: S0, borrowShares: BigInt(0), collateral: BigInt(0), supplyAssets: e6("1000000"), borrowAssets: BigInt(0), supplyRate: "0.000001", borrowRate: "0.000001" };
    const sup = morphoKey(MARKET, "supply");
    const r = build({
      entries: morphoEntries(mp, { symbol: "USDC", decimals: 6 }, { symbol: "WETH", decimals: 18 }),
      movements: morphoMovements(events, new Map([[MARKET, open]]), 100, 200),
      txs: [tx(150, "0xdust", MORPHO.blue)],
      tokens: [tok(150, "0xdust", USDC, MORPHO.blue, W, BigInt(1))],
      opening: { [USDC]: BigInt(0), [sup]: e6("1000000") },
      closing: { [USDC]: BigInt(1), [sup]: BigInt("1000000199998") },
      rates: new Map([[sup, { opening: { rate: "0.000001", shares: S0 }, closing: { rate: "0.0000010000002", shares: S0 - dust }, failed: { opening: false, closing: false } }]]),
    });
    expect(groupOf(r, "0xdust").every((c) => c === "CONVERT")).toBe(true);
    expect(provisional(r)).toEqual([]);
    expect(r.positions.find((p) => p.asset === sup)).toMatchObject({ interestQty: "0.199999", flowQty: "-0.000001", unexplainedQty: "0" });
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("a liquidity change too small to measure the composition keeps the position and its cost basis", () => {
    // #12 holds 1,000 USDC and 0.5 WETH with L = 10^18. A decrease of 999,000,000 liquidity pays 0 USDC (0.999
    // rounded down) and 0.0000000004995 WETH: scaled by L / dL, the 0 priced the whole USDC side at 0 and moved
    // 1,000 USDC out in a one-sided rebalance that lost its cost basis.
    const dL = BigInt(999_000_000);
    const wei = BigInt(499_500_000);
    const events = parseUniswapLogs([npmAt("DecreaseLiquidity", 12, [dL, BigInt(0), wei], 150, "0xdust", 0), npmAt("Collect", 12, [BigInt(W), BigInt(0), wei], 150, "0xdust", 1)]);
    const open = uniFacts({ liquidity: E18, amount0: e6("1000"), amount1: e18("0.5") });
    const close = uniFacts({ liquidity: E18 - dL, amount0: e6("1000"), amount1: e18("0.5") - wei });
    const t = uniswapMovements({ wallet: W, tokenIds: ["12"], opening: new Map([["12", open]]), closing: new Map([["12", close]]), atTransfer: new Map(), events, nftTransfers: [], startBlock: 100, endBlock: 200, endTs: END_TS });
    const k0 = uniswapKey("12", 0);
    const k1 = uniswapKey("12", 1);
    const r = build({
      entries: uniswapEntries("12", USDC, WETH_ADDRESS, { symbol: "USDC", decimals: 6 }, { symbol: "WETH", decimals: 18 }),
      movements: t.movements,
      collects: t.collects,
      txs: [tx(150, "0xdust", UNISWAP_V3.npm)],
      tokens: [tok(150, "0xdust", WETH_ADDRESS, UNISWAP_V3.npm, W, wei)],
      opening: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [k0]: e6("1000"), [k1]: e18("0.5") },
      closing: { [USDC]: BigInt(0), [WETH_ADDRESS]: wei, [k0]: e6("1000"), [k1]: e18("0.5") - wei },
    });
    expect(r.ledger.some((l) => l.category === "REBALANCE")).toBe(false);
    const lots = r.lots.filter((l) => l.boundary === "closing" && l.asset === k0);
    expect(lots.map((l) => [l.qty, l.source, l.costUsd])).toEqual([["1000", "period", "1000"]]);
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("keeps a position whose NFT leaves and comes back in one transaction (a helper contract such as V3Utils)", () => {
    // #13 (1,000 USDC and 0.5 WETH) goes to a helper contract that collects 5 USDC of fees, adds them as
    // liquidity and sends the NFT back, all in 0xutil. The wallet still holds the position at the cutoff.
    const UTILS = "0x3128000000000000000000000000000000000001";
    const nft = (from: string, to: string): EsNftTx =>
      ({ blockNumber: "150", timeStamp: String(ts(150)), hash: "0xutil", from, to, contractAddress: UNISWAP_V3.npm, tokenID: "13", transactionIndex: "0" }) as EsNftTx;
    const events = parseUniswapLogs([
      npmAt("Collect", 13, [BigInt(UTILS), e6("5"), BigInt(0)], 150, "0xutil", 1),
      npmAt("IncreaseLiquidity", 13, [BigInt(5), e6("5"), BigInt(0)], 150, "0xutil", 2),
    ]);
    const open = uniFacts({ liquidity: BigInt(1000), amount0: e6("1000"), amount1: e18("0.5") });
    const back = uniFacts({ liquidity: BigInt(1005), amount0: e6("1005"), amount1: e18("0.5") });
    const t = uniswapMovements({ wallet: W, tokenIds: ["13"], opening: new Map([["13", open]]), closing: new Map([["13", back]]), atTransfer: new Map([["13@150", back]]), events, nftTransfers: [nft(W, UTILS), nft(UTILS, W)], startBlock: 100, endBlock: 200, endTs: END_TS });
    const k0 = uniswapKey("13", 0);
    const k1 = uniswapKey("13", 1);
    const r = build({
      entries: uniswapEntries("13", USDC, WETH_ADDRESS, { symbol: "USDC", decimals: 6 }, { symbol: "WETH", decimals: 18 }),
      movements: t.movements,
      collects: t.collects,
      txs: [tx(150, "0xutil", UTILS)],
      opening: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [k0]: e6("1000"), [k1]: e18("0.5") },
      closing: { [USDC]: BigInt(0), [WETH_ADDRESS]: BigInt(0), [k0]: e6("1005"), [k1]: e18("0.5") },
    });
    expect(allReconcile(r)).toBe(true);
    expect(r.review.some((q) => q.categoryLabel === "Unreconciled difference")).toBe(false);
    // Only the 5 USDC the helper added stays a contract inflow to review; the position never left.
    expect(r.summary.netExternalUsd).toBe("5");
    expect(bridgeAddsUp(r)).toBe(true);
  });

  it("links an Aave ETH withdrawal through any of the Aave V3 WETH gateways, not only the newest", () => {
    // The gateway takes the aWETH from the wallet and sends ETH back. 0xd322... served Aave V3 Ethereum from
    // January 2023 (aave-address-book 1.x), before 0x8934..., 0xa434... and today's 0xd016...
    for (const gateway of ["0xd322a49006fc828f9b5b37ab215f99b4e5cab19c", "0x893411580e590d62ddbca8a703d61cc4a8c7b2b9", "0xa434d495249abe33e031fe71a969b81f3c07950d", "0xd01607c3c5ecaba394d8be377a08590149325722"]) {
      const r = build({
        entries: aaveEntries(RESERVES, new Set([A_WETH]), metaOf),
        txs: [tx(150, "0xwithdraweth", gateway)],
        tokens: [tok(150, "0xwithdraweth", A_WETH, W, gateway, E18)],
        movements: [{ hash: "0xwithdraweth", block: 150, ts: ts(150), txIndex: 0, asset: ETH_KEY, delta: E18, counterparty: gateway, source: "internal" }],
        opening: { [ETH_KEY]: BigInt(0), [A_WETH]: E18 },
        closing: { [ETH_KEY]: E18, [A_WETH]: BigInt(0) },
      });
      expect([gateway, groupOf(r, "0xwithdraweth").every((c) => c === "CONVERT")]).toEqual([gateway, true]);
      expect(provisional(r)).toEqual([]);
      expect(r.summary.netExternalUsd).toBe("0");
    }
  });

  it("tracks a position minted and burned inside the period: principal linked, fees as fees", async () => {
    // #11 is minted at block 120 (1,000 USDC and 0.5 WETH) and closed at block 170 in one transaction: decrease
    // (900 USDC and 0.54 WETH after the price moved), collect with 5 USDC and 0.001 WETH of fees, burn.
    const POOL = "0x9001000000000000000000000000000000000001";
    const nft = (block: number, hash: string, from: string, to: string): EsNftTx =>
      ({ blockNumber: String(block), timeStamp: String(ts(block)), hash, from, to, contractAddress: UNISWAP_V3.npm, tokenID: "11", transactionIndex: "0" }) as EsNftTx;
    const logs = [
      npmAt("IncreaseLiquidity", 11, [BigInt(1000), e6("1000"), e18("0.5")], 120, "0xmint"),
      npmAt("DecreaseLiquidity", 11, [BigInt(1000), e6("900"), e18("0.54")], 170, "0xexit", 0),
      npmAt("Collect", 11, [BigInt(W), e6("905"), e18("0.541")], 170, "0xexit", 1),
    ];
    const es = {
      tokennfttx: async () => [nft(120, "0xmint", ZERO_ADDRESS, W), nft(170, "0xexit", W, ZERO_ADDRESS)],
      logs: async (address: string, topics: { topic1?: string }, from: number, to: number) =>
        address === UNISWAP_V3.npm ? logs.filter((l) => l.topics[1] === topics.topic1 && Number(l.blockNumber) >= from && Number(l.blockNumber) <= to) : [],
    };
    const exists = (b: bigint) => b >= BigInt(120) && b < BigInt(170);
    const client = {
      getBlock: async () => ({ timestamp: BigInt(END_TS) }),
      readContract: async ({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) => {
        if (functionName === "getReservesList") return [];
        if (functionName === "ownerOf") {
          if (!blockNumber || !exists(blockNumber)) throw new Error("execution reverted: ERC721: owner query for nonexistent token");
          return W;
        }
        if (functionName === "positions") return [BigInt(0), ZERO_ADDRESS, USDC, WETH_ADDRESS, 500, 190000, 210000, BigInt(1000), BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
        if (functionName === "getPool") return POOL;
        if (functionName === "slot0") return [sqrtRatioAtTick(200000), 200000, 0, 0, 0, 0, true];
        if (functionName === "collect") return [BigInt(0), BigInt(0)];
        throw new Error(`unexpected ${functionName}`);
      },
    };
    const found = await findPositions({ es: es as never, client: client as never, wallet: W, startBlock: 100, endBlock: 200, endTs: END_TS, discovered: new Map(), vaultCandidates: [], cacheHistory: false, cachePeriod: false });
    const k0 = uniswapKey("11", 0);
    const k1 = uniswapKey("11", 1);
    expect(found.entries.map((e) => e.key)).toEqual([k0, k1]);
    const r = build({
      entries: found.entries,
      movements: found.movements,
      collects: found.collects,
      txs: [tx(120, "0xmint", UNISWAP_V3.npm), tx(170, "0xexit", UNISWAP_V3.npm)],
      tokens: [
        tok(120, "0xmint", USDC, W, POOL, e6("1000")),
        tok(120, "0xmint", WETH_ADDRESS, W, POOL, e18("0.5")),
        tok(170, "0xexit", USDC, POOL, W, e6("905")),
        tok(170, "0xexit", WETH_ADDRESS, POOL, W, e18("0.541")),
      ],
      opening: { [USDC]: e6("1000"), [WETH_ADDRESS]: e18("0.5"), [k0]: found.opening[k0], [k1]: found.opening[k1] },
      closing: { [USDC]: e6("905"), [WETH_ADDRESS]: e18("0.541"), [k0]: found.closing[k0], [k1]: found.closing[k1] },
    });
    expect(groupOf(r, "0xmint").every((c) => c === "CONVERT")).toBe(true);
    expect(groupOf(r, "0xexit").every((c) => c === "POSITION")).toBe(true);
    expect(provisional(r)).toEqual([]);
    expect(r.summary.netExternalUsd).toBe("0");
    expect(r.summary.feesIncomeUsd).toBe("7"); // 5 USDC + 0.001 WETH at 2,000
    // In 1,000 and out 900 USDC: the pool moved 100 USDC into 0.04 WETH (a rebalance), nothing is left at either block.
    expect(r.positions.find((p) => p.asset === k0)).toMatchObject({ feesQty: "5", flowQty: "100", rebalanceQty: "-100", unexplainedQty: "0" });
    expect(r.positions.find((p) => p.asset === k1)).toMatchObject({ feesQty: "0.001", flowQty: "-0.04", rebalanceQty: "0.04", unexplainedQty: "0" });
    expect(r.swaps).toHaveLength(0);
    expect(allReconcile(r)).toBe(true);
    expect(bridgeAddsUp(r)).toBe(true);
  });
});

// ---------- Disclosure fixes in findPositions ----------

describe("findPositions disclosure", () => {
  type Call = { address: string; functionName: string; args?: unknown[]; blockNumber?: bigint };
  const POOL = "0x9001000000000000000000000000000000000002";
  const find = (o: { nfts?: EsNftTx[]; logs?: (address: string, topics: Record<string, string>, from: number, to: number) => EsLog[]; read: (c: Call) => unknown; startBlock?: number; endBlock?: number }) =>
    findPositions({
      es: { tokennfttx: async () => o.nfts ?? [], logs: async (a: string, t: Record<string, string>, f: number, to: number) => (o.logs ? o.logs(a, t, f, to) : []) } as never,
      client: {
        getBlock: async () => ({ timestamp: BigInt(END_TS) }),
        readContract: async (c: Call) => {
          const v = o.read(c);
          if (c.functionName === "getReservesList" && v === undefined) return [];
          if (v instanceof Error) throw v;
          return v;
        },
      } as never,
      wallet: W,
      startBlock: o.startBlock ?? 100,
      endBlock: o.endBlock ?? 200,
      endTs: END_TS,
      discovered: new Map(),
      vaultCandidates: [],
      cacheHistory: false,
      cachePeriod: false,
    });
  const nft = (id: number, block: number, from: string, to: string): EsNftTx =>
    ({ blockNumber: String(block), timeStamp: String(ts(block)), hash: `0xnft${id}${block}`, from, to, contractAddress: UNISWAP_V3.npm, tokenID: String(id), transactionIndex: "0" }) as EsNftTx;
  const pool = (c: Call) => (c.functionName === "getPool" ? POOL : c.functionName === "slot0" ? [sqrtRatioAtTick(200000), 200000, 0, 0, 0, 0, true] : undefined);
  const position = (liquidity: bigint, owed0 = BigInt(0), owed1 = BigInt(0)) => [BigInt(0), ZERO_ADDRESS, USDC, WETH_ADDRESS, 500, 190000, 210000, liquidity, BigInt(0), BigInt(0), owed0, owed1];

  it("counts the positions to check, not every NFT in the history, when the cap cuts the list", async () => {
    // 41 position NFTs still held at the start, plus 10 sent away before it (nothing to check).
    const nfts = [
      ...Array.from({ length: 41 }, (_, i) => nft(i + 1, 50, ZERO_ADDRESS, W)),
      ...Array.from({ length: 10 }, (_, i) => [nft(i + 101, 40, ZERO_ADDRESS, W), nft(i + 101, 45, W, EOA)]).flat(),
    ];
    const found = await find({ nfts, read: (c) => (c.functionName === "ownerOf" ? W : c.functionName === "positions" ? position(BigInt(0)) : c.functionName === "collect" ? [BigInt(0), BigInt(0)] : pool(c)) });
    const cov = found.coverage.find((c) => c.subject === "uniswap_v3")!;
    expect(cov.status).toBe("partial");
    expect(cov.messages.join(" ")).toContain("Only 40 of 41 Uniswap v3 positions to check were read");
  });

  it("keeps an old open position when the cap cuts the list, ahead of newer empty ones", async () => {
    // 41 position NFTs held since block 50: #1 (the oldest) still holds liquidity, #2 to #41 are empty.
    const L = BigInt(10) ** BigInt(12);
    const found = await find({
      nfts: Array.from({ length: 41 }, (_, i) => nft(i + 1, 50, ZERO_ADDRESS, W)),
      read: (c) => {
        if (c.functionName === "ownerOf") return W;
        if (c.functionName === "positions") return position((c.args![0] as bigint) === BigInt(1) ? L : BigInt(0));
        if (c.functionName === "collect") return [BigInt(0), BigInt(0)];
        return pool(c);
      },
    });
    expect(found.closing[uniswapKey("1", 0)] ?? BigInt(0)).toBeGreaterThan(BigInt(0));
    const cov = found.coverage.find((c) => c.subject === "uniswap_v3")!;
    expect(cov.status).toBe("partial");
    expect(cov.messages.join(" ")).toContain("Only 40 of 41 Uniswap v3 positions to check were read");
  });

  it("marks Aave V3 partial when the reserve list fails at the start block for a reason other than a missing Pool", async () => {
    const atStart = (c: Call) => c.functionName === "getReservesList" && c.blockNumber === BigInt(100);
    const broken = await find({ read: (c) => (atStart(c) ? new Error("HTTP request failed. Status: 503") : pool(c)) });
    const cov = broken.coverage.find((c) => c.subject === "aave_v3")!;
    expect(cov.status).toBe("partial");
    expect(cov.messages.join(" ")).toContain("could not be read at the start block");
    // Before the Pool was deployed there is no code at the start block: nothing to miss, still complete.
    const early = await find({ read: (c) => (atStart(c) ? new Error('The contract function "getReservesList" returned no data ("0x").') : pool(c)) });
    expect(early.coverage.find((c) => c.subject === "aave_v3")!.status).toBe("complete");
  });

  it("shows only fees as uncollected: principal waiting to be collected is already in the quantity", async () => {
    // #21: all liquidity removed at block 150 (400 USDC and 0.2 WETH), not collected by the cutoff; 5 USDC of fees.
    const L = BigInt(10) ** BigInt(12);
    const end = (b?: bigint) => b === BigInt(200);
    const found = await find({
      nfts: [nft(21, 50, ZERO_ADDRESS, W)],
      logs: (a, t) => (a === UNISWAP_V3.npm && t.topic1 === topicOf("0x15") ? [npmAt("DecreaseLiquidity", 21, [L, e6("400"), e18("0.2")], 150, "0xremove")] : []),
      read: (c) => {
        if (c.functionName === "ownerOf") return W;
        if (c.functionName === "positions") return end(c.blockNumber) ? position(BigInt(0), e6("405"), e18("0.2")) : position(L);
        if (c.functionName === "collect") return end(c.blockNumber) ? [e6("405"), e18("0.2")] : [BigInt(0), BigInt(0)];
        return pool(c);
      },
    });
    const k0 = uniswapKey("21", 0);
    const k1 = uniswapKey("21", 1);
    expect(found.closing[k0]).toBe(e6("400"));
    expect(found.status.get(k0)!.closing.collectible).toBe(e6("5"));
    expect(found.status.get(k1)!.closing.collectible).toBe(BigInt(0));
  });

  it("lists a Morpho market whose reads failed at both blocks, as read failed, instead of dropping it", async () => {
    // A supply before the start, no event in the period, and both position reads fail.
    const supply = log(18_950_000, "0xold", "Supply", [topicOf(W), topicOf(W)], [e6("1000"), BigInt(1000) * BigInt(10) ** BigInt(12)]);
    const found = await find({
      startBlock: 19_000_000,
      endBlock: 19_100_000,
      logs: (a, t) => (a === MORPHO.blue && t.topic3 ? [supply] : []),
      read: (c) =>
        c.functionName === "idToMarketParams" ? [USDC, WETH_ADDRESS, RANDOM_CONTRACT, MORPHO.adaptiveCurveIrm, BigInt("860000000000000000")] : new Error("HTTP request failed. Status: 503"),
    });
    const keys = (["supply", "collateral", "borrow"] as const).map((s) => morphoKey(MARKET, s));
    expect(found.entries.map((e) => e.key)).toEqual(keys);
    expect(keys.map((k) => [found.status.get(k)!.opening.status, found.status.get(k)!.closing.status])).toEqual(keys.map(() => ["read_failed", "read_failed"]));
    expect(found.coverage.find((c) => c.subject === "morpho_blue")!.status).toBe("partial");
  }, 15_000);
});
