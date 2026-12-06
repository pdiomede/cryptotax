// Phase 2: liquid staking and savings tokens. Rebase evidence, rate changes, linked
// conversions, conversion estimates and missing rates. Fixture data only: no network.
import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { EETH, ETHERFI_LIQUIDITY_POOL, RETH, STAKING_ASSETS, STETH, SUSDS, WSTETH, ZERO_ADDRESS, stakingAssetInfo } from "@/lib/config/staking";
import { CORE_ASSETS, ETH_KEY } from "@/lib/config/tokens";
import { D } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport, type PriceQuote } from "@/lib/engine/compute";
import { normalize } from "@/lib/engine/normalize";
import { type StakingRates, withConversionEstimates } from "@/lib/engine/staking";
import { fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { ESTIMATE_LABEL, REVIEW_QUESTION } from "@/lib/labels";
import { coverageStatus } from "@/lib/status";
import type { AssetInfo, CounterpartyType, EsNormalTx, EsTokenTx, RawWalletData, Report, Scope } from "@/lib/types";
import { END_TS, EOA, START_TS, W, prices as basePrices } from "./fixtures";
import { csvFacts, mismatches, pdfFacts } from "./helpers/exportFacts";
import { parseCsv } from "./helpers/csv";
import { pdfText } from "./helpers/pdfText";

const E18 = BigInt(10) ** BigInt(18);
const USDS = CORE_ASSETS.find((a) => a.symbol === "USDS")!.key;
const e = (x: string) => BigInt(new D(x).mul(new D(10).pow(18)).toFixed(0));
const ts = (block: number) => String(START_TS + (block - 100) * 12);
const cp = (a: string): CounterpartyType => (a === EOA ? "eoa" : "contract");
const flat = (s: string) => s.replace(/\s+/g, " ");

function tok(block: number, hash: string, contract: string, from: string, to: string, value: bigint, symbol: string): EsTokenTx {
  return { blockNumber: String(block), timeStamp: ts(block), hash, from, to, value: value.toString(), contractAddress: contract, tokenName: symbol, tokenSymbol: symbol, tokenDecimal: "18", transactionIndex: "0" };
}
function tx(block: number, hash: string, to: string, value: bigint): EsNormalTx {
  return { blockNumber: String(block), timeStamp: ts(block), hash, transactionIndex: "0", from: W, to, value: value.toString(), gasPrice: "0", gasUsed: "0", isError: "0", input: "0x", methodId: "0x" };
}
const raw = (tokenTransfers: EsTokenTx[] = [], txs: EsNormalTx[] = []): RawWalletData => ({ txs, internals: [], tokenTransfers, beacon: [] });

function assets(): Map<string, AssetInfo> {
  const m = new Map(CORE_ASSETS.map((a) => [a.key, a]));
  for (const s of STAKING_ASSETS) m.set(s.key, stakingAssetInfo(s));
  return m;
}

/** Market quotes: ETH 2,000 then 2,500, stETH the same, USDS at 1. Others come from `extra` or are missing. */
type Market = (asset: string, t: number) => PriceQuote | null;
const market =
  (extra: Market = () => null): Market =>
  (asset, t) => {
    const x = extra(asset, t);
    if (x) return x;
    if (asset === USDS) return { price: new D(1), ts: t, confidence: 0.99 };
    const p = basePrices.at(asset, t);
    return p ? { price: p, ts: t, confidence: 0.99 } : null;
  };

const fact = (rate: string, shares: bigint | null = null) => ({ rate, shares });
const ok = { opening: false, closing: false };

function build(o: { raw?: RawWalletData; opening: Record<string, bigint>; closing: Record<string, bigint>; rates: Map<string, StakingRates>; scope?: Scope; extra?: Market }): Report {
  const a = assets();
  const n = normalize(W, o.raw ?? raw());
  const universe = new Set(a.keys());
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf: (k) => a.get(k)?.symbol ?? "?", counterpartyType: cp });
  const quote = withConversionEstimates(market(o.extra), o.rates, { startTs: START_TS, endTs: END_TS });
  return computeReport({
    scope: o.scope ?? "all",
    meta: { version: "test", generatedAt: "", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "2023-11-14", endDate: "2023-11-15", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
    assets: a,
    unpricedTokens: new Map(),
    groups,
    opening: o.opening,
    closing: o.closing,
    prices: { at: (k, t) => quote(k, t)?.price ?? null, quote },
    counterpartyType: cp,
    stakingRates: o.rates,
  });
}

/** Every staking row: opening + transfers + conversions + rebase + unexplained = closing. */
function explainedAddsUp(r: Report) {
  for (const x of r.staking) {
    const sum = new D(x.opening.qty).add(x.transferQty).add(x.conversionQty).add(x.rebaseQty).add(x.unexplainedQty);
    expect(sum.toFixed(), x.symbol).toBe(new D(x.closing.qty).toFixed());
  }
  // Roll-forward: opening + every classified flow + rebase (+ any shown difference) = on-chain closing.
  for (const x of r.rollforward) expect(new D(x.computedClosing).add(x.difference).toFixed(), x.symbol).toBe(new D(x.onchainClosing).toFixed());
}

const bundle = (r: Report) => {
  const files = zipFiles(r);
  const base = fileBase(r);
  return { files, base, csv: (id: string) => parseCsv(files[`${base}_${id}.csv`]), manifest: JSON.parse(files[`${base}_manifest.json`]) };
};

describe("stETH rebase", () => {
  it("shows a balance increase with unchanged shares as a rebase backed by evidence", () => {
    // 0.8 shares at 1.25 ETH per share = 1 stETH; the share rate rises to 1.2625: 1.01 stETH.
    const shares = e("0.8");
    const r = build({
      opening: { [STETH]: E18 },
      closing: { [STETH]: e("1.01") },
      rates: new Map([[STETH, { opening: fact("1.25", shares), closing: fact("1.2625", shares), failed: ok }]]),
    });
    const row = r.staking.find((x) => x.asset === STETH)!;
    expect(row.rebaseQty).toBe("0.01");
    expect(row.rebaseEvidence).toBe("shares_unchanged");
    expect(row.transferQty).toBe("0");
    expect(row.movementTypes).toEqual(["rebase"]);
    expect(r.ledger.find((l) => l.movementType === "rebase")!.categoryLabel).toBe("Rebase (evidence: shares unchanged)");
    expect(r.summary.reconciled).toBe(true);
    expect(r.coverage.find((c) => c.key === "conversion_rates")!.status).toBe("complete");
    explainedAddsUp(r);
  });

  it("absorbs the 1-2 wei that a stETH transfer loses to share rounding", () => {
    // Received 1 stETH by transfer, but the balance shows 2 wei less; shares and rate unchanged otherwise.
    const r = build({
      raw: raw([tok(110, "0xin", STETH, EOA, W, E18, "stETH")]),
      opening: {},
      closing: { [STETH]: E18 - BigInt(2) },
      rates: new Map([[STETH, { opening: fact("1.25", BigInt(0)), closing: fact("1.25", e("0.8")), failed: ok }]]),
    });
    const row = r.staking[0];
    expect(row.unexplainedQty).toBe("0");
    expect(row.rebaseEvidence).toBe("share_rate");
    expect(r.summary.reconciled).toBe(true);
    explainedAddsUp(r);
  });
});

describe("rate tokens", () => {
  it("shows wstETH with unchanged shares as a rate change, not a rebase", () => {
    const r = build({
      opening: { [WSTETH]: E18 * BigInt(2) },
      closing: { [WSTETH]: E18 * BigInt(2) },
      rates: new Map([[WSTETH, { opening: fact("1.2"), closing: fact("1.23"), failed: ok }]]),
    });
    const row = r.staking.find((x) => x.asset === WSTETH)!;
    expect(row.rebaseQty).toBe("0");
    expect(row.transferQty).toBe("0");
    expect(row.rateChangeUnderlying).toBe("0.06");
    expect(row.underlyingSymbol).toBe("stETH");
    expect(row.movementTypes).toEqual(["rate_change"]);
    const ledger = r.ledger.find((l) => l.movementType === "rate_change")!;
    expect(ledger.qty).toBe("0");
    expect(ledger.underlyingQty).toBe("0.06");
    expect(r.rollforward.find((x) => x.asset === WSTETH)!.rebase).toBe("0");
    // No market quote for wstETH: valued from stETH x rate, and labelled as an estimate.
    expect(row.closing.valuationMethod).toBe("conversion_estimate");
    expect(row.closing.usd).toBe(new D("2").mul("1.23").mul(2500).toFixed());
    explainedAddsUp(r);
  });

  it("reports the sUSDS rate rise and prefers the market quote", () => {
    const susdsQuote: Market = (a, t) => (a === SUSDS ? { price: new D(t >= END_TS ? "1.12" : "1.1"), ts: t, confidence: 0.99 } : null);
    const opts = {
      opening: { [SUSDS]: E18 * BigInt(1000) },
      closing: { [SUSDS]: E18 * BigInt(1000) },
      rates: new Map([[SUSDS, { opening: fact("1.1"), closing: fact("1.12"), failed: ok }]]),
    };
    const r = build({ ...opts, extra: susdsQuote });
    const row = r.staking[0];
    expect(row.rateChangeUnderlying).toBe("20");
    expect(row.rateChangeUsd).toBe("20");
    expect(row.closing.valuationMethod).toBe("market_quote");
    expect(row.closing.usd).toBe("1120");

    // Missing or low-confidence quote: the labelled estimate (1,000 x 1.12 x USDS at 1).
    for (const extra of [undefined, ((a, t) => (a === SUSDS ? { price: new D("1.5"), ts: t, confidence: 0.5 } : null)) as Market]) {
      const est = build({ ...opts, extra }).staking[0];
      expect(est.closing.valuationMethod).toBe("conversion_estimate");
      expect(est.closing.usd).toBe("1120");
    }
    const { csv } = bundle(build(opts));
    const bal = csv("balances").find((x) => x.asset === "sUSDS")!;
    expect(bal.valuation_method).toBe("conversion_estimate");
    expect(bal.price_source).toBe(ESTIMATE_LABEL);
    expect(bal.conversion_rate).toBe("1.12");
    expect(bal.underlying_qty).toBe("1120");
    expect(bal.movement_type).toBe("rate_change");
  });
});

describe("linked conversions", () => {
  // Opening 2 stETH (basis $2,000 each). Wrap 1 stETH into 0.8 wstETH, later unwrap 0.4 wstETH into 0.5 stETH.
  const wrapRaw = () =>
    raw([
      tok(110, "0xwrap", STETH, W, WSTETH, E18, "stETH"),
      tok(110, "0xwrap", WSTETH, ZERO_ADDRESS, W, e("0.8"), "wstETH"),
      tok(120, "0xunwrap", WSTETH, W, ZERO_ADDRESS, e("0.4"), "wstETH"),
      tok(120, "0xunwrap", STETH, WSTETH, W, e("0.5"), "stETH"),
    ]);
  const wrapRates = () =>
    new Map<string, StakingRates>([
      [STETH, { opening: fact("1.25", e("1.6")), closing: fact("1.25", e("1.2")), failed: ok }],
      [WSTETH, { opening: fact("1.25"), closing: fact("1.25"), failed: ok }],
    ]);
  const wrapBuild = (scope: Scope = "all") => build({ raw: wrapRaw(), scope, opening: { [STETH]: E18 * BigInt(2) }, closing: { [STETH]: e("1.5"), [WSTETH]: e("0.4") }, rates: wrapRates() });

  it("links a wrap and a redeem, carries the basis and posts no swap result", () => {
    const r = wrapBuild();
    expect(r.swaps).toHaveLength(0);
    expect(r.conversions.map((c) => [c.booking, c.basisUsd, c.fromEventId, c.toEventId])).toEqual([
      ["carried_basis", "2000", `0xwrap:${STETH}:out`, `0xwrap:${WSTETH}:in`],
      ["carried_basis", "1000", `0xunwrap:${WSTETH}:out`, `0xunwrap:${STETH}:in`],
    ]);
    expect(r.summary.realizedUsd).toBe("0");
    expect(r.summary.netExternalUsd).toBe("0");
    expect(r.transfers).toHaveLength(0);
    const questions = r.review.filter((q) => q.question === REVIEW_QUESTION.conversion);
    expect(questions).toHaveLength(2);
    expect(questions[0].eventIds).toEqual([`0xwrap:${STETH}:out`, `0xwrap:${WSTETH}:in`]);
    expect(r.ledger.filter((l) => l.movementType === "conversion")).toHaveLength(4);
    // Lots carried: 1 stETH + 0.4 wstETH (basis 1,000) + 0.5 stETH (basis 1,000): total basis 4,000 kept.
    const unrealized = new D(r.summary.unrealizedUsd);
    expect(unrealized.toFixed(2)).toBe(new D(r.summary.closingUsd).sub(4000).toFixed(2));
    expect(r.rollforward.find((x) => x.asset === WSTETH)!.wrapNet).toBe("0.4");
    explainedAddsUp(r);
  });

  it("lists a conversion between two tokens outside the core scope without counting it", () => {
    const r = wrapBuild("core");
    expect(r.conversions.every((c) => c.booking === "out_of_scope")).toBe(true);
    expect(r.review.filter((q) => q.question === REVIEW_QUESTION.conversion)).toHaveLength(0);
    expect(r.summary.netExternalUsd).toBe("0");
    expect(r.staking.every((x) => !x.inScope)).toBe(true);
  });

  it("moves value out of the core scope on a USDS deposit into sUSDS, with no swap result", () => {
    const r = build({
      raw: raw([tok(110, "0xdep", USDS, W, SUSDS, E18 * BigInt(110), "USDS"), tok(110, "0xdep", SUSDS, ZERO_ADDRESS, W, E18 * BigInt(100), "sUSDS")]),
      scope: "core",
      opening: { [USDS]: E18 * BigInt(110) },
      closing: { [SUSDS]: E18 * BigInt(100) },
      rates: new Map([[SUSDS, { opening: fact("1.1"), closing: fact("1.1"), failed: ok }]]),
    });
    expect(r.conversions[0].booking).toBe("scope_flow");
    expect(r.swaps).toHaveLength(0);
    expect(r.summary.realizedUsd).toBe("0");
    expect(r.summary.scopeSwapsUsd).toBe("-110");
    expect(r.summary.periodChangeUsd).toBe("0");
  });

  it("links ETH staked into stETH and eETH, but leaves an unverified pattern as a swap", () => {
    const stake = raw(
      [
        tok(110, "0xlido", STETH, ZERO_ADDRESS, W, E18 - BigInt(1), "stETH"),
        tok(111, "0xetherfi", EETH, ZERO_ADDRESS, W, E18, "eETH"),
        tok(112, "0xreth", RETH, ZERO_ADDRESS, W, e("0.85"), "rETH"),
        tok(113, "0xother", WSTETH, EOA, W, e("0.8"), "wstETH"),
      ],
      [tx(110, "0xlido", STETH, E18), tx(111, "0xetherfi", ETHERFI_LIQUIDITY_POOL, E18), tx(112, "0xreth", "0xdd3f50f8a6cafbe9b31a427582963f465e745af8", E18), tx(113, "0xother", EOA, E18)],
    );
    const a = assets();
    const groups = groupAndClassify(normalize(W, stake), { wallet: W, universe: new Set(a.keys()), symbolOf: (k) => a.get(k)?.symbol ?? "?", counterpartyType: cp });
    const cat = (h: string) => groups.find((g) => g.hash === h)!.category;
    expect(cat("0xlido")).toBe("CONVERT");
    expect(cat("0xetherfi")).toBe("CONVERT");
    expect(cat("0xreth")).toBe("SWAP"); // Rocket Pool deposit pool not verified
    expect(cat("0xother")).toBe("SWAP"); // not a mint against the token contract
  });
});

describe("missing conversion rate", () => {
  it("marks conversion_rates partial, shows n/a and keeps the review item open", () => {
    const r = build({
      opening: { [WSTETH]: E18 },
      closing: { [WSTETH]: E18 },
      rates: new Map([[WSTETH, { opening: fact("1.2"), closing: null, failed: { opening: false, closing: true } }]]),
    });
    const check = r.coverage.find((c) => c.key === "conversion_rates")!;
    expect(check.status).toBe("partial");
    expect(check.messages[0]).toContain("wstETH");
    expect(coverageStatus(r).level).toBe("Partial");
    const row = r.staking[0];
    expect(row.closing.usd).toBeNull();
    expect(row.closing.valuationMethod).toBeNull();
    expect(row.rateChangeUnderlying).toBeNull();
    const item = r.review.find((q) => q.categoryLabel === "Conversion rate missing")!;
    expect(item.classificationStatus).toBe("needs_review");
    expect(item.question).toBe(REVIEW_QUESTION.rateMissing);
    expect(r.coverage.find((c) => c.key === "prices")!.status).toBe("partial");
  });

  it("keeps a stETH change unexplained when the share reads failed", () => {
    const r = build({
      opening: { [STETH]: E18 },
      closing: { [STETH]: e("1.01") },
      rates: new Map([[STETH, { opening: fact("1.25", e("0.8")), closing: null, failed: { opening: false, closing: true } }]]),
    });
    expect(r.staking[0].unexplainedQty).toBe("0.01");
    expect(r.summary.reconciled).toBe(false);
    expect(r.review.filter((q) => q.question === REVIEW_QUESTION.rateMissing)).toHaveLength(1);
    explainedAddsUp(r);
  });
});

describe("exports", () => {
  it("adds movement and valuation columns, staking.csv and conversions.csv, and the PDF agrees", async () => {
    const r = build({
      raw: raw([
        tok(110, "0xwrap", STETH, W, WSTETH, E18, "stETH"),
        tok(110, "0xwrap", WSTETH, ZERO_ADDRESS, W, e("0.8"), "wstETH"),
      ]),
      opening: { [STETH]: E18 * BigInt(2) },
      closing: { [STETH]: e("1.01"), [WSTETH]: e("0.8") },
      rates: new Map([
        [STETH, { opening: fact("1.25", e("1.6")), closing: fact("1.2625", e("0.8")), failed: ok }],
        [WSTETH, { opening: fact("1.25"), closing: fact("1.2625"), failed: ok }],
      ]),
    });
    expect(r.meta.schemaVersion).toBe(6);
    const { csv, manifest, base } = bundle(r);
    const roles = Object.fromEntries((manifest.files as { file: string; role: string }[]).map((f) => [f.file, f.role]));
    expect(roles[`${base}_staking.csv`]).toBe("per_staking_token");
    expect(roles[`${base}_conversions.csv`]).toBe("per_conversion");

    const ledger = csv("ledger");
    expect(Object.keys(ledger[0])).toEqual(expect.arrayContaining(["movement_type", "valuation_method", "conversion_rate", "underlying_qty"]));
    expect(new Set(ledger.map((l) => l.movement_type))).toEqual(new Set(["conversion", "rebase", "rate_change"]));
    const conv = csv("conversions");
    expect(conv).toHaveLength(1);
    expect(conv[0].from_event_id).toBe(`0xwrap:${STETH}:out`);
    expect(conv[0].to_event_id).toBe(`0xwrap:${WSTETH}:in`);
    const staking = csv("staking");
    expect(staking.map((x) => x.asset)).toEqual(["stETH", "wstETH"]);
    expect(staking[0].rebase_evidence).toBe("share_rate");
    expect(csv("rollforward")[0]).toHaveProperty("wrap_convert");
    expect(Object.fromEntries(csv("summary").map((x) => [x.field, x.value])).schema_version).toBe("6");

    // Opening total rebuilt from balances.csv rows counted in totals.
    const counted = csv("balances").filter((x) => x.counted_in_totals === "yes");
    const opening = counted.reduce((acc, x) => acc.add(x.opening_usd || "0"), new D(0));
    expect(opening.toFixed(2)).toBe(new D(r.summary.openingUsd).toFixed(2));

    const text = flat(pdfText(await renderToBuffer(<ReportPdf r={r} />)));
    expect(text).toContain("Staking and savings tokens (2)");
    expect(text).toContain("Conversions (1)");
    expect(text).toContain(ESTIMATE_LABEL);
    expect(text).toContain("Wrap/convert");
    const summary = zipFiles(r)[`${base}_summary.csv`];
    expect(mismatches(pdfFacts(pdfText(await renderToBuffer(<ReportPdf r={r} />))), csvFacts(summary))).toEqual([]);
    for (const c of manifest.coverage as { label: string; status: string }[]) expect(text).toContain(`${c.label} ${c.status}`);
  });
});

describe("conversion estimates", () => {
  it("chains wstETH to stETH to ETH and uses the nearest boundary rate in the period", () => {
    const rates = new Map<string, StakingRates>([[WSTETH, { opening: fact("1.2"), closing: fact("1.3"), failed: ok }]]);
    const q = withConversionEstimates(market(), rates, { startTs: START_TS, endTs: END_TS });
    expect(q(WSTETH, START_TS + 10)!.price.toFixed()).toBe("2400"); // 1.2 x stETH 2,000
    expect(q(WSTETH, END_TS)!.price.toFixed()).toBe("3250"); // 1.3 x 2,500
    expect(q(WSTETH, END_TS)!.method).toBe("conversion_estimate");
    expect(q(ETH_KEY, END_TS)!.method).toBe("market_quote");
  });
});
