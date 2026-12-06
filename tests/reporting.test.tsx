import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { D } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport, type PriceBook } from "@/lib/engine/compute";
import { normalize } from "@/lib/engine/normalize";
import { csvTables, fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { fmtUsd } from "@/lib/format";
import { computeReportId, verifyReportId } from "@/lib/snapshot";
import { statusLine } from "@/lib/status";
import type { CounterpartyType, RawWalletData, Report } from "@/lib/types";
import { END_TS, EOA, GAS_TXS, START_TS, USDC, W, coreAssets, prices, sampleWallet } from "./fixtures";
import { parseCsv } from "./helpers/csv";
import { csvFacts, mismatches, pdfFacts } from "./helpers/exportFacts";
import { pdfText } from "./helpers/pdfText";

const E18 = BigInt(10) ** BigInt(18);
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
const cp = (a: string): CounterpartyType => (a === EOA ? "eoa" : "contract");

/** Prices with quote times, like the real DefiLlama book (quote 60 s before the asked time). */
const quoted: PriceBook = {
  at: prices.at,
  quote: (asset, ts) => {
    const p = prices.at(asset, ts);
    return p ? { price: p, ts: ts - 60, confidence: 0.99 } : null;
  },
};

interface Opts {
  raw?: RawWalletData;
  closing?: Record<string, bigint>;
  opening?: Record<string, bigint>;
  endTs?: number;
  requestedEndTs?: number;
  generatedAt?: string;
}

function build(o: Opts = {}): Report {
  const assets = coreAssets();
  const n = normalize(W, o.raw ?? sampleWallet());
  const universe = new Set(assets.keys());
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf: (k) => assets.get(k)?.symbol ?? "?", counterpartyType: cp });
  const gas = BigInt(GAS_TXS) * BigInt(10) ** BigInt(15);
  return computeReport({
    scope: "core",
    meta: {
      version: "test",
      generatedAt: o.generatedAt ?? "2023-11-16T00:00:00.000Z",
      wallet: W,
      ensName: null,
      chain: "Ethereum mainnet",
      startDate: "2023-11-14",
      endDate: "2023-11-16",
      startTs: START_TS,
      endTs: o.endTs ?? END_TS,
      requestedEndTs: o.requestedEndTs,
      startBlock: 100,
      endBlock: 200,
      startBlockHash: "0x" + "a".repeat(64),
      endBlockHash: "0x" + "b".repeat(64),
    },
    assets,
    unpricedTokens: new Map([...n.tokens].filter(([k]) => !universe.has(k)).map(([k, m]) => [k, { ...m, exclusionReason: "spam_or_unlisted" as const }])),
    groups,
    opening: { [ETH_KEY]: BigInt(10) * E18, [USDC]: BigInt(1000) * BigInt(1_000_000), ...o.opening },
    closing: { [ETH_KEY]: BigInt(9) * E18 - E18 / BigInt(2) - gas, [USDC]: BigInt(7100) * BigInt(1_000_000), [WETH_ADDRESS]: E18 / BigInt(2), ...o.closing },
    prices: quoted,
    counterpartyType: cp,
  });
}

const pdfOf = async (r: Report) => pdfText(await renderToBuffer(<ReportPdf r={r} />));
const bundle = (r: Report) => {
  const files = zipFiles(r);
  const base = fileBase(r);
  const csv = (id: string) => parseCsv(files[`${base}_${id}.csv`]);
  const manifest = JSON.parse(files[`${base}_manifest.json`]);
  return { files, base, csv, manifest };
};
const total = (rows: Record<string, string>[], col: string, where: (r: Record<string, string>) => boolean = () => true) =>
  rows.filter(where).reduce((a, r) => a.add(new D(r[col] || "0")), new D(0));

describe("snapshot id", () => {
  it("is the same in the report, every CSV file, the manifest and every PDF page", async () => {
    const r = build();
    expect(r.meta.reportId).toMatch(/^[0-9a-f]{16}$/);
    expect(verifyReportId(r)).toBe(true);
    const { csv, manifest, files, base } = bundle(r);
    expect(manifest.reportId).toBe(r.meta.reportId);
    expect(csv("summary").find((x) => x.field === "report_id")!.value).toBe(r.meta.reportId);
    for (const id of Object.keys(csvTables(r)).filter((k) => k !== "summary")) {
      for (const row of csv(id)) expect(row.report_id).toBe(r.meta.reportId);
    }
    expect(JSON.parse(files[`${base}_report.json`]).meta.reportId).toBe(r.meta.reportId);
    const text = await pdfOf(r);
    expect(text.split(`Report ID ${r.meta.reportId}`).length - 1).toBeGreaterThanOrEqual(4); // header + 3 page footers
  }, 30_000);

  it("ignores the build time but changes with the data", () => {
    const a = build({ generatedAt: "2023-11-16T00:00:00.000Z" });
    const b = build({ generatedAt: "2024-01-01T12:00:00.000Z" });
    const c = build({ endTs: END_TS - 60 });
    expect(b.meta.reportId).toBe(a.meta.reportId);
    expect(c.meta.reportId).not.toBe(a.meta.reportId);
    const tampered = structuredClone(a);
    tampered.summary.closingUsd = "1";
    expect(computeReportId(tampered)).not.toBe(a.meta.reportId);
  });
});

describe("PDF and CSV from one snapshot", () => {
  it("agree on cutoff, closing block and every headline figure at display precision", async () => {
    const r = build({ endTs: END_TS - 3600, requestedEndTs: END_TS });
    const { files, base } = bundle(r);
    const fromCsv = csvFacts(files[`${base}_summary.csv`]);
    const fromPdf = pdfFacts(await pdfOf(r));
    for (const k of ["reportId", "endBlock", "cutoff", "openingCents", "closingCents", "netExternalCents", "periodChangeCents"] as const) {
      expect(fromCsv[k], k).toBeDefined();
      expect(fromPdf[k], k).toBeDefined();
    }
    expect(mismatches(fromCsv, fromPdf)).toEqual([]);
  }, 30_000);

  it("reports two different builds as a mismatch", async () => {
    const a = build();
    const b = build({ endTs: END_TS - 3600, requestedEndTs: END_TS, closing: { [USDC]: BigInt(7150) * BigInt(1_000_000) } });
    const { files, base } = bundle(a);
    const diff = mismatches(csvFacts(files[`${base}_summary.csv`]), pdfFacts(await pdfOf(b)));
    expect(diff.some((d) => d.startsWith("reportId"))).toBe(true);
    expect(diff.some((d) => d.startsWith("closingCents"))).toBe(true);
  }, 30_000);
});

describe("CSV bundle", () => {
  it("keeps one grain per file and lists every file with its role and row count", () => {
    const r = build();
    const { csv, manifest, files } = bundle(r);
    const balances = csv("balances");
    expect(balances.map((b) => b.asset)).toEqual(["ETH", "WETH", "USDC", "USDT", "DAI", "EURC", "WBTC", "cbBTC", "USDS", "USDe", "RLUSD", "PYUSD"]);
    expect(csv("exposures").length).toBe(r.exposures.length);
    expect(csv("gas").some((g) => g.activity === "Total")).toBe(false);
    for (const f of manifest.files) {
      expect(files[f.file], f.file).toBeDefined();
      if (f.file.endsWith(".csv")) expect(parseCsv(files[f.file]).length).toBe(f.rows);
    }
    expect(manifest.files.map((f: { role: string }) => f.role)).toEqual(expect.arrayContaining(["per_asset", "per_event", "per_fee_paying_tx", "snapshot"]));
    expect(manifest.blocks.end).toEqual({ number: 200, hash: "0x" + "b".repeat(64) });
    expect(manifest.coverage.map((c: { key: string }) => c.key)).toEqual(expect.arrayContaining(["period", "prices", "unpriced_tokens", "reconciliation"]));
  });

  it("gives every ledger row a unique event id that the other files reference", () => {
    const r = build();
    const { csv } = bundle(r);
    const ids = csv("ledger").map((l) => l.event_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("0xswap:ETH:gas");
    const known = new Set(ids);
    const refs = [
      ...csv("transfers").map((t) => t.event_id),
      ...csv("fees").map((f) => f.event_id),
      ...csv("swaps").flatMap((s) => [...s.event_ids.split(" | "), ...(s.gas_event_id ? [s.gas_event_id] : [])]),
      ...csv("review_items").flatMap((x) => x.event_ids.split(" | ")),
    ];
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(known.has(ref), ref).toBe(true);
  });

  it("rebuilds the headline figures from the rows at full precision", () => {
    const raw = sampleWallet();
    // A partial (rewards) and a full (principal) beacon withdrawal.
    raw.beacon.push(
      { withdrawalIndex: "1", validatorIndex: "77", address: W, amount: "50000000", blockNumber: "150", timestamp: String(START_TS + 50 * 12) },
      { withdrawalIndex: "2", validatorIndex: "78", address: W, amount: "32010000000", blockNumber: "151", timestamp: String(START_TS + 51 * 12) },
    );
    const gas = BigInt(GAS_TXS) * BigInt(10) ** BigInt(15);
    const r = build({ raw, closing: { [ETH_KEY]: BigInt(9) * E18 - E18 / BigInt(2) - gas + BigInt("32060000000000000000") } });
    expect(r.summary.reconciled).toBe(true);
    const { csv, manifest } = bundle(r);
    const sum = Object.fromEntries(csv("summary").filter((x) => /^-?\d+(\.\d+)?$/.test(x.value)).map((x) => [x.field, new D(x.value)]));
    expect(total(csv("balances"), "opening_usd").eq(sum.tracked_assets_opening_usd)).toBe(true);
    expect(total(csv("balances"), "closing_usd").eq(sum.tracked_assets_cutoff_usd)).toBe(true);
    expect(total(csv("transfers"), "usd_signed").add(sum.scope_swaps_net_usd).eq(sum.net_external_flows_usd)).toBe(true);
    expect(total(csv("transfers"), "usd", (t) => t.evidence === "likely_staking_rewards").eq(sum.likely_staking_rewards_usd)).toBe(true);
    expect(total(csv("transfers"), "usd", (t) => t.evidence === "returned_principal").eq(sum.returned_staking_principal_usd)).toBe(true);
    expect(sum.likely_staking_rewards_usd.toFixed()).toBe("100"); // 0.05 ETH at 2,000
    expect(total(csv("fees"), "fee_usd").eq(sum.gas_usd)).toBe(true);
    expect(total(csv("fees"), "fee_eth").eq(sum.gas_eth)).toBe(true);
    expect(total(csv("swaps"), "swap_result_usd").eq(sum.swap_results_usd)).toBe(true);
    expect(sum.period_value_change_usd.eq(sum.tracked_assets_cutoff_usd.sub(sum.tracked_assets_opening_usd).sub(sum.net_external_flows_usd))).toBe(true);
    expect(manifest.figureSources.find((f: { figure: string }) => f.figure === "gas_usd").rule).toBe("sum(fees.csv fee_usd)");
    expect(r.bridge.map((b) => b.key)).toEqual(expect.arrayContaining(["inStakingRewards", "inStakingPrincipal"]));
  });

  it("adds price provenance, basis source, classification and exclusion columns", () => {
    const { csv } = bundle(build());
    const ledger = csv("ledger");
    const gasRow = ledger.find((l) => l.event_id === "0xswap:ETH:gas")!;
    expect(gasRow.price_source).toBe("DefiLlama");
    expect(gasRow.price_quote_ts_utc).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(gasRow.price_confidence).toBe("0.99");
    expect(gasRow.basis_source).toBe("period");
    expect(ledger.find((l) => l.asset === "SCAM")!.exclusion_reason).toBe("spam_or_unlisted");
    expect(csv("unpriced_tokens")[0].exclusion_reason).toBe("spam_or_unlisted");
    const fee = csv("fees").find((f) => f.tx_hash === "0xfailed")!;
    expect(fee).toMatchObject({ receipt_status: "failed", gas_used: "50000", effective_gas_price_wei: "20000000000", fee_eth: "0.001" });
    const send = csv("transfers").find((t) => t.tx_hash === "0xsend")!;
    expect(send).toMatchObject({ qty_signed: "-1", usd_signed: "-2000", classification_status: "confirmed" });
  });
});

describe("basis provenance", () => {
  it("labels swaps by the lots they used", () => {
    const raw = sampleWallet();
    const t = raw.tokenTransfers[1];
    // Later sell of 500 USDC for WETH: FIFO reaches only lots bought inside the period.
    raw.tokenTransfers.push(
      { ...t, hash: "0xlate", blockNumber: "120", timeStamp: String(START_TS + 20 * 12), value: String(500 * 1_000_000) },
      { ...t, hash: "0xlate", blockNumber: "120", timeStamp: String(START_TS + 20 * 12), contractAddress: WETH_ADDRESS, tokenSymbol: "WETH", tokenDecimal: "18", from: t.to, to: W, value: (E18 / BigInt(4)).toString() },
    );
    const r = build({ raw, closing: { [USDC]: BigInt(6600) * BigInt(1_000_000), [WETH_ADDRESS]: (E18 * BigInt(3)) / BigInt(4) } });
    const bySwap = Object.fromEntries(r.swaps.map((s) => [s.hash, s]));
    expect(bySwap["0xcow"].resultLabel).toBe("Swap result vs. period basis");
    expect(bySwap["0xcow"].basisNotes).toContain("Historical acquisition basis unavailable");
    expect(bySwap["0xswap"].basisSource).toBe("mixed");
    expect(bySwap["0xlate"].resultLabel).toBe("Swap result (in-period basis)");
    expect(bySwap["0xlate"].basisNotes).toEqual([]);
  });
});

describe("page one and labels", () => {
  it("shows statuses, open questions, the partial period and the renamed headline", async () => {
    const r = build({ endTs: END_TS - 3600, requestedEndTs: END_TS });
    expect(statusLine(r)).toBe("12/12 tracked asset quantities reconcile \u00b7 No items need classification");
    const text = await pdfOf(r);
    // Text runs break at line wraps and some punctuation, so compare with spaces collapsed.
    expect(text.replace(/\s+/g, " ")).toContain(statusLine(r));
    expect(text).toMatch(/Partial period, data to \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
    expect(text).toContain("Data coverage");
    expect(text).toContain("Period value change after external and scope flows");
    expect(text).not.toContain("Investment result");
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toMatch(/Swap result vs\. period basis: \+\$1,100\.00/);
    expect(flat).toContain("Historical acquisition basis unavailable");
    expect(r.coverage.find((c) => c.key === "period")!.status).toBe("partial");
  }, 30_000);

  it("lists a provisional contract outflow as an open question", async () => {
    const raw = sampleWallet();
    raw.tokenTransfers.push({ ...raw.tokenTransfers[1], hash: "0xdeposit2", blockNumber: "130", timeStamp: String(START_TS + 30 * 12), to: "0x7777777777777777777777777777777777777777", value: "12478275" });
    const r = build({ raw, closing: { [USDC]: BigInt(7100) * BigInt(1_000_000) - BigInt(12478275) } });
    expect(statusLine(r)).toBe("12/12 tracked asset quantities reconcile \u00b7 1 item needs classification");
    const q = r.review[0];
    expect(q.classificationStatus).toBe("provisional");
    expect(q.question).toContain("Provisional outflow from tracked assets");
    expect(fmtUsd(q.usd)).toBe("$12.48");
    expect(r.ledger.find((l) => l.eventId === "0xdeposit2:" + USDC + ":out")!.classificationStatus).toBe("provisional");
    const text = await pdfOf(r);
    expect(text).toContain("Open questions (1)");
    expect(text).toContain("Provisional outflows to contracts (review)");
  }, 30_000);

  it("shows dust as <$0.01 with its sign and a true zero as $0.00", async () => {
    expect(fmtUsd("0.004")).toBe("<$0.01");
    expect(fmtUsd("0.004", { sign: true })).toBe("+<$0.01");
    expect(fmtUsd("-0.004")).toBe("-<$0.01");
    expect(fmtUsd("0")).toBe("$0.00");
    expect(fmtUsd("0", { sign: true })).toBe("$0.00");
    const r = build();
    r.bridge.find((b) => b.key === "gap")!.usd = "-0.0004";
    expect(await pdfOf(r)).toContain("-<$0.01");
  }, 30_000);

  it("shows a missing price as n/a with a coverage entry, never a silent 0", async () => {
    const r = build({ opening: { [DAI]: BigInt(5) * E18 }, closing: { [DAI]: BigInt(5) * E18 } });
    const dai = r.balances.find((b) => b.symbol === "DAI")!;
    expect(dai.openingUsd).toBeNull();
    expect(dai.active).toBe(true);
    const prices = r.coverage.find((c) => c.key === "prices")!;
    expect(prices.status).toBe("partial");
    expect(prices.count).toBe(2);
    expect(prices.messages.join(" ")).toContain("DAI");
    const text = await pdfOf(r);
    expect(text).toContain("No start-date price for DAI");
    expect(bundle(r).csv("balances").find((b) => b.asset === "DAI")!.opening_usd).toBe("");
  }, 30_000);

  it("keeps an active asset that closes at zero in the main table and moves inactive ones to the appendix", async () => {
    const raw = sampleWallet();
    raw.tokenTransfers.push({ ...raw.tokenTransfers[2], hash: "0xwethout", blockNumber: "140", timeStamp: String(START_TS + 40 * 12), from: W, to: EOA, value: (E18 / BigInt(2)).toString() });
    const r = build({ raw, closing: { [WETH_ADDRESS]: BigInt(0) } });
    expect(r.summary.reconciled).toBe(true);
    const weth = r.balances.find((b) => b.symbol === "WETH")!;
    expect(weth).toMatchObject({ active: true, closingQty: "0" });
    const text = await pdfOf(r);
    const assets = text.slice(text.indexOf("Assets held or moved"), text.indexOf("Balance roll-forward"));
    expect(assets).toContain("WETH");
    expect(assets).not.toContain("USDT");
    expect(text).toContain("no movement: USDT, DAI, EURC, WBTC, cbBTC, USDS, USDe, RLUSD, PYUSD.");
  }, 30_000);
});
