import { STAKING_BY_KEY, UNDERLYING_VALUED, ZERO_ADDRESS, kindOf, shareBased, type Registry, type StakingAsset } from "@/lib/config/staking";
import { D, type Dec } from "@/lib/decimal";
import type { RateFact } from "@/lib/providers/rpc";
import type { Leg } from "@/lib/types";
import type { PriceQuote } from "./compute";

/** Rate facts at both blocks. null: nothing to read (contract not deployed) or the read failed. */
export interface StakingRates {
  opening: RateFact | null;
  closing: RateFact | null;
  /** Which of the two reads failed (a coverage gap). */
  failed: { opening: boolean; closing: boolean };
}

/** Underlying per token. stETH and eETH balances are already in ETH (balance = shares x rate), so 1. */
export function perTokenRate(s: StakingAsset, fact: RateFact | null | undefined): Dec | null {
  if (s.read.kind !== "rate") return new D(1);
  return fact ? new D(fact.rate) : null;
}

/**
 * Wraps a market price lookup. A staking or savings token uses its own market quote when it
 * exists with confidence of at least `minConfidence`; otherwise underlying price x conversion
 * rate, labelled as an estimate. In-period movements use the nearest boundary rate.
 */
export function withConversionEstimates(
  market: (asset: string, ts: number) => PriceQuote | null,
  rates: Map<string, StakingRates>,
  period: { startTs: number; endTs: number },
  minConfidence = 0.9,
  registry: Registry = STAKING_BY_KEY,
): (asset: string, ts: number) => PriceQuote | null {
  const quote = (asset: string, ts: number, depth = 0): PriceQuote | null => {
    const s = registry.get(asset);
    if (s && UNDERLYING_VALUED.has(kindOf(s))) {
      // Positions are measured in underlying units: one unit is worth one underlying.
      const u = depth > 3 ? null : quote(s.underlying, ts, depth + 1);
      return u ? { ...u, method: "underlying_quote" } : null;
    }
    const q = market(asset, ts);
    if (!s) return q ? { ...q, method: "market_quote" } : null;
    if (q && (q.confidence === null || q.confidence >= minConfidence)) return { ...q, method: "market_quote" };
    if (depth > 3) return null;
    const r = rates.get(asset);
    const nearOpen = Math.abs(ts - period.startTs) <= Math.abs(ts - period.endTs);
    const rate = perTokenRate(s, nearOpen ? r?.opening : r?.closing);
    if (!rate) return null;
    const u = quote(s.underlying, ts, depth + 1);
    if (!u) return null;
    return { price: u.price.mul(rate), ts: u.ts, confidence: null, method: "conversion_estimate" };
  };
  return (asset, ts) => quote(asset, ts);
}

export interface BalanceCheck {
  /** Part of the difference backed by share evidence. */
  rebase: bigint;
  evidence: "shares_unchanged" | "share_rate" | null;
  /** What no evidence explains. */
  unexplained: bigint;
}

/**
 * Splits the difference between the on-chain closing balance and opening plus transfers.
 * For stETH and eETH, a difference is a rebase only when the share reads support it: it must
 * lie within the share count at either block times the change in the share rate, plus the
 * 1-2 wei that each stETH transfer can lose to share rounding. Anything else stays unexplained.
 */
export function explainDifference(
  s: StakingAsset | undefined,
  diff: bigint,
  rates: StakingRates | undefined,
  transfers: number,
  /** Lowest and highest raw balance during the period (positions that change size between the boundaries). */
  path?: { min: bigint; max: bigint },
): BalanceCheck {
  if (diff === BigInt(0)) return { rebase: BigInt(0), evidence: null, unexplained: BigInt(0) };
  const o = rates?.opening;
  const c = rates?.closing;
  if (!s || !shareBased(s) || !o || !c || o.shares === null || c.shares === null) {
    return { rebase: BigInt(0), evidence: null, unexplained: diff };
  }
  const r0 = new D(o.rate);
  const r1 = new D(c.rate);
  const dr = r1.sub(r0);
  const bounds = [new D(o.shares.toString()).mul(dr), new D(c.shares.toString()).mul(dr)];
  if (path && r0.gt(0) && r1.gt(0)) {
    // In between, the share count is the balance divided by a rate between the two boundary rates.
    bounds.push(new D(path.max.toString()).div(D.min(r0, r1)).mul(dr), new D(path.min.toString()).div(D.max(r0, r1)).mul(dr));
  }
  const tol = new D(2 * (transfers + 1) + 1);
  const lo = D.min(...bounds).sub(tol);
  const hi = D.max(...bounds).add(tol);
  const d = new D(diff.toString());
  if (d.lt(lo) || d.gt(hi)) return { rebase: BigInt(0), evidence: null, unexplained: diff };
  const unchanged = o.shares === c.shares && o.shares > BigInt(0);
  return { rebase: diff, evidence: unchanged ? "shares_unchanged" : "share_rate", unexplained: BigInt(0) };
}

/**
 * A linked conversion: exactly two legs, one out and one in, where a registry token is minted
 * from 0x0 against its verified contract (or burned to 0x0 with its underlying paid back).
 */
export function matchConversion(legs: Leg[], registry: Registry = STAKING_BY_KEY): { token: StakingAsset; direction: "mint" | "burn" } | null {
  if (legs.length !== 2) return null;
  const out = legs.find((l) => l.delta < BigInt(0));
  const inn = legs.find((l) => l.delta > BigInt(0));
  if (!out || !inn) return null;
  const minted = registry.get(inn.asset);
  if (minted && minted.convertVia.length > 0 && out.asset === minted.underlying && inn.counterparty === ZERO_ADDRESS && minted.convertVia.includes(out.counterparty)) {
    return { token: minted, direction: "mint" };
  }
  const burned = registry.get(out.asset);
  if (
    burned &&
    burned.convertVia.length > 0 &&
    inn.asset === burned.underlying &&
    out.counterparty === ZERO_ADDRESS &&
    // The underlying comes back from the token contract, or is minted fresh (sUSDS pays out USDS through the join).
    (burned.convertVia.includes(inn.counterparty) || inn.counterparty === ZERO_ADDRESS)
  ) {
    return { token: burned, direction: "burn" };
  }
  return null;
}
