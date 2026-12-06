import { D } from "@/lib/decimal";
import { cacheGet, cacheSet } from "@/lib/providers/cache";
import type { LotSource } from "@/lib/types";
import type { Lot } from "./lots";

// Cost basis from the full wallet history: the engine replays the wallet from its first
// activity to the day before the start, and its closing lots become the opening lots.
// The replayed window is settled data, so its result is cached: a repeat run skips the replay.

export interface HistoryRun {
  lots: Map<string, Lot[]>;
  txCount: number;
  assetsReconciled: number;
  assetsTracked: number;
}

interface LotJson {
  q: string;
  c: string;
  t: number;
  s?: LotSource;
  /** EUR unit cost; absent when no rates were given, null when the day had no rate. */
  e?: string | null;
}

interface HistoryJson {
  lots: Record<string, LotJson[]>;
  txCount: number;
  assetsReconciled: number;
  assetsTracked: number;
}

export function historyToJson(run: HistoryRun): HistoryJson {
  const lots: Record<string, LotJson[]> = {};
  for (const [k, q] of run.lots) {
    lots[k] = q.map((l) => ({ q: l.qty.toFixed(), c: l.unitCost.toFixed(), t: l.acquiredTs, s: l.source, ...(l.unitCostEur !== undefined ? { e: l.unitCostEur?.toFixed() ?? null } : {}) }));
  }
  return { lots, txCount: run.txCount, assetsReconciled: run.assetsReconciled, assetsTracked: run.assetsTracked };
}

export function historyFromJson(j: HistoryJson): HistoryRun {
  const lots = new Map<string, Lot[]>();
  for (const [k, q] of Object.entries(j.lots)) {
    lots.set(
      k,
      q.map((l) => ({ qty: new D(l.q), unitCost: new D(l.c), acquiredTs: l.t, source: l.s, ...(l.e !== undefined ? { unitCostEur: l.e === null ? null : new D(l.e) } : {}) })),
    );
  }
  return { lots, txCount: j.txCount, assetsReconciled: j.assetsReconciled, assetsTracked: j.assetsTracked };
}

/** Cache key: wallet, scope, method, window and app version (an engine change gives a new key). */
export const historyKey = (p: { wallet: string; scope: string; method: string; from: string; to: string; version: string; schema: number }) =>
  [p.wallet, p.scope, p.method, p.from, p.to, `v${p.version}`, `s${p.schema}`].join(":");

export async function cachedHistory(key: string): Promise<HistoryRun | undefined> {
  const j = await cacheGet<HistoryJson>("history", key);
  return j && j.lots ? historyFromJson(j) : undefined;
}

export async function storeHistory(key: string, run: HistoryRun): Promise<void> {
  await cacheSet("history", key, historyToJson(run));
}
