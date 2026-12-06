import { D } from "@/lib/decimal";
import { BASIS_SOURCE_LABEL, DISPOSAL_KIND_LABEL, HOLDING_TERM_LABEL, INCOME_KIND_LABEL } from "@/lib/labels";
import type { DisposalKind, HoldingTerm, IncomeKind, LotSource, Money, TaxSummary, TaxYear } from "@/lib/types";

// The tax summary as labeled rows, shared by the screen, the PDF and tax_summary.csv,
// so the three always show the same figures with the same names.

export type TaxRowStyle = "figure" | "sub" | "total";

export interface TaxRow {
  /** Machine key, also the CSV `figure` column. */
  key: string;
  label: string;
  tip: string;
  style: TaxRowStyle;
  /** Shown with an explicit + or minus sign (a result), otherwise a plain amount. */
  signed: boolean;
  /** One value per year, in the order of `tax.years`. */
  values: { money: Money; count: number | null }[];
}

export interface TaxSection {
  key: string;
  title: string;
  tip: string;
  rows: TaxRow[];
}

const SWAP_KIND_TIP: Partial<Record<DisposalKind, string>> = {
  swap_to_stable: "Crypto sold for USD or EUR stablecoins: the closest to a sale for cash.",
  swap_to_crypto: "One crypto swapped for another. Some countries tax it, others only tax sales for cash or stablecoins.",
  stable_to_crypto: "Stablecoins used to buy crypto: the result only reflects small moves of the stablecoin price.",
};

const OTHER_KIND_TIP: Partial<Record<DisposalKind, string>> = {
  gas: "Gain or loss on the ETH used to pay gas: some countries treat paying fees in ETH as disposing of it.",
  repay: "Gain or loss on the coins used to repay a loan.",
  conversion_out_of_scope: "Gain or loss on coins converted to a token outside the totals (for example ETH staked into a token not counted with the core scope).",
};

const TERM_TIP: Record<HoldingTerm, string> = {
  short: "Swap results on coins held 365 days or less.",
  long: "Swap results on coins held more than 365 days: some countries tax them at a lower rate or not at all.",
  unknown: "Swap results on coins with no known purchase date (start-date price or missing lots).",
};

const INCOME_TIP: Record<IncomeKind, string> = {
  staking_rewards: "Beacon chain withdrawals below 32 ETH, valued at the ETH price when received.",
  interest: "Interest earned on Aave and Morpho deposits, valued on the day it was booked.",
  lp_fees: "Uniswap fees collected, valued when collected.",
  rebase: "stETH and eETH balance increases, valued on the day they appeared.",
  unresolved_inflow: "Tokens from contracts with no recognized purpose (possible airdrops, claims or refunds). Not counted as income: check them in Open questions.",
  interest_expense: "Interest that accrued on borrows, valued on the day it was booked.",
};

const BASIS_TIP: Record<LotSource, string> = {
  acquired: "Coins bought or received in a swap in this wallet: the purchase price is known.",
  received: "Coins sent to the wallet from outside: their cost is the value on the day received. Replace it with the real purchase price if they were bought elsewhere.",
  income: "Rewards, interest and other income: their cost is the value when received.",
  period: "Coins with no history before the start: their cost is the start-date price, so gains on them are estimates.",
  unknown: "More was disposed than the lots on record: the missing part has a zero cost.",
};

export function zeroMoney(fx: boolean): Money {
  return { usd: "0", eur: fx ? "0" : null };
}

const nonZero = (m: Money) => Number(m.usd ?? 0) !== 0 || Number(m.eur ?? 0) !== 0;

export function taxSections(t: TaxSummary, fx: boolean): TaxSection[] {
  const Z = zeroMoney(fx);
  const per = (f: (y: TaxYear) => Money, count?: (y: TaxYear) => number | null) => t.years.map((y) => ({ money: f(y), count: count ? count(y) : null }));
  const kindOf = (y: TaxYear, k: DisposalKind) => y.byKind.find((x) => x.kind === k);
  const any = (r: TaxRow) => r.values.some((v) => nonZero(v.money) || (v.count ?? 0) > 0);

  const kindRows = (kinds: DisposalKind[], tips: Partial<Record<DisposalKind, string>>, prefix: string, style: TaxRowStyle): TaxRow[] =>
    kinds
      .map((k) => ({
        key: `${prefix}.${k}`,
        label: DISPOSAL_KIND_LABEL[k],
        tip: tips[k] ?? "",
        style,
        signed: true,
        values: per((y) => kindOf(y, k)?.gain ?? Z, (y) => kindOf(y, k)?.count ?? 0),
      }))
      .filter(any);

  const realized: TaxRow[] = [
    { key: "realized.gains", label: "Gains", tip: "Sum of the positive swap results: value received minus the cost of the coins sold, lot by lot.", style: "figure", signed: true, values: per((y) => y.realized.gains) },
    { key: "realized.losses", label: "Losses", tip: "Sum of the negative swap results.", style: "figure", signed: true, values: per((y) => y.realized.losses) },
    { key: "realized.net", label: "Net realized result", tip: "Gains plus losses: the capital gain where swaps are taxable. The lines below split it so each kind can be included or excluded.", style: "total", signed: true, values: per((y) => y.realized.net) },
    ...kindRows(["swap_to_stable", "swap_to_crypto", "stable_to_crypto"], SWAP_KIND_TIP, "realized.kind", "sub"),
    ...(["short", "long", "unknown"] as HoldingTerm[])
      .map((term): TaxRow => ({
        key: `realized.term.${term}`,
        label: HOLDING_TERM_LABEL[term],
        tip: TERM_TIP[term],
        style: "sub",
        signed: true,
        values: per((y) => y.byTerm.find((b) => b.term === term)?.gain ?? Z),
      }))
      .filter(any),
  ];

  const incomeKinds = [...new Set(t.years.flatMap((y) => y.income.map((i) => i.kind)))];
  const income: TaxRow[] = [
    ...incomeKinds.map((k): TaxRow => ({
      key: `income.${k}`,
      label: INCOME_KIND_LABEL[k],
      tip: INCOME_TIP[k],
      style: "figure",
      signed: false,
      values: per((y) => y.income.find((i) => i.kind === k)?.amount ?? Z, (y) => y.income.find((i) => i.kind === k)?.count ?? 0),
    })),
    { key: "income.total", label: "Total income", tip: "New units received as rewards, interest or fees, valued when received. Many countries tax it as income, apart from capital gains.", style: "total", signed: false, values: per((y) => y.incomeTotal) },
    ...[{ key: "income.to_classify", label: INCOME_KIND_LABEL.unresolved_inflow, tip: INCOME_TIP.unresolved_inflow, style: "figure" as const, signed: false, values: per((y) => y.toClassify) }].filter(any),
  ];

  const costs: TaxRow[] = [
    { key: "costs.gas", label: "Gas fees", tip: "Network fees paid by the wallet, valued at the ETH price of the day. Whether they are deductible depends on local rules.", style: "figure", signed: false, values: per((y) => y.costs.gas) },
    ...[{ key: "costs.interest_expense", label: INCOME_KIND_LABEL.interest_expense, tip: INCOME_TIP.interest_expense, style: "figure" as const, signed: false, values: per((y) => y.costs.interestExpense) }].filter(any),
  ];

  const outflows: TaxRow[] = [
    { key: "outflows.value", label: "Value sent out", tip: "Transfers to other addresses and deposits to contracts that are not tracked positions, valued when sent. The app cannot see what happened next (for example a sale on an exchange).", style: "figure", signed: false, values: per((y) => y.outflowsUnknown.value, (y) => y.outflowsUnknown.count) },
    { key: "outflows.gain_if_sale", label: "Gain or loss if these were sales", tip: "Value sent minus the cost of the coins sent. Not part of the realized result: add it if a transfer was in fact a sale.", style: "sub", signed: true, values: per((y) => y.outflowsUnknown.gainIfSale) },
  ];

  const other = kindRows(["gas", "repay", "conversion_out_of_scope"], OTHER_KIND_TIP, "other", "figure");

  return [
    { key: "realized", title: "Realized gains and losses on swaps", tip: "Every swap is a disposal: the coins sold leave at their cost basis and the result is the value received minus that cost.", rows: realized },
    { key: "income", title: "Income received", tip: "Rewards, interest and fees received as new units.", rows: income },
    { key: "costs", title: "Costs paid", tip: "Fees and interest paid in the period.", rows: costs },
    ...(outflows.some(any) ? [{ key: "outflows", title: "Sent out, treatment unknown", tip: "Coins that left the wallet without a visible sale.", rows: outflows }] : []),
    ...(other.length > 0 ? [{ key: "other", title: "Other disposals, not in the realized result", tip: "Coins used for something other than a swap. Some countries treat these as disposals too.", rows: other }] : []),
  ];
}

/** If everything in scope were sold at the cutoff prices. */
export function cashOutRows(t: TaxSummary): { key: string; label: string; tip: string; style: TaxRowStyle; signed: boolean; money: Money }[] {
  const c = t.cashOut;
  return [
    { key: "cash_out.net_value", label: "Net value at cutoff", tip: "Tracked assets minus liabilities at the cutoff prices: what a full cash-out would bring before fees.", style: "figure", signed: false, money: c.netValue },
    { key: "cash_out.basis", label: "Cost basis of the coins held", tip: "What the coins still held cost, by the chosen method.", style: "figure", signed: false, money: c.basis },
    { key: "cash_out.unrealized", label: "Unrealized gain or loss", tip: "Value at cutoff minus cost basis of the coins still held: the result a full sale at cutoff would realize.", style: "figure", signed: true, money: c.unrealized },
    // Sub-cent rounding dust in a split is noise for a consultant: the total keeps it.
    ...c.byTerm
      .filter((b) => Math.abs(Number(b.gain.usd ?? 0)) >= 0.005)
      .map((b) => ({ key: `cash_out.term.${b.term}`, label: HOLDING_TERM_LABEL[b.term], tip: TERM_TIP[b.term].replace("Swap results", "Unrealized results"), style: "sub" as const, signed: true, money: b.gain })),
    { key: "cash_out.realized_plus_unrealized", label: "Realized in the period plus unrealized at cutoff", tip: "The capital result if everything were sold at cutoff: swap results of the period plus the unrealized result. Income is on top.", style: "total", signed: true, money: c.realizedPlusUnrealized },
  ];
}

export function basisQualityRows(t: TaxSummary) {
  return t.basisQuality.map((b) => ({ key: `basis_source.${b.source}`, label: BASIS_SOURCE_LABEL[b.source], tip: BASIS_TIP[b.source], share: b.share, money: b.proceeds }));
}

/** Sum of amounts across years; EUR stays null once any amount has no EUR value. */
export function sumMoney(ms: Money[]): Money {
  let usd = new D(0);
  let eur: InstanceType<typeof D> | null = new D(0);
  for (const m of ms) {
    usd = usd.add(m.usd ?? 0);
    eur = eur && m.eur !== null ? eur.add(m.eur) : null;
  }
  return { usd: usd.toFixed(), eur: eur ? eur.toFixed() : null };
}
