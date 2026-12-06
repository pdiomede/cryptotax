// Phase 1 coverage: full-history token discovery, exclusion reasons, depegs, missing
// quotes and incomplete discovery. Fixture data only: no network, no API keys.
import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it, vi } from "vitest";
import { CORE_ASSETS, ETH_KEY, WETH_ADDRESS, isRebasing } from "@/lib/config/tokens";
import { D, type Dec } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport, type PriceBook } from "@/lib/engine/compute";
import { discoverTokens, discoveryCoverage, isCandidate, splitByPrice, unreadableToken } from "@/lib/engine/discovery";
import { normalize } from "@/lib/engine/normalize";
import { fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { Etherscan, EtherscanError } from "@/lib/providers/etherscan";
import { coverageStatus, dataNotes, statusLine } from "@/lib/status";
import type { AssetInfo, CoverageCheck, CounterpartyType, EsTokenTx, RawWalletData, Report, Scope } from "@/lib/types";
import { END_TS, EOA, GAS_TXS, PEPE, POOL, SPAM, START_TS, USDC, W, coreAssets, prices, sampleWallet } from "./fixtures";
import { sumMoney } from "@/lib/taxRows";
import { parseCsv } from "./helpers/csv";
import { pdfText } from "./helpers/pdfText";

const E18 = BigInt(10) ** BigInt(18);
const UNI = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984";
const WEIRD = "0x7777777777777777777777777777777777777777";
const DUST = "0x8888888888888888888888888888888888888888";
const PYUSD = CORE_ASSETS.find((a) => a.symbol === "PYUSD")!.key;
const cp = (a: string): CounterpartyType => (a === EOA ? "eoa" : "contract");
const ts = (block: number) => String(START_TS + (block - 100) * 12);

function tok(block: number, hash: string, contract: string, from: string, to: string, value: bigint, symbol: string, decimals: string): EsTokenTx {
  return { blockNumber: String(block), timeStamp: ts(block), hash, from, to, value: value.toString(), contractAddress: contract, tokenName: symbol, tokenSymbol: symbol, tokenDecimal: decimals, transactionIndex: "0" };
}

/** Rows before the period: the wallet already held PEPE, UNI, a non-standard token and a thinly quoted one. */
const HISTORY: EsTokenTx[] = [
  tok(50, "0xh1", PEPE, POOL, W, BigInt(1_000_000) * E18, "PEPE", "18"),
  tok(60, "0xh2", UNI, POOL, W, BigInt(10) * E18, "UNI", "18"),
  tok(70, "0xh3", WEIRD, POOL, W, BigInt(5), "WEIRD", ""),
  tok(80, "0xh4", DUST, POOL, W, BigInt(7) * E18, "DUST", "18"),
  // Received and later sent away before the period: no holding, never a candidate.
  tok(81, "0xh5", "0x9999999999999999999999999999999999999999", POOL, W, E18, "GONE", "18"),
  tok(82, "0xh6", "0x9999999999999999999999999999999999999999", W, POOL, E18, "GONE", "18"),
];

/** Sample wallet plus selling every UNI for 50 USDC in the period. */
function periodRaw(): RawWalletData {
  const raw = sampleWallet();
  raw.tokenTransfers.push(tok(110, "0xsellall", UNI, W, POOL, BigInt(10) * E18, "UNI", "18"), tok(110, "0xsellall", USDC, POOL, W, BigInt(50) * BigInt(1_000_000), "USDC", "6"));
  return raw;
}

const book = (extra: (asset: string, t: number) => Dec | null): PriceBook => {
  const at = (asset: string, t: number) => extra(asset, t) ?? prices.at(asset, t);
  return { at, quote: (asset, t) => (at(asset, t) ? { price: at(asset, t)!, ts: t - 60, confidence: 0.99 } : null) };
};
const uniPrices = book((a) => (a === UNI ? new D(5) : null));
/** DefiLlama confidences per token: DUST only has a weak quote, SCAM and WEIRD none. */
const confidences = (k: string) => (k === PEPE || k === UNI ? [0.99] : k === DUST ? [0.5] : []);

interface Build {
  scope?: Scope;
  raw?: RawWalletData;
  history?: EsTokenTx[] | null;
  historyComplete?: boolean;
  opening?: Record<string, bigint>;
  closing?: Record<string, bigint>;
  prices?: PriceBook;
  coverage?: CoverageCheck[];
}

/** The same discovery path as lib/engine/report.ts, with fixture data in place of the providers. */
function build(o: Build = {}): Report {
  const scope = o.scope ?? "all";
  const raw = o.raw ?? periodRaw();
  const history = o.history === undefined ? HISTORY : o.history;
  const complete = o.historyComplete ?? true;
  const discovered = discoverTokens(W, history ?? [], raw.tokenTransfers);
  const core = coreAssets();
  const candidates = [...discovered.entries()].filter(([k, d]) => !core.has(k) && isCandidate(d, isRebasing(k))).map(([k]) => k);
  const split = splitByPrice(candidates, discovered, confidences, { minConfidence: 0.9, isRebasing, withQuantities: !!history && complete });
  const assets = new Map<string, AssetInfo>(core);
  for (const a of split.assets) assets.set(a.key, a);
  const n = normalize(W, raw);
  const universe = new Set(assets.keys());
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf: (k) => assets.get(k)?.symbol ?? n.tokens.get(k)?.symbol ?? "?", counterpartyType: cp });
  const gas = BigInt(GAS_TXS) * BigInt(10) ** BigInt(15);
  return computeReport({
    scope,
    meta: { version: "test", generatedAt: "2023-11-16T00:00:00.000Z", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "2023-11-14", endDate: "2023-11-16", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200, startBlockHash: null, endBlockHash: null },
    assets,
    unpricedTokens: split.excluded,
    groups,
    opening: o.opening ?? { [ETH_KEY]: BigInt(10) * E18, [USDC]: BigInt(1000) * BigInt(1_000_000), [PEPE]: BigInt(1_000_000) * E18, [UNI]: BigInt(10) * E18 },
    closing: o.closing ?? { [ETH_KEY]: BigInt(9) * E18 - E18 / BigInt(2) - gas, [USDC]: BigInt(7150) * BigInt(1_000_000), [WETH_ADDRESS]: E18 / BigInt(2), [PEPE]: BigInt(1_000_000) * E18 },
    prices: o.prices ?? uniPrices,
    counterpartyType: cp,
    coverage: o.coverage ?? [discoveryCoverage(history ? { rows: history.length, complete, error: complete ? null : "rate limited" } : null, candidates.length)],
  });
}

const emptyWallet = (): RawWalletData => ({ txs: [], internals: [], tokenTransfers: [], beacon: [] });
const bundle = (r: Report) => {
  const files = zipFiles(r);
  const base = fileBase(r);
  return { csv: (id: string) => parseCsv(files[`${base}_${id}.csv`]), manifest: JSON.parse(files[`${base}_manifest.json`]) };
};
const flat = (s: string) => s.replace(/\s+/g, " ");

describe("token discovery over the full history", () => {
  it("finds holdings from before the period and drops tokens that net to zero", () => {
    const d = discoverTokens(W, HISTORY, periodRaw().tokenTransfers);
    expect(d.get(PEPE)).toMatchObject({ openingQty: BigInt(1_000_000) * E18, closingQty: BigInt(1_000_000) * E18, periodRows: 0 });
    expect(d.get(UNI)).toMatchObject({ openingQty: BigInt(10) * E18, closingQty: BigInt(0), periodRows: 1 });
    expect(d.get(WEIRD)!.nonStandard).toBe(true);
    const gone = d.get("0x9999999999999999999999999999999999999999")!;
    expect(isCandidate(gone, false)).toBe(false);
    expect(isCandidate(d.get(PEPE)!, false)).toBe(true);
  });

  it("lists an inactive opening holding: opening equals closing and it reconciles", () => {
    const r = build();
    const pepe = r.otherTokens.find((t) => t.asset === PEPE)!;
    expect(pepe).toMatchObject({ openingQty: "1000000", closingQty: "1000000", movements: 0, inScope: true });
    expect(r.rollforward.find((x) => x.asset === PEPE)!.difference).toBe("0");
  });

  it("lists a token fully sold in the period with a closing of 0 and its swap", () => {
    const r = build();
    expect(r.otherTokens.find((t) => t.asset === UNI)).toMatchObject({ openingQty: "10", closingQty: "0" });
    expect(r.swaps.some((s) => s.hash === "0xsellall")).toBe(true);
    expect(r.rollforward.find((x) => x.asset === UNI)!.difference).toBe("0");
    expect(r.summary.assetsReconciled).toBe(r.summary.assetsTracked);
    expect(statusLine(r)).toContain(`${r.summary.assetsTracked}/${r.summary.assetsTracked} tracked asset quantities reconcile`);
  });

  it("keeps unpriced, unsupported and spam tokens apart, with their quantities", () => {
    const r = build();
    const by = (k: string) => r.unpricedTokens.find((t) => t.asset === k);
    expect(by(WEIRD)).toMatchObject({ exclusionReason: "unsupported", openingQty: "5", closingQty: "5", movements: 0 });
    expect(by(DUST)).toMatchObject({ exclusionReason: "unpriced", openingQty: "7", closingQty: "7" });
    expect(by(SPAM)).toMatchObject({ exclusionReason: "spam_or_unlisted", openingQty: "0", closingQty: "1000" });
    const rows = bundle(r).csv("unpriced_tokens");
    expect(rows.find((x) => x.symbol === "WEIRD")).toMatchObject({ exclusion_reason: "unsupported", asset_id: `eip155:1/erc20:${WEIRD}`, opening_qty_from_transfers: "5" });
  });

  it("does not trust a negative transfer-derived quantity (spoofed transfers)", () => {
    const FAKE = "0x6666666666666666666666666666666666666666";
    const history = [...HISTORY, tok(90, "0xh7", FAKE, W, EOA, BigInt(3500) * BigInt(1_000_000), "USDC", "6")];
    const r = build({ history });
    expect(r.unpricedTokens.find((t) => t.asset === FAKE)).toMatchObject({ exclusionReason: "spam_or_unlisted", openingQty: null, closingQty: null });
  });

  it("never flags a token as rebasing by its symbol alone (a spam aEthUSDC books no yield)", () => {
    const SPOOF = "0x5555555555555555555555555555555555555555";
    const d = discoverTokens(W, [tok(90, "0xh8", SPOOF, POOL, W, BigInt(100) * BigInt(1_000_000), "aEthUSDC", "6")], []);
    const split = splitByPrice([SPOOF], d, () => [0.99], { minConfidence: 0.9, isRebasing, withQuantities: true });
    expect(split.assets[0].rebasing).toBe(false);
    expect(isRebasing(SPOOF)).toBe(false);
    // Verified contracts stay flagged: stETH and the Aave v2 aUSDC (aToken of the v2 LendingPool reserve).
    expect(isRebasing("0xae7ab96520de3a18e5e111b5eaab095312d7fe84")).toBe(true);
    expect(isRebasing("0xbcca60bb61934080951369a648fb03df4f96263c")).toBe(true);
  });

  it("does not trust a negative transfer-derived quantity for a token whose balance cannot be read", () => {
    // A priced token sent away beyond what the transfers show (a mint without Transfer, a rebase): negative.
    const d = discoverTokens(W, [tok(90, "0xh9", UNI, W, EOA, BigInt(3) * E18, "UNI", "18")], []).get(UNI)!;
    expect(d.closingQty < BigInt(0)).toBe(true);
    const a = { key: UNI, symbol: "UNI", name: "UNI", decimals: 18 } as AssetInfo;
    const x = unreadableToken(a, d, true);
    expect(x.exclusionReason).toBe("unsupported");
    expect(x.openingQty).toBeUndefined();
    expect(x.closingQty).toBeUndefined();
    // A non-negative history is still shown.
    const ok = discoverTokens(W, [tok(90, "0xh9", UNI, POOL, W, BigInt(3) * E18, "UNI", "18")], []).get(UNI)!;
    expect(unreadableToken(a, ok, true)).toMatchObject({ openingQty: BigInt(3) * E18, closingQty: BigInt(3) * E18 });
  });

  it("shows n/a quantities for excluded tokens when the history was not loaded", () => {
    const r = build({ scope: "core", history: null });
    expect(r.unpricedTokens.find((t) => t.asset === SPAM)).toMatchObject({ openingQty: null, closingQty: null });
    expect(r.otherTokens.some((t) => t.asset === PEPE)).toBe(false); // no history: the inactive holding is not found
    expect(r.coverage.find((c) => c.key === "token_discovery")!.status).toBe("skipped");
    expect(coverageStatus(r).level).toBe("Complete"); // skipped by design is not a gap
  });

  it("adds asset_id to every CSV with an asset column", () => {
    const { csv } = bundle(build());
    expect(csv("balances")[0].asset_id).toBe("eip155:1/slip44:60");
    expect(csv("balances").find((x) => x.asset === "PYUSD")!.asset_id).toBe(`eip155:1/erc20:${PYUSD}`);
    for (const t of ["rollforward", "transfers", "other_tokens", "unpriced_tokens", "ledger"]) {
      expect(Object.keys(csv(t)[0]), t).toContain("asset_id");
    }
    const sum = Object.fromEntries(csv("summary").map((x) => [x.field, x.value]));
    expect(sum.chain_id).toBe("1");
    expect(sum.schema_version).toBe("7");
  });

  it("lists the chain id and every asset id in manifest.json", () => {
    const r = build();
    const { manifest } = bundle(r);
    expect(manifest.inputs.chainId).toBe(1);
    const ids = new Map((manifest.assets as { key: string; symbol: string; assetId: string }[]).map((a) => [a.key, a.assetId]));
    expect(ids.get(ETH_KEY)).toBe("eip155:1/slip44:60");
    expect(ids.get(PYUSD)).toBe(`eip155:1/erc20:${PYUSD}`);
    expect(ids.get(PEPE)).toBe(`eip155:1/erc20:${PEPE}`);
    // Excluded tokens are listed too, so every asset key in the files resolves.
    for (const t of r.unpricedTokens) expect(ids.get(t.asset), t.symbol).toBe(`eip155:1/erc20:${t.asset}`);
  });
});

describe("valuation edge cases", () => {
  it("values a depegged stablecoin at its quote, never at $1", () => {
    const depeg = book((a, t) => (a === USDC ? new D(t >= END_TS ? "0.97" : 1) : null));
    const usdc = BigInt(1000) * BigInt(1_000_000);
    const r = build({ scope: "core", raw: emptyWallet(), history: [], opening: { [USDC]: usdc }, closing: { [USDC]: usdc }, prices: depeg });
    const row = r.balances.find((b) => b.asset === USDC)!;
    expect(row).toMatchObject({ openingUsd: "1000", closingPrice: "0.97", closingUsd: "970", deltaUsd: "-30" });
    expect(r.summary.unrealizedUsd).toBe("-30");
    expect(r.summary.periodChangeUsd).toBe("-30");
    expect(r.bridge.find((b) => b.key === "gap")!.usd).toBe("0");
  });

  it("shows a missing quote as n/a with a coverage entry, never as $0", () => {
    const held = BigInt(100) * BigInt(1_000_000);
    const r = build({ scope: "core", raw: emptyWallet(), history: [], opening: { [PYUSD]: held }, closing: { [PYUSD]: held } });
    const row = r.balances.find((b) => b.asset === PYUSD)!;
    expect(row.openingUsd).toBeNull();
    expect(row.closingUsd).toBeNull();
    const prices = r.coverage.find((c) => c.key === "prices")!;
    expect(prices.status).toBe("partial");
    expect(dataNotes(r).some((m) => m.includes("PYUSD"))).toBe(true);
    expect(bundle(r).csv("balances").find((x) => x.asset === "PYUSD")!.closing_usd).toBe("");
  });

  it("names no price source in balances.csv for a row with no price", () => {
    const held = BigInt(100) * BigInt(1_000_000);
    const r = build({ scope: "core", raw: emptyWallet(), history: [], opening: { [PYUSD]: held, [USDC]: held }, closing: { [PYUSD]: held, [USDC]: held } });
    const rows = bundle(r).csv("balances");
    expect(rows.find((x) => x.asset === "PYUSD")!.price_source).toBe("");
    expect(rows.find((x) => x.asset === "USDC")!.price_source).toBe("DefiLlama");
  });

  it("shows an exposure line with an unpriced holding as n/a, never $0.00", () => {
    const USDE = CORE_ASSETS.find((a) => a.symbol === "USDe")!.key;
    const EURC = CORE_ASSETS.find((a) => a.symbol === "EURC")!.key;
    // USDe has no quote at all; EURC only at the cutoff.
    const eurcLate = book((a, t) => (a === EURC && t >= END_TS ? new D("1.08") : null));
    const r = build({ scope: "core", raw: emptyWallet(), history: [], opening: { [USDE]: BigInt(100) * E18, [EURC]: BigInt(1000) * BigInt(1_000_000) }, closing: { [USDE]: BigInt(100) * E18, [EURC]: BigInt(1000) * BigInt(1_000_000) }, prices: eurcLate });
    const usde = r.exposures.find((e) => e.label.includes("USDe"))!;
    expect(usde).toMatchObject({ openingQty: "100", openingUsd: null, closingUsd: null, deltaUsd: null });
    const eur = r.exposures.find((e) => e.label.includes("EURC"))!;
    expect(eur).toMatchObject({ openingUsd: null, closingUsd: "1080", deltaUsd: null });
    const csvRow = bundle(r).csv("exposures").find((x) => x.exposure.includes("USDe"))!;
    expect(csvRow.closing_usd).toBe("");
    // A group with nothing held stays at 0.
    expect(r.exposures.find((e) => e.label.startsWith("ETH exposure"))).toMatchObject({ openingUsd: "0", closingUsd: "0" });
  });
});

describe("lots and swaps without a price", () => {
  /** The default fixture prices, with some quotes removed. */
  const without = (skip: (asset: string, t: number) => boolean): PriceBook => {
    const at = (asset: string, t: number) => (skip(asset, t) ? null : uniPrices.at(asset, t));
    return { at, quote: (asset, t) => (at(asset, t) ? { price: at(asset, t)!, ts: t - 60, confidence: 0.99 } : null) };
  };
  const bridgeOk = (r: Report) => !r.coverage.find((c) => c.key === "reconciliation")!.messages.some((m) => m.startsWith("Value bridge does not close"));

  it("gives an opening lot with no start-date price an unknown basis, never a period-basis lot at $0", () => {
    const r = build({ prices: without((a, t) => a === UNI && t <= START_TS) });
    expect(r.lots.find((l) => l.asset === UNI && l.boundary === "opening")!.source).toBe("unknown");
    const sold = r.disposals.filter((d) => d.asset === UNI);
    expect(sold.length).toBeGreaterThan(0);
    expect(sold.every((d) => d.basisSource === "unknown" && d.term === "unknown")).toBe(true);
    expect(r.swaps.find((s) => s.hash === "0xsellall")!.basisSource).toBe("shortfall");
  });

  it("gives a token received with no price an unknown basis, never a received lot at $0", () => {
    const r = build({ prices: without((a, t) => a === USDC && t === Number(ts(101))) });
    const lots = r.lots.filter((l) => l.asset === USDC && l.boundary === "closing");
    expect(lots.some((l) => l.source === "received" && new D(l.unitCostUsd).isZero())).toBe(false);
    expect(lots.some((l) => l.source === "unknown")).toBe(true);
  });

  it("books no swap result when neither side has a price: the headline matches the disposals and the bridge closes", () => {
    // UNI is priced at the start (basis 50); at the swap neither UNI nor USDC has a quote.
    const r = build({ prices: without((a, t) => (a === UNI && t > START_TS) || (a === USDC && t === Number(ts(110)))) });
    const swap = r.swaps.find((s) => s.hash === "0xsellall")!;
    expect(swap.realizedUsd).toBeNull();
    expect(r.disposals.filter((d) => d.asset === UNI).every((d) => d.gainUsd === null)).toBe(true);
    const fromDisposals = sumMoney(r.tax.years.map((y) => y.realized.net)).usd!;
    expect(new D(r.summary.realizedUsd).toString()).toBe(new D(fromDisposals).toString());
    expect(bridgeOk(r)).toBe(true);
    // The sold basis moves to the USDC bought, so no fake loss appears anywhere.
    const bought = r.lots.filter((l) => l.asset === USDC && l.boundary === "closing" && l.acquiredTs === Number(ts(110)));
    expect(bought.reduce((a, l) => a.add(l.costUsd), new D(0)).toString()).toBe("50");
  });
});

describe("incomplete discovery", () => {
  /** 10,000 rows in distinct blocks, then a failure: the first page is kept. */
  function failingClient(error: Error) {
    const es = new Etherscan("test-key", 1, 1000);
    let calls = 0;
    vi.spyOn(es, "call").mockImplementation(async () => {
      if (calls++ > 0) throw error;
      return Array.from({ length: 10_000 }, (_, i) => tok(i + 1, `0x${i}`, PEPE, POOL, W, E18, "PEPE", "18")) as never;
    });
    return es;
  }

  it("never throws: returns the rows loaded so far, marked incomplete", async () => {
    const res = await failingClient(new EtherscanError("Etherscan tokentx: rate limit")).tokentxHistory(W, 5_000_000, false, 50_000);
    expect(res.complete).toBe(false);
    expect(res.rows).toHaveLength(9_999); // rows of the last block are refetched by the next page
    expect(res.error).toContain("rate limit");
  });

  it("stops at the row limit and says so", async () => {
    const res = await failingClient(new Error("not reached")).tokentxHistory(W, 5_000_000, false, 5_000);
    expect(res.complete).toBe(false);
    expect(res.error).toContain("stopped after 9999 rows (limit 5000)");
  });

  it("marks token discovery unavailable, not partial, when no history row could be loaded", () => {
    const failed = discoveryCoverage({ rows: 0, complete: false, error: "Etherscan tokentx: rate limit" }, 0);
    expect(failed.status).toBe("unavailable");
    expect(failed.messages[0]).toContain("could not be loaded");
    expect(discoveryCoverage({ rows: 10, complete: false, error: "rate limit" }, 1).status).toBe("partial");
  });

  it("still builds the report, with a partial token_discovery check in the screen, PDF and CSV", async () => {
    const r = build({ historyComplete: false });
    const check = r.coverage.find((c) => c.key === "token_discovery")!;
    expect(check.status).toBe("partial");
    expect(coverageStatus(r).level).toBe("Partial");
    expect(dataNotes(r).some((m) => m.startsWith("Token discovery before the start date is incomplete"))).toBe(true);
    // Without the full history, transfer-derived quantities are not trusted.
    expect(r.unpricedTokens.find((t) => t.asset === WEIRD)!.openingQty).toBeNull();

    const { csv, manifest } = bundle(r);
    expect(manifest.coverage.find((c: CoverageCheck) => c.key === "token_discovery").status).toBe("partial");
    expect(Object.fromEntries(csv("summary").map((x) => [x.field, x.value])).data_coverage).toBe("Partial");
    const text = flat(pdfText(await renderToBuffer(<ReportPdf r={r} />)));
    expect(text).toContain("Token discovery before the start date is incomplete");
    // Same report id and the same coverage statuses in the PDF and the manifest.
    expect(text).toContain(r.meta.reportId);
    for (const c of manifest.coverage as CoverageCheck[]) expect(text).toContain(`${c.label} ${c.status}`);
  });
});
