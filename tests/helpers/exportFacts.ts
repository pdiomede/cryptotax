// Pulls the identifying facts out of an exported PDF (as text) and a CSV bundle,
// so two exports can be checked against each other at display precision.
import { PERIOD_CHANGE_LABEL } from "@/lib/labels";

export interface ExportFacts {
  reportId?: string;
  endBlock?: number;
  cutoff?: string; // "YYYY-MM-DD HH:MM" UTC
  openingCents?: number;
  closingCents?: number;
  netExternalCents?: number;
  periodChangeCents?: number;
  liabilitiesCents?: number;
  netClosingCents?: number;
}

/** "$51.07", "-$12.47", "+<$0.01" or a plain decimal string to cents. */
export function cents(v: string): number {
  const t = v.replace(/[,\s\u2212]/g, (c) => (c === "\u2212" ? "-" : ""));
  if (/<\$0\.01/.test(t)) return 0;
  const n = Number(t.replace(/[$+]/g, ""));
  return Math.round(n * 100);
}

const words = (label: string) => label.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");

/** Facts from the text of a PDF export (old or new layout). */
export function pdfFacts(text: string): ExportFacts {
  const f: ExportFacts = {};
  const id = text.match(/Report ID ([0-9a-f]{16})/);
  if (id) f.reportId = id[1];
  const blocks = text.match(/Blocks (\d+)(?: \([^)]*\))? to (\d+)/);
  if (blocks) f.endBlock = Number(blocks[2]);
  const cutoff = text.match(/Effective cutoff: (\d{4}-\d\d-\d\d \d\d:\d\d) UTC/) ?? text.match(/balances are as of (\d{4}-\d\d-\d\d \d\d:\d\d) UTC/);
  if (cutoff) f.cutoff = cutoff[1];
  const value = (label: string) => {
    const m = text.match(new RegExp(`(?:^|\\n)${words(label)}\\n([+\\-]?<?\\$[\\d,.]+)`));
    return m ? cents(m[1]) : undefined;
  };
  // Schema 5 shows the opening value under the cutoff headline ("opening $X at <date> prices").
  const sub = text.match(/Value\s+of\s+tracked\s+assets\s+at\s+cutoff\n[^\n]+\nopening\s+(<?\$[\d,.]+)\s+at/);
  f.openingCents = value("Value of tracked assets at opening") ?? value("Opening value") ?? (sub ? cents(sub[1]) : undefined);
  f.closingCents = value("Value of tracked assets at cutoff") ?? value("Closing value");
  f.netExternalCents = value("Net external flows");
  f.periodChangeCents = value(PERIOD_CHANGE_LABEL) ?? value("Investment result");
  f.liabilitiesCents = value("Tracked liabilities at cutoff");
  f.netClosingCents = value("Net value at cutoff");
  return f;
}

/** Facts from the summary CSV of a bundle (old "Field,Value" or new "field,value" layout). */
export function csvFacts(summaryCsv: string): ExportFacts {
  const rows = new Map<string, string>();
  for (const line of summaryCsv.replace(/^\ufeff/, "").split(/\r?\n/).slice(1)) {
    const m = line.match(/^("?)(.*?)\1,(.*)$/);
    if (m) rows.set(m[2], m[3].replace(/^"|"$/g, ""));
  }
  const get = (...keys: string[]) => keys.map((k) => rows.get(k)).find((v) => v !== undefined);
  const f: ExportFacts = {};
  const id = get("report_id");
  if (id) f.reportId = id;
  const end = get("end_block", "End block");
  if (end) f.endBlock = Number(end);
  const cutoff = get("effective_cutoff_utc");
  if (cutoff) f.cutoff = cutoff.replace("T", " ").slice(0, 16);
  const num = (...keys: string[]) => {
    const v = get(...keys);
    return v === undefined ? undefined : cents(v);
  };
  f.openingCents = num("tracked_assets_opening_usd", "opening_usd", "Opening value USD");
  f.closingCents = num("tracked_assets_cutoff_usd", "closing_usd", "Closing value USD");
  f.netExternalCents = num("net_external_flows_usd", "Net external flows USD (incl. swaps with tokens outside scope)");
  f.periodChangeCents = num("period_value_change_usd", "Investment result USD (change minus net external flows)");
  f.liabilitiesCents = num("tracked_liabilities_cutoff_usd");
  f.netClosingCents = num("net_value_cutoff_usd");
  return f;
}

/** Fields present in both sets that disagree. Empty means the two exports match. */
export function mismatches(a: ExportFacts, b: ExportFacts): string[] {
  const out: string[] = [];
  for (const k of Object.keys(a) as (keyof ExportFacts)[]) {
    if (a[k] !== undefined && b[k] !== undefined && a[k] !== b[k]) out.push(`${k}: ${a[k]} vs ${b[k]}`);
  }
  return out;
}
