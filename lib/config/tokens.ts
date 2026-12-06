import type { AssetInfo } from "@/lib/types";

export const ETH_KEY = "ETH";
export const WETH_ADDRESS = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";

export const CHAIN_ID = 1;

/** CAIP-19 asset id: "eip155:1/slip44:60" for native ETH, "eip155:1/erc20:<address>" for tokens. */
export function assetIdOf(key: string): string {
  return key === ETH_KEY ? `eip155:${CHAIN_ID}/slip44:60` : `eip155:${CHAIN_ID}/erc20:${key.toLowerCase()}`;
}

/** Every asset in a report gets the chain id and its CAIP-19 id. */
export function withAssetId<T extends { key: string }>(a: T): T & { chainId: number; assetId: string } {
  return { ...a, chainId: CHAIN_ID, assetId: assetIdOf(a.key) };
}

const CORE_LIST: Omit<AssetInfo, "chainId" | "assetId">[] = [
  {
    key: ETH_KEY,
    symbol: "ETH",
    name: "Ether",
    decimals: 18,
    address: null,
    core: true,
    priceId: "coingecko:ethereum",
    icon: "/eth.png",
  },
  {
    key: WETH_ADDRESS,
    symbol: "WETH",
    name: "Wrapped Ether",
    decimals: 18,
    address: WETH_ADDRESS,
    core: true,
    // WETH is redeemable 1:1 for ETH, so it uses the ETH price.
    priceId: "coingecko:ethereum",
    icon: "/eth.png",
  },
  {
    key: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    core: true,
    priceId: "ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    icon: "/usdc.svg",
  },
  {
    key: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
    address: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    core: true,
    priceId: "ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7",
    icon: "/usdt.svg",
  },
  {
    key: "0x6b175474e89094c44da98b954eedeac495271d0f",
    symbol: "DAI",
    name: "Dai Stablecoin",
    decimals: 18,
    address: "0x6b175474e89094c44da98b954eedeac495271d0f",
    core: true,
    priceId: "ethereum:0x6b175474e89094c44da98b954eedeac495271d0f",
    icon: "/dai.svg",
  },
  {
    key: "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c",
    symbol: "EURC",
    name: "Euro Coin",
    decimals: 6,
    address: "0x1abaea1f7c830bd89acc67ec4af516284b1bc33c",
    core: true,
    priceId: "ethereum:0x1abaea1f7c830bd89acc67ec4af516284b1bc33c",
    icon: "/eurc.svg",
  },
  {
    key: "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599",
    symbol: "WBTC",
    name: "Wrapped BTC",
    decimals: 8,
    address: "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599",
    core: true,
    priceId: "ethereum:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599",
    icon: "/wbtc.png",
  },
  {
    key: "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
    symbol: "cbBTC",
    name: "Coinbase Wrapped BTC",
    decimals: 8,
    address: "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
    core: true,
    priceId: "ethereum:0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
    icon: "/cbbtc.png",
  },
  // Verified 2026-12-06: on-chain symbol, name and decimals, plus the issuer's own source
  // (Sky chainlog, Ethena key addresses, Ripple docs, Paxos pyusd-contract README).
  // RLUSD and PYUSD are proxies: use these addresses, never the implementation contracts.
  {
    key: "0xdc035d45d973e3ec169d2276ddab16f1e407384f",
    symbol: "USDS",
    name: "USDS Stablecoin",
    decimals: 18,
    address: "0xdc035d45d973e3ec169d2276ddab16f1e407384f",
    core: true,
    priceId: "ethereum:0xdc035d45d973e3ec169d2276ddab16f1e407384f",
    icon: "/usds.png",
  },
  {
    key: "0x4c9edd5852cd905f086c759e8383e09bff1e68b3",
    symbol: "USDe",
    name: "Ethena USDe",
    decimals: 18,
    address: "0x4c9edd5852cd905f086c759e8383e09bff1e68b3",
    core: true,
    priceId: "ethereum:0x4c9edd5852cd905f086c759e8383e09bff1e68b3",
    icon: "/usde.png",
  },
  {
    key: "0x8292bb45bf1ee4d140127049757c2e0ff06317ed",
    symbol: "RLUSD",
    name: "Ripple USD",
    decimals: 18,
    address: "0x8292bb45bf1ee4d140127049757c2e0ff06317ed",
    core: true,
    priceId: "ethereum:0x8292bb45bf1ee4d140127049757c2e0ff06317ed",
    icon: "/rlusd.png",
  },
  {
    key: "0x6c3ea9036406852006290770bedfcaba0e23a0e8",
    symbol: "PYUSD",
    name: "PayPal USD",
    decimals: 6,
    address: "0x6c3ea9036406852006290770bedfcaba0e23a0e8",
    core: true,
    priceId: "ethereum:0x6c3ea9036406852006290770bedfcaba0e23a0e8",
    icon: "/pyusd.png",
  },
];

/** The core assets the balance breakdown always reports, in display order. */
export const CORE_ASSETS: AssetInfo[] = CORE_LIST.map(withAssetId);

export const CORE_KEYS = new Set(CORE_ASSETS.map((a) => a.key));

/** "Core 8 assets": the count always follows CORE_ASSETS. */
export const CORE_LABEL = `Core ${CORE_ASSETS.length} assets`;

/** "ETH, WETH, USDC, ... and cbBTC" */
export const CORE_SYMBOLS_TEXT = `${CORE_ASSETS.slice(0, -1)
  .map((a) => a.symbol)
  .join(", ")} and ${CORE_ASSETS[CORE_ASSETS.length - 1].symbol}`;

const ICONS = new Map(CORE_ASSETS.filter((a) => a.icon).map((a) => [a.key, a.icon!]));

/** Logo path for an asset, matched by key (address), never by symbol, so a look-alike token gets none. */
export function assetIcon(key: string): string | undefined {
  return ICONS.get(key.toLowerCase() === ETH_KEY.toLowerCase() ? ETH_KEY : key.toLowerCase());
}

/**
 * Economic exposure groups shown under the balance breakdown. The label lists the
 * symbols, so it always matches the group. USDe is a synthetic dollar (backed by
 * hedged crypto positions, not fiat reserves), so it is not grouped with stablecoins.
 */
const GROUPS: { name: string; symbols: string[] }[] = [
  { name: "ETH exposure", symbols: ["ETH", "WETH"] },
  { name: "BTC exposure", symbols: ["WBTC", "cbBTC"] },
  { name: "USD stablecoins", symbols: ["USDC", "USDT", "DAI", "USDS", "RLUSD", "PYUSD"] },
  { name: "Synthetic dollar", symbols: ["USDe"] },
  { name: "EUR stablecoins", symbols: ["EURC"] },
];
export const EXPOSURE_GROUPS: { label: string; symbols: string[] }[] = GROUPS.map((g) => ({
  label: `${g.name} (${g.symbols.join(" + ")})`,
  symbols: g.symbols,
}));

export const STABLE_SYMBOLS = new Set(["USDC", "USDT", "DAI", "EURC", "USDS", "RLUSD", "PYUSD", "FDUSD", "USDe", "GHO", "crvUSD", "FRAX", "LUSD"]);

/**
 * Symbols that usually mean a receipt or LP token rather than a plain asset.
 * A swap into or out of one is flagged for review as a possible DeFi deposit.
 */
export const RECEIPT_TOKEN_PATTERN = /^(a[A-Z]|c[A-Z]{3,}|UNI-V2|SLP|BPT|sDAI|sUSDS|stETH|wstETH|rETH|cbETH|.*-f$|.*LP$|.*-LP.*|y[A-Z])/;

/**
 * Tokens whose balance changes without Transfer events, by contract address only: a symbol can be
 * copied by any spam token. Aave V3 aTokens are verified on-chain through the Pool (lib/providers/positions.ts).
 */
const REBASING_ADDRESSES = new Set([
  "0xae7ab96520de3a18e5e111b5eaab095312d7fe84", // stETH (Lido)
  "0x35fa164735182de50811e8e2e824cfb9b6118ac2", // eETH (ether.fi)
  "0xd46ba6d942050d489dbd938a2c909a5d5039a161", // AMPL
  "0x2a8e1e676ec238d8a992307b495b45b3feaa5e86", // OUSD
  // Aave v2 aTokens: getReserveData(asset).aTokenAddress of the v2 LendingPool 0x7d2768de32b0b80b7a3454c06bdac94a69ddc7a9.
  "0xbcca60bb61934080951369a648fb03df4f96263c", // aUSDC
  "0x3ed3b47dd13ec9a98b44e6204a523e766b225811", // aUSDT
  "0x028171bca77440897b824ca71d1c56cac55b68a3", // aDAI
  "0x030ba81f1c18d280636f32af80b9aad02cf0854e", // aWETH
  "0x9ff58f4ffb29fa2266ab25e75e2a8b3503311656", // aWBTC
  "0xce1871f791548600cb59efbeffc9c38719142079", // aLUSD
  "0xd4937682df3c8aef4fe912a96a74121c0829e664", // aFRAX
  "0xd37ee7e4f452c6638c96536e68090de8cbcdb583", // aGUSD
  "0x6c5024cd4f8a59110119c56f8933403a539555eb", // aSUSD
  "0x101cc05f4a51c0319f570d5e146a8c625198e636", // aTUSD
  "0x2e8f4bdbe3d47d7d7de490437aea9915d930f1a3", // aUSDP
]);

export function isRebasing(address: string): boolean {
  return REBASING_ADDRESSES.has(address.toLowerCase());
}

export function tokenPriceId(address: string): string {
  return `ethereum:${address.toLowerCase()}`;
}

/** DefiLlama id of any asset key: the core asset's own id, otherwise the token address id. */
export function priceIdOf(key: string): string {
  return CORE_ASSETS.find((a) => a.key === key)?.priceId ?? tokenPriceId(key);
}
