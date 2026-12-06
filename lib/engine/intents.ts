import { concat, decodeEventLog, encodeAbiParameters, keccak256, parseAbi, toHex, type Hex, type PublicClient } from "viem";
import { INTENTS } from "@/lib/config/positions";
import { ETH_KEY } from "@/lib/config/tokens";
import { FLAG } from "@/lib/labels";
import { cacheGet, cacheSet } from "@/lib/providers/cache";
import type { CoverageCheck, TxGroup } from "@/lib/types";

// Intent-based swaps: a solver or filler sends the transaction. Most fills are one transaction
// and already classify as swaps; a CoW Swap ETH order is split in two (the wallet places the
// order with its ETH, a solver fills it later), so the two halves are linked here from the
// receipts' events.

const COW = INTENTS.cow;
const ETH_FLOWS = new Set<string>(COW.ethFlows);
const MAX_RECEIPTS = 300;

const ABI = parseAbi([
  "event OrderPlacement(address indexed sender, (address sellToken, address buyToken, address receiver, uint256 sellAmount, uint256 buyAmount, uint32 validTo, bytes32 appData, uint256 feeAmount, bytes32 kind, bool partiallyFillable, bytes32 sellTokenBalance, bytes32 buyTokenBalance) order, (uint8 scheme, bytes data) signature, bytes data)",
  "event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)",
  "event OrderRefund(bytes orderUid, address indexed refunder)",
  "event OrderInvalidation(bytes orderUid)",
]);

export interface ReceiptLog {
  address: string;
  topics: string[];
  data: string;
}
/** Logs per transaction hash; null when the receipt could not be read. */
export type Receipts = Map<string, ReceiptLog[] | null>;
/**
 * Per 1inch fill whose logs do not show the Fusion settlement: whether the transaction input names
 * it (the order's extension points at it), or null when the transaction could not be read.
 */
export type FusionInputs = Map<string, boolean | null>;

const FUSION = INTENTS.fusion;
const SETTLEMENT_WORD = `0x${"0".repeat(24)}${FUSION.settlement.slice(2)}`;
/** A Limit Order Protocol fill (Fusion or plain limit order). */
const isLopFill = (logs: ReceiptLog[]) => logs.some((l) => l.address.toLowerCase() === FUSION.limitOrderProtocol);
/** The settlement emits no event: it shows in the logs only in the transfers it routes (fees and the payout). */
const settlementInLogs = (logs: ReceiptLog[]) => logs.some((l) => l.topics.some((t) => t.toLowerCase() === SETTLEMENT_WORD));

export interface CowOrder {
  sellToken: string;
  buyToken: string;
  receiver: string;
  sellAmount: bigint;
  buyAmount: bigint;
  validTo: number;
  appData: string;
  feeAmount: bigint;
  kind: string;
  partiallyFillable: boolean;
  sellTokenBalance: string;
  buyTokenBalance: string;
}

const h = (s: string) => keccak256(toHex(s));
const ORDER_TYPEHASH = h(
  "Order(address sellToken,address buyToken,address receiver,uint256 sellAmount,uint256 buyAmount,uint32 validTo,bytes32 appData,uint256 feeAmount,string kind,bool partiallyFillable,string sellTokenBalance,string buyTokenBalance)",
);
/** EIP-712 domain of GPv2Settlement on Ethereum mainnet. */
export const COW_DOMAIN_SEPARATOR = keccak256(
  encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
    [h("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), h("Gnosis Protocol"), h("v2"), BigInt(1), COW.settlement as Hex],
  ),
);

/** CoW order uid: the EIP-712 digest of the order, then the owner and validTo (56 bytes). */
export function cowOrderUid(o: CowOrder, owner: string): string {
  const structHash = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" },
        { type: "uint32" }, { type: "bytes32" }, { type: "uint256" }, { type: "bytes32" }, { type: "bool" }, { type: "bytes32" }, { type: "bytes32" },
      ],
      [
        ORDER_TYPEHASH, o.sellToken as Hex, o.buyToken as Hex, o.receiver as Hex, o.sellAmount, o.buyAmount,
        o.validTo, o.appData as Hex, o.feeAmount, o.kind as Hex, o.partiallyFillable, o.sellTokenBalance as Hex, o.buyTokenBalance as Hex,
      ],
    ),
  );
  const digest = keccak256(concat(["0x1901", COW_DOMAIN_SEPARATOR, structHash]));
  return concat([digest, owner as Hex, toHex(o.validTo, { size: 4 })]).toLowerCase();
}

type Decoded =
  | { name: "OrderPlacement"; address: string; sender: string; order: CowOrder }
  | { name: "Trade"; address: string; owner: string; sellToken: string; buyToken: string; sellAmount: bigint; buyAmount: bigint; feeAmount: bigint; orderUid: string }
  /** OrderRefund (expired order, anyone may trigger it) or OrderInvalidation (the owner cancels): both return the ETH. */
  | { name: "OrderRefund"; address: string; orderUid: string };

function decode(logs: ReceiptLog[]): Decoded[] {
  const out: Decoded[] = [];
  for (const log of logs) {
    const address = log.address.toLowerCase();
    if (!ETH_FLOWS.has(address) && address !== COW.settlement) continue;
    try {
      const ev = decodeEventLog({ abi: ABI, topics: log.topics as [Hex, ...Hex[]], data: log.data as Hex });
      if (ev.eventName === "OrderPlacement" && ETH_FLOWS.has(address)) {
        const o = ev.args.order;
        out.push({
          name: "OrderPlacement",
          address,
          sender: ev.args.sender.toLowerCase(),
          order: {
            sellToken: o.sellToken.toLowerCase(),
            buyToken: o.buyToken.toLowerCase(),
            receiver: o.receiver.toLowerCase(),
            sellAmount: o.sellAmount,
            buyAmount: o.buyAmount,
            validTo: Number(o.validTo),
            appData: o.appData,
            feeAmount: o.feeAmount,
            kind: o.kind,
            partiallyFillable: o.partiallyFillable,
            sellTokenBalance: o.sellTokenBalance,
            buyTokenBalance: o.buyTokenBalance,
          },
        });
      } else if (ev.eventName === "Trade" && address === COW.settlement) {
        out.push({
          name: "Trade",
          address,
          owner: ev.args.owner.toLowerCase(),
          sellToken: ev.args.sellToken.toLowerCase(),
          buyToken: ev.args.buyToken.toLowerCase(),
          sellAmount: ev.args.sellAmount,
          buyAmount: ev.args.buyAmount,
          feeAmount: ev.args.feeAmount,
          orderUid: ev.args.orderUid.toLowerCase(),
        });
      } else if ((ev.eventName === "OrderRefund" || ev.eventName === "OrderInvalidation") && ETH_FLOWS.has(address)) {
        out.push({ name: "OrderRefund", address, orderUid: ev.args.orderUid.toLowerCase() });
      }
    } catch {
      // Another event of the same contract (Settlement, Interaction, OrderInvalidation...).
    }
  }
  return out;
}

const thirdParty = (g: TxGroup, w: string) => !g.meta || g.meta.from !== w;
// The wallet's ETH goes to an ETH flow contract: sent by the wallet itself, or by a smart account's module or owner key.
const isPlacement = (g: TxGroup) => !g.meta?.isError && g.legs.some((l) => l.asset === ETH_KEY && l.delta < BigInt(0) && ETH_FLOWS.has(l.counterparty));
const TRANSFER_TOPIC = "0xddf252ad1be2e89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topicAddr = (t: string | undefined) => (t ? `0x${t.slice(-40)}`.toLowerCase() : "");
/** The settlement paid this trade's buy amount to the wallet (an ERC-20 Transfer in the same receipt). */
const paidTo = (logs: ReceiptLog[] | null | undefined, w: string, token: string, amount: bigint) =>
  (logs ?? []).some((l) => {
    if (l.address.toLowerCase() !== token || l.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) return false;
    if (topicAddr(l.topics[1]) !== COW.settlement || topicAddr(l.topics[2]) !== w) return false;
    try {
      return BigInt(l.data) === amount;
    } catch {
      return false;
    }
  });
const isFill = (g: TxGroup, w: string) =>
  thirdParty(g, w) && g.legs.length > 0 && g.legs.every((l) => l.delta > BigInt(0)) && g.legs.some((l) => l.counterparty === COW.settlement);
const isRefund = (g: TxGroup) =>
  g.legs.length === 1 && g.legs[0].asset === ETH_KEY && g.legs[0].delta > BigInt(0) && ETH_FLOWS.has(g.legs[0].counterparty);
const needsVenue = (g: TxGroup, w: string) =>
  g.category === "SWAP" && thirdParty(g, w) && (!g.venue || g.venue.startsWith("Via ") || g.venue === "Settled by a third party");

/** Transactions whose receipt is needed: ETH order placements, possible fills and refunds, unnamed third-party swaps. */
export function intentCandidates(groups: TxGroup[], wallet: string): string[] {
  const w = wallet.toLowerCase();
  const out = new Set<string>();
  for (const g of groups) {
    if (isPlacement(g) || needsVenue(g, w)) out.add(g.hash);
    // Fills and refunds are read even without a placement in the period, to flag those of earlier orders.
    else if (isFill(g, w) || isRefund(g)) out.add(g.hash);
  }
  return [...out];
}

async function retry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts) throw e;
      await new Promise((r) => setTimeout(r, 300 * i));
    }
  }
}

/** Whether the transaction input names the Fusion settlement; cached for settled transactions. */
async function readFusionInput(client: PublicClient, hash: string, cacheable: boolean): Promise<boolean | null> {
  const hit = await cacheGet<{ fusion: boolean }>("fusioninput", hash);
  if (hit) return hit.fusion;
  try {
    const tx = await retry(() => client.getTransaction({ hash: hash as Hex }));
    const fusion = tx.input.toLowerCase().includes(FUSION.settlement.slice(2));
    if (cacheable) await cacheSet("fusioninput", hash, { fusion });
    return fusion;
  } catch {
    return null;
  }
}

/**
 * Receipt logs from the archive node, cached for settled transactions. Capped; the rest stay unread
 * (null). For a 1inch fill whose logs do not show the Fusion settlement, the input is read too.
 */
export async function readReceipts(
  client: PublicClient,
  hashes: string[],
  cacheable: (hash: string) => boolean,
): Promise<{ receipts: Receipts; fusionInput: FusionInputs; capped: number }> {
  const receipts: Receipts = new Map();
  const fusionInput: FusionInputs = new Map();
  const list = hashes.slice(0, MAX_RECEIPTS);
  for (let i = 0; i < list.length; i += 5) {
    await Promise.all(
      list.slice(i, i + 5).map(async (hash) => {
        let logs = (await cacheGet<ReceiptLog[]>("receipts", hash)) ?? null;
        if (!logs) {
          try {
            const r = await retry(() => client.getTransactionReceipt({ hash: hash as Hex }));
            logs = r.logs.map((l) => ({ address: l.address.toLowerCase(), topics: [...l.topics], data: l.data }));
            if (cacheable(hash)) await cacheSet("receipts", hash, logs);
          } catch {
            logs = null;
          }
        }
        receipts.set(hash, logs);
        if (logs && isLopFill(logs) && !settlementInLogs(logs)) fusionInput.set(hash, await readFusionInput(client, hash, cacheable(hash)));
      }),
    );
  }
  return { receipts, fusionInput, capped: Math.max(0, hashes.length - list.length) };
}

/** Fusion needs evidence (the settlement in the logs or the input); otherwise a 1inch fill is a limit order. */
function venueFromLogs(logs: ReceiptLog[], fusionInput: boolean | null | undefined): string | null {
  const addrs = new Set(logs.map((l) => l.address.toLowerCase()));
  if (INTENTS.uniswapx.reactors.some((a) => addrs.has(a))) return INTENTS.uniswapx.protocol;
  if (isLopFill(logs)) return settlementInLogs(logs) || fusionInput === true ? FUSION.protocol : FUSION.limitOrder;
  if (addrs.has(COW.settlement)) return "CoW Protocol";
  return null;
}

/**
 * Link CoW Swap ETH orders and name the venue of third-party fills. Mutates the groups:
 * a placement whose ETH is fully accounted for by fills and refunds inside the period becomes
 * ORDER (place), each fill a SWAP that sells the order's ETH, each refund ORDER (refund).
 * An order still open at the cutoff stays a provisional contract outflow, with a flag.
 */
export function applyIntents(
  groups: TxGroup[],
  receipts: Receipts,
  wallet: string,
  extra: { capped?: number; fusionInput?: FusionInputs } = {},
): CoverageCheck {
  const w = wallet.toLowerCase();
  const capped = extra.capped ?? 0;
  const fusionInput: FusionInputs = extra.fusionInput ?? new Map();
  const failed = [...receipts.values()].filter((r) => r === null).length;
  const decoded = new Map<string, Decoded[]>();
  for (const [hash, logs] of receipts) if (logs) decoded.set(hash, decode(logs));

  type Part = { g: TxGroup; ethRaw: bigint };
  const orders = new Map<string, { place: Part; receiver: string; fills: Part[]; refunds: Part[] }>();
  for (const g of groups) {
    if (!isPlacement(g)) continue;
    for (const ev of decoded.get(g.hash) ?? []) {
      if (ev.name !== "OrderPlacement" || ev.sender !== w) continue;
      const eth = -(g.legs.find((l) => l.asset === ETH_KEY)?.delta ?? BigInt(0));
      orders.set(cowOrderUid(ev.order, ev.address), { place: { g, ethRaw: eth }, receiver: ev.order.receiver, fills: [], refunds: [] });
    }
  }

  let fillsOutside = 0;
  let refundsOutside = 0;
  // How many of the wallet's orders each fill uses: a settlement can fill several orders at once.
  const uses = new Map<TxGroup, number>();
  const countUse = (g: TxGroup) => uses.set(g, (uses.get(g) ?? 0) + 1);
  for (const g of groups) {
    if (isFill(g, w)) {
      for (const ev of decoded.get(g.hash) ?? []) {
        if (ev.name !== "Trade" || !ETH_FLOWS.has(ev.owner)) continue;
        const o = orders.get(ev.orderUid);
        if (o && o.place.g.block <= g.block) {
          o.fills.push({ g, ethRaw: ev.sellAmount + ev.feeAmount });
          countUse(g);
        } else if (!o && paidTo(receipts.get(g.hash), w, ev.buyToken, ev.buyAmount)) {
          // Only a trade that paid the wallet: other users' ETH orders settle in the same batch.
          if (!g.flags.includes(FLAG.orderFillOutside)) g.flags.push(FLAG.orderFillOutside);
          fillsOutside++;
          countUse(g);
        }
      }
    } else if (isRefund(g)) {
      // One refund per transaction (a cancel can emit both events for the same order).
      const uids = new Set((decoded.get(g.hash) ?? []).filter((ev) => ev.name === "OrderRefund").map((ev) => ev.orderUid));
      const mine = [...uids].filter((u) => orders.has(u));
      if (mine.length === 1) {
        orders.get(mine[0])!.refunds.push({ g, ethRaw: g.legs[0].delta });
        countUse(g);
      } else if (mine.length === 0 && uids.size > 0) {
        // The ETH flow contract refunds the order's owner: an order this wallet placed before the start.
        if (!g.flags.includes(FLAG.orderRefundOutside)) g.flags.push(FLAG.orderRefundOutside);
        refundsOutside++;
      }
    }
  }

  let linked = 0;
  let open = 0;
  let shared = 0;
  let elsewhere = 0;
  for (const [uid, o] of orders) {
    const used = [...o.fills, ...o.refunds].reduce((s, p) => s + p.ethRaw, BigInt(0));
    // One fill or refund per group; a group touched by two orders is left as it is, with every order it touches.
    const parts = [...o.fills, ...o.refunds];
    if (parts.some((p) => (uses.get(p.g) ?? 0) > 1)) {
      for (const g of [o.place.g, ...parts.filter((p) => (uses.get(p.g) ?? 0) > 1).map((p) => p.g)]) if (!g.flags.includes(FLAG.orderSharedFill)) g.flags.push(FLAG.orderSharedFill);
      shared++;
      continue;
    }
    const clean = parts.every((p) => !p.g.intent) && !o.place.g.intent;
    if (parts.length === 0 && o.receiver !== w) {
      // The proceeds go to another address: a fill settles outside this wallet's history, so "open" cannot be told.
      if (!o.place.g.flags.includes(FLAG.orderOtherReceiver)) o.place.g.flags.push(FLAG.orderOtherReceiver);
      elsewhere++;
      continue;
    }
    if (parts.length === 0 || used !== o.place.ethRaw || !clean) {
      if (!o.place.g.flags.includes(FLAG.orderOpen)) o.place.g.flags.push(FLAG.orderOpen);
      open++;
      continue;
    }
    const base = { protocol: COW.protocol, uid, placeHash: o.place.g.hash, placeTs: o.place.g.ts };
    o.place.g.category = "ORDER";
    o.place.g.venue = "CoW Swap (ETH order)";
    o.place.g.intent = { ...base, kind: "place", ethRaw: o.place.ethRaw };
    for (const f of o.fills) {
      f.g.category = "SWAP";
      f.g.venue = "CoW Swap (ETH order)";
      f.g.counterparty = null;
      f.g.intent = { ...base, kind: "fill", ethRaw: f.ethRaw };
    }
    for (const r of o.refunds) {
      r.g.category = "ORDER";
      r.g.venue = "CoW Swap (ETH order)";
      r.g.counterparty = null;
      r.g.intent = { ...base, kind: "refund", ethRaw: r.ethRaw };
    }
    linked++;
  }

  let named = 0;
  let unchecked = 0;
  for (const g of groups) {
    if (!needsVenue(g, w)) continue;
    const logs = receipts.get(g.hash);
    const v = logs ? venueFromLogs(logs, fusionInput.get(g.hash)) : null;
    if (v) {
      g.venue = v;
      named++;
      if (v === FUSION.limitOrder && fusionInput.get(g.hash) === null) unchecked++;
    }
  }

  const messages = [
    ...(open > 0 ? [`${open} CoW Swap ETH order(s) not filled or refunded by the cutoff: counted as outflows to a contract until they settle.`] : []),
    ...(fillsOutside > 0 ? [`${fillsOutside} possible fill(s) of CoW Swap ETH orders placed before the start: counted as contract inflows.`] : []),
    ...(refundsOutside > 0 ? [`${refundsOutside} possible refund(s) of CoW Swap ETH orders placed before the start: counted as contract inflows.`] : []),
    ...(elsewhere > 0 ? [`${elsewhere} CoW Swap ETH order(s) pay another address: a fill would not show in this wallet, so the ETH counts as an outflow.`] : []),
    ...(shared > 0 ? [`${shared} CoW Swap ETH order(s) filled in one settlement with another of the wallet's orders: not linked, counted as contract flows.`] : []),
    ...(failed > 0 ? [`${failed} transaction receipt(s) could not be read: those orders and venues are not linked.`] : []),
    ...(capped > 0 ? [`Only the first ${MAX_RECEIPTS} receipts were read; ${capped} more were skipped.`] : []),
    ...(unchecked > 0 ? [`${unchecked} 1inch fill(s) could not be checked for Fusion (transaction not read): named "${FUSION.limitOrder}".`] : []),
  ];
  return {
    key: "intent_orders",
    label: "Intent orders (CoW Swap, UniswapX, 1inch)",
    status: failed > 0 || capped > 0 || unchecked > 0 ? "partial" : "complete",
    detail: receipts.size === 0 ? "No intent orders to link" : `${linked} ETH order(s) linked, ${named} solver fill venue(s) named, ${receipts.size} receipt(s) read`,
    count: receipts.size - failed,
    messages,
  };
}
