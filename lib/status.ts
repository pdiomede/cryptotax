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
const DATA_CHECKS = new Set<CoverageCheck["key"]>(["period", "etherscan_lists", "beacon_withdrawals", "counterparty_check", "token_discovery", "balances", "prices", "positions_checked", "intent_orders", "basis_history", "fx_rates"]);

export function coverageStatus(r: Report): { level: CoverageLevel; gaps: CoverageCheck[] } {
  const checks = r.coverage.filter((c) => DATA_CHECKS.has(c.key));
  // A skipped check (by design for the scope) is not a gap.
  const gaps = checks.filter((c) => c.status === "partial" || c.status === "unavailable");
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

/**
 * Excluded tokens worth showing on screen and in the PDF: anything that moved in the
 * period, plus unpriced or unsupported holdings. Idle spam airdrops are only counted
 * (the CSV keeps every row).
 */
export function excludedTokensShown(r: Report): { shown: Report["unpricedTokens"]; idleSpam: number } {
  const shown = r.unpricedTokens.filter((t) => t.movements > 0 || t.exclusionReason !== "spam_or_unlisted");
  return { shown, idleSpam: r.unpricedTokens.length - shown.length };
}

/** Review items, largest USD value first. */
export function openQuestions(r: Report): ReviewRow[] {
  return [...r.review].sort((a, b) => Math.abs(Number(b.usd)) - Math.abs(Number(a.usd)) || a.ts - b.ts);
}
