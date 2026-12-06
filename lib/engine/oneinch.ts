import { concat, encodeAbiParameters, keccak256, toHex, type Hex } from "viem";
import { INTENTS } from "@/lib/config/positions";

// 1inch Limit Order Protocol v4 (inside Aggregation Router v6): tell what kind of order of the
// wallet's was filled (Fusion, a limit order with a fee, or a plain limit order), even when a
// resolver fills several orders in one transaction.

const FUSION = INTENTS.fusion;
const SETTLEMENTS = new Set<string>(FUSION.settlements);
const FEE_TAKERS = new Set<string>(FUSION.feeTakers);

/** Kind of a 1inch order, from its post-interaction target: a Fusion settlement, a FeeTaker, or neither. */
export type LopKind = "fusion" | "fee" | "plain";
const kindOf = (target: string | null | undefined): LopKind => (target && SETTLEMENTS.has(target) ? "fusion" : target && FEE_TAKERS.has(target) ? "fee" : "plain");
const MASK160 = (BigInt(1) << BigInt(160)) - BigInt(1);
const MASK32 = BigInt(0xffffffff);
const MASK24 = BigInt(0xffffff);
/** MakerTraits: the order carries an extension (its hash is the low 160 bits of the salt). */
const HAS_EXTENSION = BigInt(1) << BigInt(249);
/** TakerTraits: args start with a 20-byte target. Extension length at bit 224 (24 bits). */
const ARGS_HAS_TARGET = BigInt(1) << BigInt(251);
const EXTENSION_LENGTH_OFFSET = BigInt(224);
/** TakerTraits: interaction length at bit 200 (24 bits). */
const INTERACTION_LENGTH_OFFSET = BigInt(200);

const h = (s: string) => keccak256(toHex(s));
export const ORDER_FILLED = h("OrderFilled(bytes32,uint256)");
const TRANSFER = h("Transfer(address,address,uint256)");
const ORDER_TYPEHASH = h(
  "Order(uint256 salt,address maker,address receiver,address makerAsset,address takerAsset,uint256 makingAmount,uint256 takingAmount,uint256 makerTraits)",
);
/** EIP-712 domain of the Aggregation Router v6 on Ethereum mainnet. */
const DOMAIN_SEPARATOR = keccak256(
  encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
    [h("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), h("1inch Aggregation Router"), h("6"), BigInt(1), FUSION.limitOrderProtocol as Hex],
  ),
);

interface Log {
  address: string;
  topics: string[];
  data: string;
}

const word = (wallet: string) => `0x${"0".repeat(24)}${wallet.slice(2).toLowerCase()}`;
const big = (hex: string) => BigInt(`0x${hex || "0"}`);

/** Order hash of eight raw 32-byte words (salt, maker, receiver, makerAsset, takerAsset, making, taking, traits). */
export function lopOrderHash(words: string[]): string {
  const struct = keccak256(concat([ORDER_TYPEHASH, ...words.map((w) => `0x${w}` as Hex)]));
  return keccak256(concat(["0x1901", DOMAIN_SEPARATOR, struct]));
}

/** Whether the receipt has a Limit Order Protocol log (a fill, Fusion or plain). */
export const isLopFill = (logs: Log[]) => logs.some((l) => l.address.toLowerCase() === FUSION.limitOrderProtocol);

/** Fills of the Limit Order Protocol in the receipt, by order hash. */
const filledHashes = (logs: Log[]) =>
  logs.filter((l) => l.address.toLowerCase() === FUSION.limitOrderProtocol && l.topics[0]?.toLowerCase() === ORDER_FILLED).map((l) => `0x${l.data.slice(2, 66).toLowerCase()}`);

/**
 * Kind shown by a payout to this wallet from a Fusion settlement or a FeeTaker (fees are routed
 * through them, so they pay the maker), or null when neither paid it.
 */
export function paidKind(logs: Log[], wallet: string): LopKind | null {
  const to = word(wallet);
  for (const l of logs) {
    if (l.topics[0]?.toLowerCase() !== TRANSFER || l.topics[2]?.toLowerCase() !== to) continue;
    const from = `0x${(l.topics[1] ?? "").slice(26).toLowerCase()}`;
    if (SETTLEMENTS.has(from)) return "fusion";
    if (FEE_TAKERS.has(from)) return "fee";
  }
  return null;
}

/** Post-interaction target of an extension: field 7 of the packed fields after the 32-byte offsets word. */
function postInteractionTarget(ext: string): string | null {
  if (ext.length < 64) return null;
  const offsets = big(ext.slice(0, 64));
  const begin = Number((offsets >> BigInt(192)) & MASK32);
  const end = Number((offsets >> BigInt(224)) & MASK32);
  if (end - begin < 20) return null;
  return `0x${ext.slice(64 + begin * 2, 64 + begin * 2 + 40)}`;
}

const saltMatches = (ext: string, salt: bigint) => (big(keccak256(`0x${ext}`).slice(2)) & MASK160) === (salt & MASK160);

/**
 * The extension of the order starting at hex position p: "" when the order has none, the hex
 * extension when found in the input (checked against the hash in the salt), undefined otherwise.
 * First from the fill call's args (fillOrderArgs and fillContractOrderArgs keep the taker traits three
 * or two words after the order; args are found by their length word, as the offset depends on the
 * caller's own arguments). Then any offsets word after the order whose packed fields (no custom data)
 * hash to the salt, for resolvers that pass the args in their own layout.
 */
function orderExtension(input: string, p: number, salt: bigint, traits: bigint): string | undefined {
  if ((traits & HAS_EXTENSION) === BigInt(0)) return "";
  const after = p + 8 * 64;
  for (const tt of [11, 10]) {
    if (p + (tt + 1) * 64 > input.length) continue;
    const takerTraits = big(input.slice(p + tt * 64, p + (tt + 1) * 64));
    const skip = (takerTraits & ARGS_HAS_TARGET) !== BigInt(0) ? 20 : 0;
    const extLen = Number((takerTraits >> EXTENSION_LENGTH_OFFSET) & MASK24);
    const interLen = Number((takerTraits >> INTERACTION_LENGTH_OFFSET) & MASK24);
    if (extLen < 32) continue;
    const lenWord = (skip + extLen + interLen).toString(16).padStart(64, "0");
    for (let i = input.indexOf(lenWord, after); i >= 0; i = input.indexOf(lenWord, i + 1)) {
      if (i % 2 !== 0) continue;
      const ext = input.slice(i + 64 + skip * 2, i + 64 + (skip + extLen) * 2);
      if (ext.length === extLen * 2 && saltMatches(ext, salt)) return ext;
    }
  }
  for (let j = after; j + 64 <= input.length; j += 2) {
    const end7 = parseInt(input.slice(j, j + 8), 16);
    if (!(end7 > 0) || j + 64 + end7 * 2 > input.length) continue;
    let ok = true;
    for (let k = 1, prev = end7; k < 8 && ok; k++) {
      const e = parseInt(input.slice(j + k * 8, j + k * 8 + 8), 16);
      ok = e <= prev;
      prev = e;
    }
    if (!ok) continue;
    const ext = input.slice(j, j + 64 + end7 * 2);
    if (saltMatches(ext, salt)) return ext;
  }
  return undefined;
}

/** An order of the wallet filled in the transaction: its post-interaction target, or undefined if its extension was not found. */
export interface WalletOrder {
  hash: string;
  target: string | null | undefined;
}

/** The wallet's orders filled in this transaction, found in the input by maker and checked against the OrderFilled logs. */
export function walletOrders(rawInput: string, logs: Log[], wallet: string): WalletOrder[] {
  const input = rawInput.toLowerCase().replace(/^0x/, "");
  const filled = new Set(filledHashes(logs));
  const maker = word(wallet).slice(2);
  const found: WalletOrder[] = [];
  for (let i = input.indexOf(maker); i >= 0; i = input.indexOf(maker, i + 1)) {
    const p = i - 64;
    if (i % 2 !== 0 || p < 0 || p + 8 * 64 > input.length) continue;
    const words = Array.from({ length: 8 }, (_, k) => input.slice(p + k * 64, p + (k + 1) * 64));
    const hash = lopOrderHash(words);
    if (!filled.has(hash) || found.some((f) => f.hash === hash)) continue;
    const ext = orderExtension(input, p, big(words[0]), big(words[7]));
    found.push({ hash, target: ext === undefined ? undefined : ext === "" ? null : postInteractionTarget(ext) });
  }
  return found;
}

/**
 * Kind of the wallet's own order filled in this transaction, read from the transaction input (several
 * orders of the wallet of different kinds: a plain limit order). When the order cannot be decoded, a
 * transaction with a single fill falls back to which known contract the input names anywhere; with
 * several fills (a resolver batch) it stays null.
 */
export function walletOrderKind(rawInput: string, logs: Log[], wallet: string): LopKind | null {
  const found = walletOrders(rawInput, logs, wallet);
  if (found.length > 0 && found.every((f) => f.target !== undefined)) {
    const kinds = new Set(found.map((f) => kindOf(f.target)));
    return kinds.size === 1 ? [...kinds][0] : "plain";
  }
  if (new Set(filledHashes(logs)).size > 1) return null;
  const input = rawInput.toLowerCase();
  const names = (set: Set<string>) => [...set].some((a) => input.includes(a.slice(2)));
  return names(SETTLEMENTS) ? "fusion" : names(FEE_TAKERS) ? "fee" : "plain";
}
