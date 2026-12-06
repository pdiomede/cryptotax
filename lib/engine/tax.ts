import { D, type Dec, ZERO, str } from "@/lib/decimal";
import type { CostMethod, DisposalKind, DisposalRow, FeeRow, HoldingTerm, IncomeKind, IncomeRow, LotSource, Money, Scope, TaxSummary, TaxYear } from "@/lib/types";

// Tax view in a nutshell: legislation-neutral figures per calendar year, in USD and EUR.
// No jurisdiction rule is applied: each figure is split so a consultant can include or
// exclude it (crypto to crypto, holding term, gas, transfers out).

export const SWAP_KINDS: ReadonlySet<DisposalKind> = new Set<DisposalKind>(["swap_to_stable", "swap_to_crypto", "stable_to_crypto"]);
export const OUTFLOW_KINDS: ReadonlySet<DisposalKind> = new Set<DisposalKind>(["transfer_out", "contract_outflow"]);
export const DISPOSAL_KIND_ORDER: DisposalKind[] = ["swap_to_stable", "swap_to_crypto", "stable_to_crypto", "conversion_out_of_scope", "repay", "gas", "transfer_out", "contract_outflow"];
export const INCOME_KINDS: IncomeKind[] = ["staking_rewards", "interest", "lp_fees", "rebase"];
const TERMS: HoldingTerm[] = ["short", "long", "unknown"];
const DAY = 86400;
const LONG_TERM_DAYS = 365;

/** A slice held for more than 365 days is long term; unknown without a real acquisition date. */
export function holdingTerm(acquiredTs: number | null, ts: number, source: LotSource): { days: number | null; term: HoldingTerm } {
  if (acquiredTs === null || source === "period" || source === "unknown") return { days: null, term: "unknown" };
  const days = Math.floor((ts - acquiredTs) / DAY);
  return { days, term: days > LONG_TERM_DAYS ? "long" : "short" };
}

class Acc {
  usd = ZERO;
  eur: Dec | null = ZERO;
  add(usd: Dec | string | null, eur: Dec | string | null) {
    if (usd !== null) this.usd = this.usd.add(usd);
    // EUR stays n/a once an amount has no rate.
    this.eur = this.eur && eur !== null ? this.eur.add(eur) : usd === null || new D(usd).isZero() ? this.eur : null;
  }
  money(fxAvailable: boolean): Money {
    return { usd: str(this.usd), eur: fxAvailable && this.eur ? str(this.eur) : null };
  }
}

export interface ClosingLot {
  qty: Dec;
  unitCost: Dec;
  unitCostEur: Dec | null | undefined;
  acquiredTs: number;
  source: LotSource;
  /** Cutoff price; null when missing (left out of the cash-out figures). */
  price: Dec | null;
}

export interface TaxInput {
  method: CostMethod;
  basisFrom: "history" | "period";
  scope: Scope;
  startDate: string;
  endDate: string;
  startTs: number;
  endTs: number;
  disposals: DisposalRow[];
  income: IncomeRow[];
  fees: FeeRow[];
  /** USD per EUR on a timestamp's day; null when there is no rate. */
  fx: (ts: number) => Dec | null;
  fxAvailable: boolean;
  closingLots: ClosingLot[];
  netValueUsd: Dec;
  /** Null when a rate change of a token held has no value. */
  rateChangesUsd: Dec | null;
}

const yearOf = (ts: number) => new Date(ts * 1000).getUTCFullYear();

export function buildTaxSummary(t: TaxInput): TaxSummary {
  const eurOf = (usd: Dec | null, ts: number) => {
    const r = t.fx(ts);
    return usd !== null && r && r.gt(0) ? usd.div(r) : null;
  };
  const years: TaxYear[] = [];
  const firstYear = Number(t.startDate.slice(0, 4)) || yearOf(t.startTs);
  const lastYear = Number(t.endDate.slice(0, 4)) || yearOf(t.endTs);
  const realizedAll = new Acc();
  for (let y = firstYear; y <= lastYear; y++) {
    const inYear = (ts: number) => yearOf(ts) === y;
    const ds = t.disposals.filter((d) => inYear(d.ts));
    const byKind = DISPOSAL_KIND_ORDER.map((kind) => {
      const rows = ds.filter((d) => d.kind === kind);
      const proceeds = new Acc();
      const basis = new Acc();
      const gain = new Acc();
      for (const d of rows) {
        proceeds.add(d.proceedsUsd, d.proceedsEur);
        basis.add(d.basisUsd, d.basisEur);
        gain.add(d.gainUsd, d.gainEur);
      }
      return { kind, rows, proceeds, basis, gain };
    }).filter((k) => k.rows.length > 0);

    const swaps = ds.filter((d) => SWAP_KINDS.has(d.kind));
    const gains = new Acc();
    const losses = new Acc();
    const net = new Acc();
    for (const d of swaps) {
      if (d.gainUsd === null) continue;
      (new D(d.gainUsd).gte(0) ? gains : losses).add(d.gainUsd, d.gainEur);
      net.add(d.gainUsd, d.gainEur);
      realizedAll.add(d.gainUsd, d.gainEur);
    }
    const byTerm = TERMS.map((term) => {
      const a = new Acc();
      for (const d of swaps) if (d.term === term && d.gainUsd !== null) a.add(d.gainUsd, d.gainEur);
      return { term, gain: a.money(t.fxAvailable) };
    });

    const inc = t.income.filter((r) => inYear(r.ts));
    const income = INCOME_KINDS.map((kind) => {
      const rows = inc.filter((r) => r.kind === kind);
      const a = new Acc();
      for (const r of rows) a.add(r.usd, r.eur);
      return { kind, amount: a.money(t.fxAvailable), count: rows.length };
    }).filter((x) => x.count > 0);
    const incomeTotal = new Acc();
    for (const r of inc) if (INCOME_KINDS.includes(r.kind)) incomeTotal.add(r.usd, r.eur);
    const toClassify = new Acc();
    for (const r of inc) if (r.kind === "unresolved_inflow") toClassify.add(r.usd, r.eur);
    const interestExpense = new Acc();
    for (const r of inc) if (r.kind === "interest_expense") interestExpense.add(r.usd, r.eur);
    const gas = new Acc();
    for (const f of t.fees) {
      if (!inYear(f.ts) || f.feeUsd === null) continue;
      const usd = new D(f.feeUsd);
      gas.add(usd, eurOf(usd, f.ts));
    }

    const outs = ds.filter((d) => OUTFLOW_KINDS.has(d.kind));
    const outValue = new Acc();
    const outGain = new Acc();
    for (const d of outs) {
      outValue.add(d.proceedsUsd, d.proceedsEur);
      if (d.gainUsd !== null) outGain.add(d.gainUsd, d.gainEur);
    }

    const pad = (n: number) => String(n);
    const from = y === firstYear ? t.startDate : `${pad(y)}-01-01`;
    const to = y === lastYear ? t.endDate : `${pad(y)}-12-31`;
    years.push({
      year: y,
      from,
      to,
      realized: { gains: gains.money(t.fxAvailable), losses: losses.money(t.fxAvailable), net: net.money(t.fxAvailable) },
      byKind: byKind.map((k) => ({ kind: k.kind, proceeds: k.proceeds.money(t.fxAvailable), basis: k.basis.money(t.fxAvailable), gain: k.gain.money(t.fxAvailable), count: new Set(k.rows.map((r) => r.eventId)).size })),
      byTerm,
      income,
      incomeTotal: incomeTotal.money(t.fxAvailable),
      toClassify: toClassify.money(t.fxAvailable),
      costs: { gas: gas.money(t.fxAvailable), interestExpense: interestExpense.money(t.fxAvailable) },
      outflowsUnknown: { value: outValue.money(t.fxAvailable), gainIfSale: outGain.money(t.fxAvailable), count: new Set(outs.map((d) => d.eventId)).size },
    });
  }

  // Cash-out scenario: every open lot sold at the cutoff price.
  const rEnd = t.fx(t.endTs);
  const basis = new Acc();
  const unrealized = new Acc();
  const termAcc = new Map(TERMS.map((term) => [term, new Acc()] as const));
  for (const l of t.closingLots) {
    if (!l.price) continue;
    const valueUsd = l.qty.mul(l.price);
    const basisUsd = l.qty.mul(l.unitCost);
    const basisEur = l.unitCostEur != null ? l.qty.mul(l.unitCostEur) : null;
    const valueEur = rEnd && rEnd.gt(0) ? valueUsd.div(rEnd) : null;
    const gainEur = valueEur && basisEur ? valueEur.sub(basisEur) : null;
    basis.add(basisUsd, basisEur);
    unrealized.add(valueUsd.sub(basisUsd), gainEur);
    termAcc.get(holdingTerm(l.acquiredTs, t.endTs, l.source).term)!.add(valueUsd.sub(basisUsd), gainEur);
  }
  const both = new Acc();
  both.add(realizedAll.usd, realizedAll.eur);
  both.add(unrealized.usd, unrealized.eur);

  // Basis quality: disposed value by where its cost basis came from.
  const sources: LotSource[] = ["acquired", "received", "income", "period", "unknown"];
  const totalProceeds = t.disposals.reduce((s, d) => s.add(d.proceedsUsd ?? ZERO), ZERO);
  const basisQuality = sources
    .map((source) => {
      const a = new Acc();
      for (const d of t.disposals) if (d.basisSource === source) a.add(d.proceedsUsd, d.proceedsEur);
      return { source, proceeds: a.money(t.fxAvailable), share: totalProceeds.gt(0) ? str(a.usd.div(totalProceeds)) : "0" };
    })
    .filter((b) => new D(b.proceeds.usd ?? "0").gt(0));

  const notes = [
    "Figures for a tax consultant, not tax advice: no jurisdiction rule is applied. Each line can be included or excluded under local rules.",
    ...(t.scope === "core" ? ["Core scope: gains on other tokens are not included. Use All priced tokens for the complete tax view."] : []),
    ...(t.basisFrom === "period" ? ["Cost basis of the opening balances is the start-date price, not the purchase price: gains on coins held before the start are estimates."] : []),
    ...(!t.fxAvailable ? ["EUR amounts are unavailable: the ECB rate could not be read."] : []),
    ...(t.disposals.some((d) => d.proceedsUsd === null) ? ["Some disposals have no price and are left out of the totals (see the disposals file)."] : []),
  ];
  const rc = new Acc();
  if (t.rateChangesUsd) rc.add(t.rateChangesUsd, eurOf(t.rateChangesUsd, t.endTs));

  return {
    method: t.method,
    basisFrom: t.basisFrom,
    years,
    cashOut: {
      asOfTs: t.endTs,
      netValue: { usd: str(t.netValueUsd), eur: rEnd && rEnd.gt(0) && t.fxAvailable ? str(t.netValueUsd.div(rEnd)) : null },
      basis: basis.money(t.fxAvailable),
      unrealized: unrealized.money(t.fxAvailable),
      byTerm: TERMS.map((term) => ({ term, gain: termAcc.get(term)!.money(t.fxAvailable) })),
      realizedPlusUnrealized: both.money(t.fxAvailable),
    },
    basisQuality,
    rateChanges: t.rateChangesUsd ? rc.money(t.fxAvailable) : { usd: null, eur: null },
    notes,
  };
}
