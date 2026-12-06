import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { D, type Dec } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport } from "@/lib/engine/compute";
import { type CostMethod, type Lot, LotBook } from "@/lib/engine/lots";
import { normalize } from "@/lib/engine/normalize";
import { buildTaxSummary, holdingTerm } from "@/lib/engine/tax";
import { fxSeries, parseEcbCsv } from "@/lib/providers/ecb";
import { csvTables, fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { fmtUsd } from "@/lib/format";
import type { CounterpartyType, DisposalRow } from "@/lib/types";
import { parseCsv } from "./helpers/csv";
import { pdfText } from "./helpers/pdfText";
import { END_TS, EOA, GAS_TXS, START_TS, USDC, W, coreAssets, prices, sampleWallet } from "./fixtures";

const E18 = BigInt(10) ** BigInt(18);
const DAY = 86400;
const c = (v: string | null | undefined) => new D(v ?? "NaN").toFixed(2);
const cpType = (a: string): CounterpartyType => (a === EOA ? "eoa" : "contract");

/** 1.25 USD per EUR until 100 days before the start, 1.10 after. */
const fx = (ts: number): Dec | null => new D(ts < START_TS - 100 * DAY ? "1.25" : "1.10");

/** History lots at the start: 6 ETH bought at $1,000 400 days earlier, 4 ETH at $1,800 30 days earlier. */
function historyLots(extraEth = 0): Map<string, Lot[]> {
  const hb = new LotBook("fifo", fx);
  hb.add(ETH_KEY, new D(6 + extraEth), new D(1000), START_TS - 400 * DAY);
  hb.add(ETH_KEY, new D(4), new D(1800), START_TS - 30 * DAY);
  return hb.snapshot();
}

function build(opts: { costMethod?: CostMethod; openingLots?: Map<string, Lot[]>; fx?: typeof fx } = {}) {
  const assets = coreAssets();
  const n = normalize(W, sampleWallet());
  const universe = new Set(assets.keys());
  const symbolOf = (k: string) => assets.get(k)?.symbol ?? n.tokens.get(k)?.symbol ?? "?";
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf, counterpartyType: cpType });
  const gas = BigInt(GAS_TXS) * BigInt(10) ** BigInt(15);
  return computeReport({
    scope: "core",
    meta: { version: "test", generatedAt: "", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "", endDate: "", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
    assets,
    unpricedTokens: new Map([...n.tokens].filter(([k]) => !universe.has(k))),
    groups,
    opening: { [ETH_KEY]: BigInt(10) * E18, [USDC]: BigInt(1000) * BigInt(1_000_000) },
    closing: {
      [ETH_KEY]: BigInt(10) * E18 + E18 - BigInt(2) * E18 + E18 / BigInt(2) - E18 - gas,
      [USDC]: BigInt(7100) * BigInt(1_000_000),
      [WETH_ADDRESS]: E18 / BigInt(2),
    },
    prices,
    counterpartyType: cpType,
    costMethod: opts.costMethod,
    fx: opts.fx,
    openingLots: opts.openingLots,
  });
}

const cowSale = (r: ReturnType<typeof build>) => r.disposals.filter((d) => d.hash === "0xcow");
const sum = (rows: DisposalRow[], f: (d: DisposalRow) => string | null) => rows.reduce((a, d) => a.add(f(d) ?? 0), new D(0));

describe("lot book methods", () => {
  const book = (m: CostMethod) => {
    const b = new LotBook(m);
    b.add("X", new D(1), new D(100), 1);
    b.add("X", new D(1), new D(300), 2);
    return b;
  };

  it("takes the oldest lot first with FIFO, the newest with LIFO and the pooled cost with average", () => {
    expect(book("fifo").consume("X", new D(1)).basis.toString()).toBe("100");
    expect(book("lifo").consume("X", new D(1)).basis.toString()).toBe("300");
    const avg = book("average");
    expect(avg.consume("X", new D(1)).basis.toString()).toBe("200");
    // Average keeps the acquisition dates for the holding period.
    expect(avg.lotsOf("X").map((l) => l.acquiredTs)).toEqual([2]);
  });

  it("keeps each lot's EUR cost at the rate of its acquisition day", () => {
    const b = new LotBook("fifo", fx);
    b.add("X", new D(1), new D(1250), START_TS - 200 * DAY);
    b.add("X", new D(1), new D(1100), START_TS);
    const r = b.consume("X", new D(2));
    expect(r.basis.toString()).toBe("2350");
    expect(r.basisEur!.toString()).toBe("2000");
  });

  it("splits holding periods at 365 days and leaves start-date lots unknown", () => {
    expect(holdingTerm(0, 365 * DAY, "acquired")).toEqual({ days: 365, term: "short" });
    expect(holdingTerm(0, 366 * DAY, "acquired")).toEqual({ days: 366, term: "long" });
    expect(holdingTerm(0, 900 * DAY, "period").term).toBe("unknown");
  });
});

describe("disposals and the realized result", () => {
  it("sums the swap disposal rows to the swap results, lot slice by lot slice", () => {
    for (const costMethod of ["fifo", "lifo", "average"] as CostMethod[]) {
      const r = build({ costMethod, openingLots: historyLots(), fx });
      const swaps = r.disposals.filter((d) => d.kind.startsWith("swap_") || d.kind === "stable_to_crypto");
      expect(c(sum(swaps, (d) => d.gainUsd).toString()), costMethod).toBe(c(r.summary.realizedUsd));
      expect(r.bridge.find((b) => b.key === "gap")!.usd, costMethod).toBe("0");
    }
  });

  it("uses the history lots: FIFO sells the oldest ETH (long term), LIFO the newest (short term)", () => {
    const fifo = cowSale(build({ costMethod: "fifo", openingLots: historyLots(), fx }));
    expect(fifo.every((d) => d.kind === "swap_to_stable" && d.basisSource === "acquired")).toBe(true);
    expect(c(sum(fifo, (d) => d.basisUsd).toString())).toBe("1000.00");
    expect(c(sum(fifo, (d) => d.gainUsd).toString())).toBe("2100.00");
    expect(fifo.every((d) => d.term === "long")).toBe(true);

    const lifo = cowSale(build({ costMethod: "lifo", openingLots: historyLots(), fx }));
    // The 1 ETH bought in the period (2,000 USDC) is the newest lot.
    expect(lifo.every((d) => d.term === "short")).toBe(true);
    expect(Number(sum(lifo, (d) => d.basisUsd))).toBeGreaterThan(1799);

    const avg = cowSale(build({ costMethod: "average", openingLots: historyLots(), fx }));
    const fifoBasis = Number(sum(fifo, (d) => d.basisUsd));
    const lifoBasis = Number(sum(lifo, (d) => d.basisUsd));
    const avgBasis = Number(sum(avg, (d) => d.basisUsd));
    expect(avgBasis).toBeGreaterThan(fifoBasis);
    expect(avgBasis).toBeLessThan(lifoBasis);
  });

  it("computes EUR gains from the EUR cost at purchase, not by converting the USD gain", () => {
    const fifo = cowSale(build({ costMethod: "fifo", openingLots: historyLots(), fx }));
    // Proceeds 3,100 USD / 1.10 = 2,818.18 EUR; cost 1,000 USD / 1.25 = 800 EUR.
    expect(c(sum(fifo, (d) => d.proceedsEur).toString())).toBe("2818.18");
    expect(c(sum(fifo, (d) => d.basisEur).toString())).toBe("800.00");
    expect(c(sum(fifo, (d) => d.gainEur).toString())).toBe("2018.18");
    expect(fifo[0].fxRate).toBe("1.1");
  });

  it("tops up a quantity the history does not explain at the start-date price, and trims an excess", () => {
    const r = build({ costMethod: "fifo", openingLots: historyLots(), fx });
    // USDC has no history lots: the 1,000 opening USDC is a start-date lot, sold first in the USDC to ETH swap.
    const usdc = r.disposals.filter((d) => d.hash === "0xswap" && d.asset === USDC);
    expect(usdc.map((d) => [d.basisSource, d.term, d.qty])).toEqual([
      ["period", "unknown", "1000"],
      ["received", "short", "1000"],
    ]);
    // 2 ETH more in the history than on-chain: trimmed, so the opening basis is still 10 ETH.
    const trimmed = build({ costMethod: "fifo", openingLots: historyLots(2), fx });
    expect(trimmed.bridge.find((b) => b.key === "gap")!.usd).toBe("0");
    expect(trimmed.summary.reconciled).toBe(true);
    expect(trimmed.meta.basisFrom).toBe("history");
  });

  it("removes the gain accrued before the start, so the bridge still closes", () => {
    const r = build({ costMethod: "fifo", openingLots: historyLots(), fx });
    // Opening 10 ETH at 2,000 = 20,000 against a cost of 6 x 1,000 + 4 x 1,800 = 13,200.
    expect(c(r.bridge.find((b) => b.key === "openingUnrealized")!.usd)).toBe("-6800.00");
    expect(r.bridge.find((b) => b.key === "gap")!.usd).toBe("0");
    const p = build({});
    expect(p.meta.basisFrom).toBe("period");
    expect(p.bridge.find((b) => b.key === "openingUnrealized")).toBeUndefined();
  });

  it("lists a transfer out apart from the realized result, with the gain it would carry", () => {
    const r = build({ costMethod: "fifo", openingLots: historyLots(), fx });
    // The gas of the same transaction is a disposal of its own kind.
    const out = r.disposals.filter((d) => d.hash === "0xsend");
    expect(out.map((d) => [d.kind, d.qty, d.proceedsUsd])).toEqual([
      ["gas", "0.001", "2"],
      ["transfer_out", "1", "2000"],
    ]);
    const y = r.tax.years[0];
    expect(c(y.outflowsUnknown.value.usd)).toBe("2000.00");
    expect(y.outflowsUnknown.count).toBe(1);
    expect(c(y.realized.net.usd)).toBe(c(r.summary.realizedUsd));
  });
});

describe("tax summary", () => {
  const row = (ts: number, gain: number, kind: DisposalRow["kind"] = "swap_to_stable", term: DisposalRow["term"] = "short"): DisposalRow => ({
    eventId: `e${ts}`,
    ts,
    hash: `0x${ts}`,
    kind,
    asset: ETH_KEY,
    symbol: "ETH",
    qty: "1",
    acquiredTs: ts - 10 * DAY,
    holdingDays: 10,
    term,
    basisSource: "acquired",
    proceedsUsd: String(1000 + gain),
    basisUsd: "1000",
    gainUsd: String(gain),
    fxRate: "1.25",
    proceedsEur: String((1000 + gain) / 1.25),
    basisEur: "800",
    gainEur: String(gain / 1.25),
  });
  const y2025 = Date.UTC(2025, 5, 1) / 1000;
  const y2026 = Date.UTC(2026, 2, 1) / 1000;
  const input = (fxAvailable: boolean) => ({
    method: "fifo" as const,
    basisFrom: "history" as const,
    scope: "all" as const,
    startDate: "2025-03-01",
    endDate: "2026-04-30",
    startTs: Date.UTC(2025, 2, 1) / 1000,
    endTs: Date.UTC(2026, 3, 30, 23, 59, 59) / 1000,
    disposals: [row(y2025, 500), row(y2025, -200, "swap_to_crypto", "long"), row(y2025, 50, "gas"), row(y2026, 300), row(y2026, 100, "transfer_out")],
    income: [{ eventId: "i1", ts: y2026, hash: "0xi", kind: "staking_rewards" as const, asset: ETH_KEY, symbol: "ETH", qty: "0.01", usd: "25", fxRate: "1.25", eur: "20" }],
    fees: [],
    fx: () => (fxAvailable ? new D("1.25") : null),
    fxAvailable,
    closingLots: [{ qty: new D(1), unitCost: new D(1000), unitCostEur: new D(800), acquiredTs: y2025, source: "acquired" as const, price: new D(1500) }],
    netValueUsd: new D(1500),
    rateChangesUsd: new D(0),
  });

  it("splits a two-year range into calendar years with gains, losses, kinds and holding terms", () => {
    const t = buildTaxSummary(input(true));
    expect(t.years.map((y) => [y.year, y.from, y.to])).toEqual([
      [2025, "2025-03-01", "2025-12-31"],
      [2026, "2026-01-01", "2026-04-30"],
    ]);
    const [a, b] = t.years;
    expect([a.realized.gains.usd, a.realized.losses.usd, a.realized.net.usd]).toEqual(["500", "-200", "300"]);
    expect(a.realized.net.eur).toBe("240");
    expect(a.byTerm.find((x) => x.term === "long")!.gain.usd).toBe("-200");
    // Gas is a disposal of its own kind, outside the realized result.
    expect(a.byKind.find((k) => k.kind === "gas")!.gain.usd).toBe("50");
    expect(b.realized.net.usd).toBe("300");
    expect(b.outflowsUnknown).toMatchObject({ count: 1, gainIfSale: { usd: "100" } });
    expect(b.incomeTotal).toEqual({ usd: "25", eur: "20" });
    // Cash-out at cutoff: 1,500 - 1,000 unrealized, plus 600 realized over both years.
    expect(t.cashOut.unrealized).toEqual({ usd: "500", eur: "400" });
    expect(t.cashOut.realizedPlusUnrealized.usd).toBe("1100");
  });

  it("shows EUR as n/a, never 0, when the ECB rates are missing", () => {
    const t = buildTaxSummary(input(false));
    expect(t.years[0].realized.net).toEqual({ usd: "300", eur: null });
    expect(t.notes.join(" ")).toContain("EUR amounts are unavailable");
  });

  it("reads the ECB CSV and uses the previous fixing on days without one", () => {
    const csv = "KEY,FREQ,TIME_PERIOD,OBS_VALUE\nEXR.D,D,2026-12-04,1.0850\nEXR.D,D,2026-12-03,1.0800\n";
    const rows = parseEcbCsv(csv);
    expect(rows).toEqual([
      ["2026-12-03", "1.0800"],
      ["2026-12-04", "1.0850"],
    ]);
    const s = fxSeries(rows);
    // Saturday 2026-12-05 uses Friday's fixing; before the series there is no rate.
    expect(s.usdPerEur(Date.UTC(2026, 11, 5, 12) / 1000)!.toString()).toBe("1.085");
    expect(s.usdPerEur(Date.UTC(2026, 11, 1) / 1000)).toBeNull();
  });
});

describe("tax exports", () => {
  const r = build({ costMethod: "lifo", openingLots: historyLots(), fx });

  it("writes tax_summary.csv, disposals.csv and income.csv that rebuild the headline figures", () => {
    const zip = zipFiles(r);
    const tax = parseCsv(zip[`${fileBase(r)}_tax_summary.csv`]);
    expect(tax.find((x) => x.figure === "realized.net")!.usd).toBe(r.summary.realizedUsd);
    const disposals = parseCsv(zip[`${fileBase(r)}_disposals.csv`]);
    expect(disposals.length).toBe(r.disposals.length);
    const summary = Object.fromEntries(parseCsv(zip[`${fileBase(r)}_summary.csv`]).map((x) => [x.field, x.value]));
    expect(summary.cost_method).toBe("LIFO");
    expect(summary.cost_basis_from).toBe("full wallet history");
    expect(summary.realized_net_usd).toBe(r.summary.realizedUsd);
    const manifest = JSON.parse(zip[`${fileBase(r)}_manifest.json`]);
    expect(manifest.costBasis).toEqual({ method: "lifo", from: "history" });
    expect(manifest.files.map((f: { role: string }) => f.role)).toEqual(expect.arrayContaining(["per_year_figure", "per_lot_slice", "per_income_event"]));
    expect(csvTables(r).transfers.headers).toContain("cost_basis_usd");
  });

  it("prints the tax summary in the PDF with the same figures as the CSV", async () => {
    const flat = pdfText(await renderToBuffer(<ReportPdf r={r} />)).replace(/\s+/g, " ");
    expect(flat).toContain("Tax summary");
    expect(flat).toContain("Cost basis: LIFO, from the full wallet history");
    expect(flat).toContain(`Net realized result ${fmtUsd(r.summary.realizedUsd, { sign: true })}`);
    expect(flat).toContain(`Swap results vs. LIFO basis`);
    expect(flat).toContain(`Disposals (${r.disposals.length} lot slices)`);
  }, 60_000);
});
