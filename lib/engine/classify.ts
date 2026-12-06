import { ETH_KEY, RECEIPT_TOKEN_PATTERN, WETH_ADDRESS } from "@/lib/config/tokens";
import { venueName } from "@/lib/config/venues";
import { FLAG } from "@/lib/labels";
import { shortAddr } from "@/lib/format";
import type { Category, CounterpartyType, Leg, Movement, Normalized, PositionLink, TxGroup, TxMeta } from "@/lib/types";
import { STAKING_BY_KEY, ZERO_ADDRESS, kindOf, type Registry } from "@/lib/config/staking";
import { type Collects, matchLinks } from "./positions";
import { matchConversion } from "./staking";

export interface ClassifyContext {
  wallet: string;
  /** Asset keys inside the report universe (core assets + priced tokens). */
  universe: Set<string>;
  symbolOf: (asset: string) => string;
  counterpartyType: (address: string) => CounterpartyType;
  /** Staking tokens and positions (default: the static staking registry). */
  registry?: Registry;
  /** Debt tokens and borrow positions: their legs are liabilities, never assets. */
  liabilities?: Set<string>;
  /** Uniswap v3 collects per transaction (fees). */
  collects?: Collects;
}

/** Category of a set of links: one kind, or POSITION when they mix. */
function linkCategory(links: PositionLink[]): Category {
  const kinds = new Set(links.map((l) => l.kind));
  if (kinds.size === 1 && kinds.has("convert")) return "CONVERT";
  if (kinds.size === 1 && kinds.has("borrow")) return "BORROW";
  if (kinds.size === 1 && kinds.has("repay")) return "REPAY";
  return "POSITION";
}

/** Net each asset across all movements of one tx; keep the main counterparty. */
function netLegs(movements: Movement[]): Leg[] {
  const byAsset = new Map<string, { delta: bigint; cps: Map<string, bigint> }>();
  for (const m of movements) {
    const e = byAsset.get(m.asset) ?? { delta: BigInt(0), cps: new Map<string, bigint>() };
    e.delta += m.delta;
    const abs = m.delta < BigInt(0) ? -m.delta : m.delta;
    e.cps.set(m.counterparty, (e.cps.get(m.counterparty) ?? BigInt(0)) + abs);
    byAsset.set(m.asset, e);
  }
  const legs: Leg[] = [];
  for (const [asset, e] of byAsset) {
    if (e.delta === BigInt(0)) continue;
    let cp = "";
    let best = BigInt(-1);
    for (const [addr, amount] of e.cps) {
      if (amount > best) {
        best = amount;
        cp = addr;
      }
    }
    legs.push({ asset, delta: e.delta, counterparty: cp });
  }
  return legs;
}

function swapVenue(meta: TxMeta | null, movements: Movement[], wallet: string): string {
  const direct = venueName(meta?.to);
  if (direct) return direct;
  for (const m of movements) {
    const v = venueName(m.counterparty);
    if (v) return v;
  }
  // A call to the wallet itself is a smart-account batch (e.g. EIP-7702):
  // name the contract the assets actually went to instead.
  if (meta && meta.from === wallet && meta.to && meta.to !== wallet) return `Contract ${shortAddr(meta.to)}`;
  const cp = movements.find((m) => m.delta < BigInt(0))?.counterparty ?? movements[0]?.counterparty;
  if (cp && cp.startsWith("0x")) return `Via ${shortAddr(cp)}`;
  return "Settled by a third party";
}

/**
 * Group movements by transaction and give each group one category.
 * Rules work on the wallet's net change per asset, gas excluded.
 */
export function groupAndClassify(n: Normalized, ctx: ClassifyContext): TxGroup[] {
  const w = ctx.wallet.toLowerCase();
  const byHash = new Map<string, Movement[]>();
  for (const m of n.movements) {
    const list = byHash.get(m.hash) ?? [];
    list.push(m);
    byHash.set(m.hash, list);
  }
  // Transactions the wallet sent but that moved nothing still cost gas.
  for (const meta of n.txMeta.values()) {
    if (meta.from === w && !byHash.has(meta.hash)) byHash.set(meta.hash, []);
  }

  const registry = ctx.registry ?? STAKING_BY_KEY;
  const groups: TxGroup[] = [];
  for (const [hash, all] of byHash) {
    const meta = n.txMeta.get(hash) ?? null;
    const first = all[0];
    // Aave V3 mints the interest accrued since the last action (from 0x0) on every aToken transfer. With no
    // underlying leg it is not a supply or withdrawal, so the mint is interest, kept apart from the transfer.
    const interestMints = all.filter((m) => {
      const s = registry.get(m.asset);
      if (!s || kindOf(s) !== "aave_supply" || m.counterparty !== ZERO_ADDRESS || m.delta <= BigInt(0)) return false;
      const underlying = [s.underlying, ...(s.underlying === WETH_ADDRESS ? [ETH_KEY] : [])];
      return all.some((x) => x.asset === m.asset && x.counterparty !== ZERO_ADDRESS) && !all.some((x) => underlying.includes(x.asset));
    });
    const movements = all.filter((m) => !interestMints.includes(m));
    const interestLegs = netLegs(interestMints);
    const netted = netLegs(movements);
    const liabilityLegs = netted.filter((l) => ctx.liabilities?.has(l.asset));
    const allLegs = netted.filter((l) => !ctx.liabilities?.has(l.asset));
    const legs = allLegs.filter((l) => ctx.universe.has(l.asset));
    const unpricedLegs = allLegs.filter((l) => !ctx.universe.has(l.asset));
    let links: PositionLink[] | null = null;
    const flags: string[] = [];
    let counterparty: string | null = null;
    let counterpartyType: CounterpartyType = "unknown";
    let venue: string | null = venueName(meta?.to);
    let category: Category;
    let conversion: ReturnType<typeof matchConversion> = null;

    const outs = legs.filter((l) => l.delta < BigInt(0));
    const ins = legs.filter((l) => l.delta > BigInt(0));
    const unpricedIn = unpricedLegs.filter((l) => l.delta > BigInt(0));
    const unpricedOut = unpricedLegs.filter((l) => l.delta < BigInt(0));
    const symbols = (ls: Leg[]) => ls.map((l) => ctx.symbolOf(l.asset)).join(", ");

    if (meta?.isError && meta.from === w) {
      category = "FAILED";
    } else if (movements.length > 0 && movements.every((m) => m.source === "beacon")) {
      category = "STAKING_WITHDRAWAL";
      counterparty = "beacon-chain";
      counterpartyType = "contract";
    } else if (legs.length > 0 && legs.every((l) => movements.some((m) => m.asset === l.asset && m.counterparty === "rebalance"))) {
      // Uniswap v3: the pool price moved the position between its two tokens.
      category = "REBALANCE";
      venue = "Uniswap v3 pool";
    } else if (
      unpricedLegs.length === 0 &&
      (links = matchLinks(legs, liabilityLegs, registry, ctx.collects, hash, movements.filter((m) => ctx.universe.has(m.asset) && !ctx.liabilities?.has(m.asset))))
    ) {
      category = linkCategory(links);
      venue = `${links[0].protocol}`;
    } else if (legs.length === 0 && unpricedLegs.length === 0) {
      // Net-zero movements, or a transaction the wallet sent to itself (often a nonce cancel).
      const toSelf = meta?.from === w && meta.to === w;
      category = movements.length > 0 || toSelf ? "SELF" : "CONTRACT_CALL";
    } else if (legs.length === 0) {
      category = "UNPRICED_ONLY";
    } else if (
      legs.length === 2 &&
      legs.some((l) => l.asset === ETH_KEY) &&
      legs.some((l) => l.asset === WETH_ADDRESS) &&
      legs[0].delta === -legs[1].delta
    ) {
      category = legs.find((l) => l.asset === WETH_ADDRESS)!.delta > BigInt(0) ? "WRAP" : "UNWRAP";
      venue = "WETH contract";
    } else if (unpricedLegs.length === 0 && liabilityLegs.length === 0 && (conversion = matchConversion(legs, registry))) {
      category = "CONVERT";
      venue = `${conversion.token.symbol} contract`;
      const minted = conversion.direction === "mint";
      const tokenLeg = legs.find((l) => l.asset === conversion!.token.key)!;
      const other = legs.find((l) => l !== tokenLeg)!;
      const abs = (x: bigint) => (x < BigInt(0) ? -x : x);
      links = [{ kind: "convert", direction: minted ? "in" : "out", asset: other.asset, assetQty: abs(other.delta), position: tokenLeg.asset, positionQty: abs(tokenLeg.delta), interest: BigInt(0), protocol: conversion.token.protocol ?? conversion.token.symbol }];
    } else if (outs.length > 0 && ins.length > 0) {
      category = "SWAP";
      venue = swapVenue(meta, movements, w);
      const allSymbols = allLegs.map((l) => ctx.symbolOf(l.asset));
      if (allSymbols.some((s) => RECEIPT_TOKEN_PATTERN.test(s))) flags.push(FLAG.receiptToken);
      if (unpricedLegs.length > 0) flags.push(`Also moved unpriced token(s): ${symbols(unpricedLegs)}`);
    } else if (outs.length > 0) {
      counterparty = outs[0].counterparty;
      counterpartyType = ctx.counterpartyType(counterparty);
      if (unpricedIn.length > 0) {
        category = "OUTFLOW_CONTRACT";
        flags.push(`Received unpriced token(s) ${symbols(unpricedIn)}: possible DeFi deposit or LP`);
      } else if (counterpartyType === "contract") {
        category = "OUTFLOW_CONTRACT";
      } else {
        category = "TRANSFER_OUT";
        if (counterpartyType === "unknown") flags.push(FLAG.cpUnknown);
      }
    } else {
      counterparty = ins[0].counterparty;
      counterpartyType = ctx.counterpartyType(counterparty);
      if (unpricedOut.length > 0) {
        category = "INFLOW_CONTRACT";
        flags.push(`Sent unpriced token(s) ${symbols(unpricedOut)}: possible DeFi withdrawal`);
      } else if (counterpartyType === "contract") {
        category = "INFLOW_CONTRACT";
      } else {
        category = "TRANSFER_IN";
        if (counterpartyType === "unknown") flags.push(FLAG.cpUnknown);
      }
    }

    groups.push({
      hash,
      block: meta?.block ?? first?.block ?? 0,
      ts: meta?.ts ?? first?.ts ?? 0,
      txIndex: meta?.txIndex ?? first?.txIndex ?? 0,
      category,
      legs,
      unpricedLegs,
      liabilityLegs,
      ...(interestLegs.length > 0 ? { interestLegs } : {}),
      links: links ?? undefined,
      gasWei: meta?.gasWei ?? BigInt(0),
      venue,
      counterparty,
      counterpartyType,
      flags,
      meta,
      validatorIndex: category === "STAKING_WITHDRAWAL" ? movements[0]?.validatorIndex : undefined,
    });
  }

  // A Uniswap v3 rebalance re-measures the position just before the liquidity change of its
  // transaction, so it is booked first (its lots must exist before the change consumes them).
  const rebalanceFirst = (g: TxGroup) => (g.category === "REBALANCE" && !g.hash.startsWith("period-end") ? 0 : 1);
  groups.sort((a, b) => a.block - b.block || a.txIndex - b.txIndex || rebalanceFirst(a) - rebalanceFirst(b));
  return groups;
}
