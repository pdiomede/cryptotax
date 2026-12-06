import { CORE_ASSETS, ETH_KEY, WETH_ADDRESS, withAssetId } from "@/lib/config/tokens";
import { D } from "@/lib/decimal";
import type { PriceBook } from "@/lib/engine/compute";
import type { AssetInfo, EsInternalTx, EsNormalTx, EsTokenTx, RawWalletData } from "@/lib/types";

export const W = "0x1111111111111111111111111111111111111111";
export const EOA = "0x2222222222222222222222222222222222222222";
export const POOL = "0x3333333333333333333333333333333333333333";
export const SPAM = "0x4444444444444444444444444444444444444444";
export const SOLVER = "0x5555555555555555555555555555555555555555";
export const ROUTER = "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad";
export const COW = "0x9008d19f58aabd9ed0d60971565aa8510560ab41";
export const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
export const PEPE = "0x6982508145454ce325ddbe47a25d4ec3d2311933";
export const STETH = "0xae7ab96520de3a18e5e111b5eaab095312d7fe84";

export const START_TS = 1_700_000_000;
export const END_TS = 1_700_100_000;
const E18 = BigInt(10) ** BigInt(18);
const GAS_USED = "50000";
const GAS_PRICE = "20000000000"; // 20 gwei -> 0.001 ETH per tx

let n = 0;
const ts = (block: number) => String(START_TS + (block - 100) * 12);

function tx(block: number, hash: string, to: string, value: bigint, input: string, isError = "0", from = W): EsNormalTx {
  return {
    blockNumber: String(block),
    timeStamp: ts(block),
    hash,
    transactionIndex: String(n++),
    from,
    to,
    value: value.toString(),
    gasPrice: GAS_PRICE,
    gasUsed: GAS_USED,
    isError,
    txreceipt_status: isError === "1" ? "0" : "1",
    input,
    methodId: input.slice(0, 10),
  };
}

function token(block: number, hash: string, contract: string, from: string, to: string, value: bigint, symbol: string, decimals: number): EsTokenTx {
  return {
    blockNumber: String(block),
    timeStamp: ts(block),
    hash,
    from,
    to,
    value: value.toString(),
    contractAddress: contract,
    tokenName: symbol,
    tokenSymbol: symbol,
    tokenDecimal: String(decimals),
    transactionIndex: "0",
  };
}

function internal(block: number, hash: string, from: string, to: string, value: bigint): EsInternalTx {
  return { blockNumber: String(block), timeStamp: ts(block), hash, from, to, value: value.toString(), isError: "0" };
}

const usdc = (x: number) => BigInt(x) * BigInt(1_000_000);
const pad = (v: bigint) => v.toString(16).padStart(64, "0");

/** A wallet that does one of everything. Opening: 10 ETH, 1,000 USDC. */
export function sampleWallet(): RawWalletData {
  return {
    txs: [
      // swap: 2,000 USDC -> 1 ETH via Uniswap Universal Router
      tx(102, "0xswap", ROUTER, BigInt(0), "0x3593564c"),
      // wrap 2 ETH
      tx(103, "0xwrap", WETH_ADDRESS, BigInt(2) * E18, "0xd0e30db0"),
      // unwrap 0.5 WETH
      tx(105, "0xunwrap", WETH_ADDRESS, BigInt(0), "0x2e1a7d4d" + pad(E18 / BigInt(2))),
      // send 1 ETH to an EOA
      tx(106, "0xsend", EOA, E18, "0x"),
      // failed tx (gas only)
      tx(107, "0xfailed", ROUTER, BigInt(0), "0x3593564c", "1"),
      // approval (gas only)
      tx(108, "0xapprove", USDC, BigInt(0), "0x095ea7b3"),
    ],
    internals: [
      internal(102, "0xswap", ROUTER, W, E18),
      internal(105, "0xunwrap", WETH_ADDRESS, W, E18 / BigInt(2)),
    ],
    tokenTransfers: [
      token(101, "0xdeposit", USDC, EOA, W, usdc(5000), "USDC", 6),
      token(102, "0xswap", USDC, W, POOL, usdc(2000), "USDC", 6),
      // CoW swap sent by a solver: 1 WETH -> 3,100 USDC
      token(104, "0xcow", WETH_ADDRESS, W, COW, E18, "WETH", 18),
      token(104, "0xcow", USDC, COW, W, usdc(3100), "USDC", 6),
      // unsolicited spam token
      token(109, "0xspam", SPAM, SPAM, W, BigInt(1000) * E18, "SCAM", 18),
    ],
    beacon: [],
  };
}

export const GAS_TXS = 6; // every tx the wallet sent pays 0.001 ETH

export function coreAssets(): Map<string, AssetInfo> {
  return new Map(CORE_ASSETS.map((a) => [a.key, a]));
}

/** Core assets plus a priced meme token and a rebasing token. */
export function extendedAssets(): Map<string, AssetInfo> {
  const m = coreAssets();
  m.set(PEPE, withAssetId({ key: PEPE, symbol: "PEPE", name: "Pepe", decimals: 18, address: PEPE, core: false, priceId: `ethereum:${PEPE}` }));
  m.set(STETH, withAssetId({ key: STETH, symbol: "stETH", name: "Lido stETH", decimals: 18, address: STETH, core: false, priceId: `ethereum:${STETH}`, rebasing: true }));
  return m;
}

/** Sample wallet plus a 500 USDC -> 1,000,000 PEPE swap. */
export function walletWithPepeSwap(): RawWalletData {
  const raw = sampleWallet();
  raw.tokenTransfers.push(
    token(110, "0xpepe", USDC, W, POOL, usdc(500), "USDC", 6),
    token(110, "0xpepe", PEPE, POOL, W, BigInt(1_000_000) * E18, "PEPE", 18),
  );
  return raw;
}

/** ETH/WETH at 2,000 during the period and 2,500 at the end; USDC at 1. */
export const prices: PriceBook = {
  at(asset, t) {
    if (asset === ETH_KEY || asset === WETH_ADDRESS) return new D(t >= END_TS ? 2500 : 2000);
    if (asset === USDC) return new D(1);
    if (asset === PEPE) return new D(t >= END_TS ? "0.0006" : "0.0005");
    if (asset === STETH) return new D(t >= END_TS ? 2500 : 2000);
    return null;
  },
};
