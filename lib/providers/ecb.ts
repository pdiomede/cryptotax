import { D, type Dec } from "@/lib/decimal";
import { cacheGet, cacheSet } from "./cache";

// ECB euro foreign exchange reference rates (daily, around 16:00 CET on TARGET business days).
// The series gives USD per 1 EUR. A day without a fixing (weekend, holiday, or today before
// publication) uses the previous fixing. Public data API, no key.
const BASE = "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A";

export interface FxSeries {
  /** USD per EUR on the timestamp's UTC day (the latest fixing on or before it); null before the series. */
  usdPerEur(ts: number): Dec | null;
  /** Day of the fixing used for the timestamp's UTC day; null before the series. */
  fixingDay(ts: number): string | null;
  /** Number of fixings loaded. */
  count: number;
}

const dayOf = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

export function parseEcbCsv(csv: string): [string, string][] {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = lines[0].split(",");
  const iDate = header.indexOf("TIME_PERIOD");
  const iValue = header.indexOf("OBS_VALUE");
  if (iDate < 0 || iValue < 0) return [];
  const out: [string, string][] = [];
  for (const line of lines.slice(1)) {
    // The two columns come before any quoted free-text column, so a plain split is safe for them.
    const cols = line.split(",");
    const day = cols[iDate];
    const value = cols[iValue];
    if (/^\d{4}-\d{2}-\d{2}$/.test(day ?? "") && value && Number(value) > 0) out.push([day, value]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

export function fxSeries(rows: [string, string][]): FxSeries {
  const days = rows.map((r) => r[0]);
  const values = rows.map((r) => new D(r[1]));
  // Last fixing on or before the timestamp's day (binary search); -1 before the series.
  const index = (ts: number) => {
    const d = dayOf(ts);
    let lo = 0;
    let hi = days.length - 1;
    let hit = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] <= d) {
        hit = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return hit;
  };
  return {
    count: rows.length,
    usdPerEur(ts: number) {
      const i = index(ts);
      return i >= 0 ? values[i] : null;
    },
    fixingDay(ts: number) {
      const i = index(ts);
      return i >= 0 ? days[i] : null;
    },
  };
}

/**
 * Daily EUR/USD reference rates covering [fromDate, toDate] (YYYY-MM-DD), plus the ten days before
 * fromDate so its first day has a previous fixing. Cached when the range is settled. Null on failure.
 */
export async function loadEcbRates(fromDate: string, toDate: string, settled: boolean): Promise<FxSeries | null> {
  const start = addDays(fromDate, -10);
  const key = `${start}:${toDate}`;
  const hit = settled ? await cacheGet<[string, string][]>("ecb", key) : undefined;
  if (hit && hit.length > 0) return fxSeries(hit);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${BASE}?startPeriod=${start}&endPeriod=${toDate}&format=csvdata`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = parseEcbCsv(await res.text());
      if (rows.length === 0) throw new Error("no rows");
      if (settled) await cacheSet("ecb", key, rows);
      return fxSeries(rows);
    } catch {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  return null;
}
