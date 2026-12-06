import { type Dec, ZERO } from "@/lib/decimal";

export interface Lot {
  qty: Dec;
  unitCost: Dec;
  acquiredTs: number;
}

export interface ConsumeResult {
  /** Cost basis of the quantity taken from lots. */
  basis: Dec;
  /** The lot pieces taken, with their original acquisition data. */
  slices: Lot[];
  /** Quantity requested beyond the available lots (treated at 0 basis). */
  shortfall: Dec;
}

/** FIFO lot book, one queue per asset. */
export class LotBook {
  private lots = new Map<string, Lot[]>();

  private queue(asset: string): Lot[] {
    let q = this.lots.get(asset);
    if (!q) {
      q = [];
      this.lots.set(asset, q);
    }
    return q;
  }

  add(asset: string, qty: Dec, unitCost: Dec, acquiredTs: number): void {
    if (qty.lte(0)) return;
    this.queue(asset).push({ qty, unitCost, acquiredTs });
  }

  /**
   * Insert lots that keep their original acquisition date (used for ETH/WETH
   * wraps, which are not disposals). The queue stays ordered by date.
   */
  addSlices(asset: string, slices: Lot[]): void {
    const q = this.queue(asset);
    for (const s of slices) if (s.qty.gt(0)) q.push({ ...s });
    q.sort((a, b) => a.acquiredTs - b.acquiredTs);
  }

  consume(asset: string, qty: Dec): ConsumeResult {
    const q = this.queue(asset);
    let remaining = qty;
    let basis = ZERO;
    const slices: Lot[] = [];
    while (remaining.gt(0) && q.length > 0) {
      const lot = q[0];
      const take = lot.qty.lte(remaining) ? lot.qty : remaining;
      basis = basis.add(take.mul(lot.unitCost));
      slices.push({ qty: take, unitCost: lot.unitCost, acquiredTs: lot.acquiredTs });
      remaining = remaining.sub(take);
      if (take.eq(lot.qty)) q.shift();
      else lot.qty = lot.qty.sub(take);
    }
    return { basis, slices, shortfall: remaining.gt(0) ? remaining : ZERO };
  }

  position(asset: string): { qty: Dec; basis: Dec } {
    const q = this.lots.get(asset) ?? [];
    return q.reduce(
      (acc, l) => ({ qty: acc.qty.add(l.qty), basis: acc.basis.add(l.qty.mul(l.unitCost)) }),
      { qty: ZERO, basis: ZERO },
    );
  }
}
