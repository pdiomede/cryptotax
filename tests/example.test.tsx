// Acceptance checks on the consultant's example (examples/consultant/). They run only
// when the folder holds a schema v2 or later report.json; the fixture tests cover the same rules.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToBuffer } from "@react-pdf/renderer";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { aiGuide } from "@/lib/export/ai";
import { fileBase, zipFiles } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import { fmtUsd } from "@/lib/format";
import { verifyReportId } from "@/lib/snapshot";
import { statusLine } from "@/lib/status";
import type { Report } from "@/lib/types";
import { parseCsv } from "./helpers/csv";
import { csvFacts, mismatches, pdfFacts } from "./helpers/exportFacts";
import { pdfText } from "./helpers/pdfText";

const DIR = "examples/consultant";
const JSON_PATH = join(DIR, "report.json");
const report: Report | null = existsSync(JSON_PATH) ? JSON.parse(readFileSync(JSON_PATH, "utf8")) : null;
const ready = !!report && report.meta?.schemaVersion >= 2;
const files = existsSync(DIR) ? readdirSync(DIR) : [];
const savedPdf = files.find((f) => f.endsWith(".pdf"));
const savedZip = files.find((f) => f.endsWith("_csv.zip"));
const savedAi = files.find((f) => f.endsWith("_ai.zip"));

describe.runIf(ready)("consultant example snapshot", () => {
  const r = report!;

  it("is an intact snapshot", () => {
    expect(verifyReportId(r)).toBe(true);
  });

  it("reconciles all 12 tracked quantities and still lists the USDC contract outflow", () => {
    expect(statusLine(r)).toBe("12/12 tracked asset quantities reconcile · 1 item needs classification");
    const q = r.review.find((x) => x.details.startsWith("-12.478275 USDC"))!;
    expect(q.classificationStatus).toBe("provisional");
    expect(q.question).toContain("Provisional outflow from tracked assets");
    expect(fmtUsd(q.usd)).toBe("$12.47");
    expect(r.transfers.find((t) => t.qty === "12.478275")!.category).toBe("OUTFLOW_CONTRACT");
  });

  it("keeps gas and the opening value at full precision and rounds only for display", () => {
    expect(Number(r.summary.gasUsd)).toBeCloseTo(0.47380285, 8);
    expect(fmtUsd(r.summary.gasUsd)).toBe("$0.47");
    const balances = parseCsv(zipFiles(r)[`${fileBase(r)}_balances.csv`]);
    // Figure source: sum of the balances.csv rows counted in totals (staking tokens are outside the core scope).
    const opening = balances.filter((b) => b.counted_in_totals === "yes").reduce((a, b) => a.add(new D(b.opening_usd || "0")), new D(0));
    expect(opening.eq(r.summary.openingUsd)).toBe(true);
    expect(fmtUsd(opening.toString())).toBe("$51.07");
  });

  it("is schema 7 with the tax summary, disposals, income, lots and FX rates, from the full wallet history", () => {
    expect(r.meta.schemaVersion).toBe(7);
    expect(r.meta.costMethod).toBe("fifo");
    expect(r.meta.basisFrom).toBe("history");
    expect(r.coverage.find((c) => c.key === "basis_history")!.detail).toContain("Replayed 2021-05-23 to 2026-11-29");
    const zip = zipFiles(r);
    const tax = parseCsv(zip[`${fileBase(r)}_tax_summary.csv`]);
    const net = tax.find((x) => x.figure === "realized.net")!;
    expect(net.usd).toBe(r.summary.realizedUsd);
    // The realized result is rebuilt from the swap rows of disposals.csv.
    const disposals = parseCsv(zip[`${fileBase(r)}_disposals.csv`]);
    const swapGain = disposals.filter((d) => d.disposal_kind.startsWith("swap_") || d.disposal_kind === "stable_to_crypto").reduce((a, d) => a.add(d.gain_usd), new D(0));
    expect(swapGain.eq(r.summary.realizedUsd)).toBe(true);
    expect(fmtUsd(r.summary.realizedUsd)).toBe("-$0.79");
    // The closing lots rebuild the cash-out basis; one ECB rate per day, weekends from Friday's fixing.
    const closing = r.lots.filter((l) => l.boundary === "closing" && l.priceUsd !== null);
    expect(closing.reduce((a, l) => a.add(l.costUsd), new D(0)).eq(r.tax.cashOut.basis.usd!)).toBe(true);
    expect(r.fxRates.map((x) => x.date)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(r.fxRates.find((x) => x.date === "2026-12-06")!.fixingDate).toBe("2026-12-04");
  });

  it("renders a PDF that agrees with the CSV bundle and labels the swap basis", async () => {
    const buf = await renderToBuffer(<ReportPdf r={r} />);
    const text = pdfText(buf);
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain(statusLine(r));
    // Cost basis from the full wallet history: the swap uses the real purchase lots.
    expect(flat).toContain("Swap result vs. historical cost: -$0.79");
    expect(flat).not.toContain("Historical acquisition basis unavailable");
    expect(flat).toContain("Tax summary");
    expect(flat).toContain("Net realized result");
    const zip = zipFiles(r);
    expect(mismatches(csvFacts(zip[`${fileBase(r)}_summary.csv`]), pdfFacts(text))).toEqual([]);
    if (process.env.EXAMPLE_OUT) {
      writeFileSync(join(process.env.EXAMPLE_OUT, `${fileBase(r)}.pdf`), buf);
      const out = new JSZip();
      for (const [name, content] of Object.entries(zip)) out.file(name, content);
      writeFileSync(join(process.env.EXAMPLE_OUT, `${fileBase(r)}_csv.zip`), await out.generateAsync({ type: "nodebuffer" }));
    }
  }, 60_000);
});

describe.runIf(!!savedPdf && !!savedZip)("consultant's saved PDF and ZIP", () => {
  it("come from one build: they agree with each other and with report.json", async () => {
    // Two different builds are caught as a mismatch by the fixture tests (reporting.test.tsx).
    const pdf = pdfFacts(pdfText(readFileSync(join(DIR, savedPdf!))));
    const zip = await JSZip.loadAsync(readFileSync(join(DIR, savedZip!)));
    const summaryName = Object.keys(zip.files).find((n) => /summary\.csv$/.test(n))!;
    const csv = csvFacts(await zip.file(summaryName)!.async("string"));
    expect(mismatches(pdf, csv)).toEqual([]);
    expect(csv.reportId).toBe(report!.meta.reportId);
    expect(savedPdf).toBe(`${fileBase(report!)}.pdf`);
    expect(savedZip).toBe(`${fileBase(report!)}_csv.zip`);
  });
});

describe.runIf(ready && !!savedAi)("consultant's saved AI ZIP", () => {
  it("holds report.json unchanged and the guide the app generates for it", async () => {
    const r = report!;
    const zip = await JSZip.loadAsync(readFileSync(join(DIR, savedAi!)));
    const names = Object.keys(zip.files).sort();
    expect(savedAi).toBe(`${fileBase(r)}_ai.zip`);
    expect(names).toEqual([`${fileBase(r)}_AI_GUIDE.md`, `${fileBase(r)}_report.json`]);
    const json = JSON.parse(await zip.file(`${fileBase(r)}_report.json`)!.async("string"));
    expect(json).toEqual(r);
    expect(verifyReportId(json)).toBe(true);
    const guide = await zip.file(`${fileBase(r)}_AI_GUIDE.md`)!.async("string");
    expect(guide).toBe(aiGuide(r));
    expect(guide).not.toContain("\u2014");
  });
});
