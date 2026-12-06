// Phase 1 coverage: full-history token discovery, exclusion reasons, depegs, missing
// quotes and incomplete discovery. Fixture data only: no network, no API keys.
import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it, vi } from "vitest";
import { CORE_ASSETS, ETH_KEY, WETH_ADDRESS, isRebasing } from "@/lib/config/tokens";
import { D, type Dec } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport, type PriceBook } from "@/lib/engine/compute";
import { discoverTokens, discoveryCoverage, isCandidate, splitByPrice } from "@/lib/engine/discovery";
import { normalize } from "@/lib/engine/normalize";
import { fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { Etherscan, EtherscanError } from "@/lib/providers/etherscan";
import { coverageStatus, dataNotes, statusLine } from "@/lib/status";
import type { AssetInfo, CoverageCheck, CounterpartyType, EsTokenTx, RawWalletData, Report, Scope } from "@/lib/types";
import { END_TS, EOA, GAS_TXS, PEPE, POOL, SPAM, START_TS, USDC, W, coreAssets, prices, sampleWallet } from "./fixtures";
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
  const candidates = [...discovered.entries()].filter(([k, d]) => !core.has(k) && isCandidate(d, isRebasing(k, d.meta.symbol))).map(([k]) => k);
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
    expect(sum.schema_version).toBe("5");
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
