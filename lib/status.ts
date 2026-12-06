// Page-one statuses and data notes, shared by the screen, the PDF and the CSV files
// so all three say exactly the same thing.
import type { CoverageCheck, Report, ReviewRow } from "@/lib/types";

/** "8/8 tracked asset quantities reconcile" */
export function quantityStatus(r: Report): string {
  const { assetsReconciled: ok, assetsTracked: n } = r.summary;
  return `${ok}/${n} tracked asset quantities reconcile`;
}

/** "1 item needs classification" */
export function classificationStatus(r: Report): string {
  const n = r.summary.reviewCount;
  if (n === 0) return "No items need classification";
  return `${n} ${n === 1 ? "item needs" : "items need"} classification`;
}

export type CoverageLevel = "Complete" | "Partial" | "Unavailable";

/** Checks that describe the data itself (reconciliation and exclusions have their own status). */
const DATA_CHECKS = new Set<CoverageCheck["key"]>(["period", "etherscan_lists", "beacon_withdrawals", "counterparty_check", "balances", "prices"]);

export function coverageStatus(r: Report): { level: CoverageLevel; gaps: CoverageCheck[] } {
  const checks = r.coverage.filter((c) => DATA_CHECKS.has(c.key));
  const gaps = checks.filter((c) => c.status !== "complete");
  const level: CoverageLevel = gaps.some((c) => c.status === "unavailable") ? "Unavailable" : gaps.length > 0 ? "Partial" : "Complete";
  return { level, gaps };
}

/** "8/8 tracked asset quantities reconcile · 1 item needs classification" */
export function statusLine(r: Report): string {
  return `${quantityStatus(r)} · ${classificationStatus(r)}`;
}

/** Human-readable data notes from every coverage check. */
export function dataNotes(r: Report): string[] {
  return r.coverage.flatMap((c) => c.messages);
}

/** Review items, largest USD value first. */
export function openQuestions(r: Report): ReviewRow[] {
  return [...r.review].sort((a, b) => Math.abs(Number(b.usd)) - Math.abs(Number(a.usd)) || a.ts - b.ts);
}
