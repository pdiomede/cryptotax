import { D, type Dec, ZERO } from "@/lib/decimal";
import type { CostMethod, LotSource } from "@/lib/types";

/** Far below 1 wei of any token: a remainder this small is decimal rounding (conversion ratios), not a holding. */
const EPSILON = new D("1e-30");

export type { CostMethod, LotSource };

export interface Lot {
  qty: Dec;
  unitCost: Dec;
  acquiredTs: number;
  source?: LotSource;
  /** Unit cost in EUR at the acquisition day's ECB rate; null when the rate is missing. */
  unitCostEur?: Dec | null;
}

export interface ConsumeResult {
  /** Cost basis of the quantity taken from lots. */
  basis: Dec;
  /** Cost basis in EUR; null when any slice has no EUR cost. */
  basisEur: Dec | null;
  /** The lot pieces taken, with their original acquisition data. */
  slices: Lot[];
  /** Quantity requested beyond the available lots (treated at 0 basis). */
  shortfall: Dec;
}

/** Lot book, one queue per asset, ordered by acquisition date. */
export class LotBook {
  private lots = new Map<string, Lot[]>();

  /**
   * @param method cost basis method for every disposal.
   * @param usdPerEur ECB rate (USD per EUR) of a timestamp's day, to keep each lot's EUR cost.
   */
  constructor(
    readonly method: CostMethod = "fifo",
    private readonly usdPerEur?: (ts: number) => Dec | null,
  ) {}

  private queue(asset: string): Lot[] {
    let q = this.lots.get(asset);
    if (!q) {
      q = [];
      this.lots.set(asset, q);
    }
    return q;
  }

  /** Average cost: every lot of the asset takes the pooled unit cost (dates are kept for holding periods). */
  private reprice(asset: string): void {
    if (this.method !== "average") return;
    const q = this.queue(asset);
    let qty = ZERO;
    let basis = ZERO;
    let basisEur: Dec | null = ZERO;
    for (const l of q) {
      qty = qty.add(l.qty);
      basis = basis.add(l.qty.mul(l.unitCost));
      basisEur = basisEur && l.unitCostEur != null ? basisEur.add(l.qty.mul(l.unitCostEur)) : null;
    }
    if (qty.isZero()) return;
    const unit = basis.div(qty);
    const unitEur = basisEur ? basisEur.div(qty) : null;
    for (const l of q) {
      l.unitCost = unit;
      l.unitCostEur = unitEur;
    }
  }

  add(asset: string, qty: Dec, unitCost: Dec, acquiredTs: number, source: LotSource = "acquired"): void {
    if (qty.lte(0)) return;
    const rate = this.usdPerEur?.(acquiredTs) ?? null;
    const unitCostEur = rate && rate.gt(0) ? unitCost.div(rate) : this.usdPerEur ? null : undefined;
    const q = this.queue(asset);
    q.push({ qty, unitCost, acquiredTs, source, unitCostEur });
    // Lots normally arrive in date order; an earlier date (history lots) is sorted in.
    if (q.length > 1 && q[q.length - 2].acquiredTs > acquiredTs) q.sort((a, b) => a.acquiredTs - b.acquiredTs);
    this.reprice(asset);
  }

  /**
   * Insert lots that keep their original acquisition date and cost (wraps, conversions,
   * history lots and returned order lots, which are not disposals). The queue stays ordered by date.
   */
  addSlices(asset: string, slices: Lot[]): void {
    const q = this.queue(asset);
    for (const s of slices) if (s.qty.gt(0)) q.push({ ...s });
    q.sort((a, b) => a.acquiredTs - b.acquiredTs);
    this.reprice(asset);
  }

  consume(asset: string, qty: Dec): ConsumeResult {
    const q = this.queue(asset);
    const lifo = this.method === "lifo";
    let remaining = qty;
    let basis = ZERO;
    let basisEur: Dec | null = ZERO;
    const slices: Lot[] = [];
    while (remaining.gt(0) && q.length > 0) {
      const lot = lifo ? q[q.length - 1] : q[0];
      const take = lot.qty.lte(remaining) || lot.qty.sub(remaining).lt(EPSILON) ? lot.qty : remaining;
      basis = basis.add(take.mul(lot.unitCost));
      basisEur = basisEur && lot.unitCostEur != null ? basisEur.add(take.mul(lot.unitCostEur)) : null;
      slices.push({ qty: take, unitCost: lot.unitCost, acquiredTs: lot.acquiredTs, source: lot.source, unitCostEur: lot.unitCostEur });
      remaining = remaining.sub(take);
      if (take.eq(lot.qty)) {
        if (lifo) q.pop();
        else q.shift();
      } else lot.qty = lot.qty.sub(take);
    }
    return { basis, basisEur, slices, shortfall: remaining.gt(EPSILON) ? remaining : ZERO };
  }

  position(asset: string): { qty: Dec; basis: Dec } {
    const q = this.lots.get(asset) ?? [];
    return q.reduce(
      (acc, l) => ({ qty: acc.qty.add(l.qty), basis: acc.basis.add(l.qty.mul(l.unitCost)) }),
      { qty: ZERO, basis: ZERO },
    );
  }

  /** The open lots of an asset (copies), oldest first. */
  lotsOf(asset: string): Lot[] {
    return (this.lots.get(asset) ?? []).map((l) => ({ ...l }));
  }

  /** Every open lot by asset (copies): the closing book a later period can start from. */
  snapshot(): Map<string, Lot[]> {
    return new Map([...this.lots].filter(([, q]) => q.length > 0).map(([k, q]) => [k, q.map((l) => ({ ...l }))]));
  }
}
