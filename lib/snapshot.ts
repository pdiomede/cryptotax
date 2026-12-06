import { sha256, stringToBytes } from "viem";
import type { Report } from "@/lib/types";

/**
 * Version of the Report JSON and the CSV layout. Bump it on any breaking change
 * (renamed, split or removed files and columns).
 * 2: report id, coverage checks, event ids, full-precision USD, one grain per CSV.
 * 3: CAIP-19 asset ids, token discovery. 4: staking facts, conversions, movement types.
 * 5: DeFi positions and liabilities, net value headlines, positions_checked coverage.
 * 6: tax summary, disposals and income rows (USD and EUR), cost basis method and history,
 *    transfers.csv cost_basis_usd (was fifo_cost_usd).
 * 7: lot book at both boundaries (lots), daily ECB rates (fxRates), lots.csv and fx_rates.csv.
 */
export const SCHEMA_VERSION = 7;

/** JSON with object keys sorted at every level, so equal content gives equal text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Report id: the first 16 hex characters of the SHA-256 of the canonical snapshot,
 * leaving out the id itself and the build time. The same data (same wallet, cutoff,
 * blocks, prices and app version) always gives the same id; any change in the data
 * gives a new one.
 */
export function computeReportId(r: Omit<Report, "meta"> & { meta: Omit<Report["meta"], "reportId"> & { reportId?: string } }): string {
  const { reportId: _id, generatedAt: _at, ...meta } = r.meta;
  void _id;
  void _at;
  return sha256(stringToBytes(canonicalJson({ ...r, meta }))).slice(2, 18);
}

/** A saved snapshot whose content still matches its id. */
export function verifyReportId(r: Report): boolean {
  return computeReportId(r) === r.meta.reportId;
}
