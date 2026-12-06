import { readFileSync, writeFileSync } from "node:fs";
import { renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport } from "@/lib/engine/compute";
import { normalize } from "@/lib/engine/normalize";
import { csvTables, toCsv } from "@/lib/export/csv";
import { ReportPdf } from "@/lib/export/pdf";
import type { CounterpartyType, Report } from "@/lib/types";
import { END_TS, EOA, GAS_TXS, START_TS, USDC, W, coreAssets, prices, sampleWallet } from "./fixtures";

const E18 = BigInt(10) ** BigInt(18);

function sampleReport(): Report {
  const assets = coreAssets();
  const n = normalize(W, sampleWallet());
  const universe = new Set(assets.keys());
  const cp = (a: string): CounterpartyType => (a === EOA ? "eoa" : "contract");
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf: (k) => assets.get(k)?.symbol ?? "?", counterpartyType: cp });
  const gas = BigInt(GAS_TXS) * BigInt(10) ** BigInt(15);
  return computeReport({
    scope: "core",
    meta: { version: "0.0.1", generatedAt: new Date(END_TS * 1000).toISOString(), wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "2023-11-14", endDate: "2023-11-16", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
    assets,
    unpricedTokens: new Map([...n.tokens].filter(([k]) => !universe.has(k))),
    groups,
    opening: { [ETH_KEY]: BigInt(10) * E18, [USDC]: BigInt(1000) * BigInt(1_000_000) },
    closing: { [ETH_KEY]: BigInt(9) * E18 - E18 / BigInt(2) - gas, [USDC]: BigInt(7100) * BigInt(1_000_000), [WETH_ADDRESS]: E18 / BigInt(2) },
    prices,
    counterpartyType: cp,
  });
}

describe("CSV export", () => {
  it("produces every table with a header row and escapes commas and quotes", () => {
    const tables = csvTables(sampleReport());
    expect(Object.keys(tables)).toHaveLength(23);
    const swaps = toCsv(tables.swaps);
    expect(swaps.split("\r\n")[0]).toContain("swap_result_usd");
    expect(swaps).toContain("0xcow");
    expect(toCsv({ headers: ["a"], rows: [['say "hi", ok']] })).toBe('a\r\n"say ""hi"", ok"\r\n');
  });
});

describe("CSV safety", () => {
  it("neutralizes text that a spreadsheet would run as a formula, but keeps signed numbers", () => {
    const csv = toCsv({ headers: ["Symbol", "Qty"], rows: [["=HYPERLINK(1)", "-1.5"], ["@SUM(A1)", "+2"], ["-cmd", -3]] });
    expect(csv).toBe("Symbol,Qty\r\n'=HYPERLINK(1),-1.5\r\n'@SUM(A1),+2\r\n'-cmd,-3\r\n");
  });
});

describe("PDF export", () => {
  it("renders a multi-page PDF", async () => {
    const buf = await renderToBuffer(<ReportPdf r={sampleReport()} />);
    expect(buf.subarray(0, 4).toString()).toBe("%PDF");
    if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, buf);
  }, 30_000);

  it("renders coin logos in the asset columns", async () => {
    const png = `data:image/png;base64,${readFileSync("public/eth.png").toString("base64")}`;
    const buf = await renderToBuffer(<ReportPdf r={sampleReport()} icons={{ [ETH_KEY]: png, [USDC]: png }} />);
    expect(buf.subarray(0, 4).toString()).toBe("%PDF");
    expect(buf.includes("/Subtype /Image")).toBe(true);
    if (process.env.PDF_ICONS_OUT) writeFileSync(process.env.PDF_ICONS_OUT, buf);
  }, 30_000);

  it.runIf(!!process.env.REPORT_JSON)("renders a real report JSON", async () => {
    const report = JSON.parse(readFileSync(process.env.REPORT_JSON!, "utf8")) as Report;
    const buf = await renderToBuffer(<ReportPdf r={report} />);
    expect(buf.subarray(0, 4).toString()).toBe("%PDF");
    writeFileSync(process.env.REPORT_PDF_OUT ?? "report.pdf", buf);
  }, 60_000);
});
