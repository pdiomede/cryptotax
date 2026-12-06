import { cacheGet, cacheSet } from "./cache";

const BASE = "https://coins.llama.fi";
/** Movement timestamps are grouped into 5 minute buckets before pricing. */
export const PRICE_BUCKET_SECONDS = 300;
const SEARCH_WIDTH_SECONDS = 2 * 3600;
const MAX_POINTS_PER_REQUEST = 80;

export interface PricePoint {
  ts: number;
  price: number;
  confidence: number;
}

export function bucket(ts: number): number {
  return Math.round(ts / PRICE_BUCKET_SECONDS) * PRICE_BUCKET_SECONDS;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`DefiLlama HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      await sleep(500 * 2 ** attempt);
    }
  }
  throw new Error(`DefiLlama request failed: ${String(lastError)}`);
}

/**
 * Historical USD prices for many coins at many timestamps.
 * Returns, per coin id, a map of requested timestamp -> nearest price point
 * within the search width. Timestamps with no price are simply absent.
 */
export async function fetchPrices(
  requests: Map<string, Set<number>>,
  opts: { cacheBefore: number },
): Promise<Map<string, Map<number, PricePoint>>> {
  const result = new Map<string, Map<number, PricePoint>>();
  const pending: [string, number][] = [];

  for (const [coin, tsSet] of requests) {
    result.set(coin, new Map());
    for (const ts of tsSet) {
      const cacheable = ts < opts.cacheBefore;
      if (cacheable) {
        const hit = await cacheGet<PricePoint | null>("llama", `${coin}@${ts}`);
        if (hit !== undefined) {
          if (hit) result.get(coin)!.set(ts, hit);
          continue;
        }
      }
      pending.push([coin, ts]);
    }
  }

  for (let i = 0; i < pending.length; i += MAX_POINTS_PER_REQUEST) {
    const chunk = pending.slice(i, i + MAX_POINTS_PER_REQUEST);
    const body: Record<string, number[]> = {};
    for (const [coin, ts] of chunk) (body[coin] ??= []).push(ts);
    const url = `${BASE}/batchHistorical?coins=${encodeURIComponent(JSON.stringify(body))}&searchWidth=${SEARCH_WIDTH_SECONDS}`;
    const json = (await getJson(url)) as {
      coins?: Record<string, { prices?: { timestamp: number; price: number; confidence?: number }[] }>;
    };

    for (const [coin, tsList] of Object.entries(body)) {
      const points = (json.coins?.[coin]?.prices ?? []).map((p) => ({
        ts: p.timestamp,
        price: p.price,
        confidence: p.confidence ?? 1,
      }));
      for (const ts of tsList) {
        let best: PricePoint | null = null;
        for (const p of points) {
          const dist = Math.abs(p.ts - ts);
          if (dist <= SEARCH_WIDTH_SECONDS && (!best || dist < Math.abs(best.ts - ts))) best = p;
        }
        if (best) result.get(coin)!.set(ts, best);
        if (ts < opts.cacheBefore) await cacheSet("llama", `${coin}@${ts}`, best);
      }
    }
  }
  return result;
}
