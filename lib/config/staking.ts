import type { AssetInfo } from "@/lib/types";
import { CORE_ASSETS, ETH_KEY, priceIdOf, tokenPriceId, withAssetId } from "./tokens";

const USDS = CORE_ASSETS.find((a) => a.symbol === "USDS")!.key;
const USDE = CORE_ASSETS.find((a) => a.symbol === "USDe")!.key;
const DAI = CORE_ASSETS.find((a) => a.symbol === "DAI")!.key;

export const STETH = "0xae7ab96520de3a18e5e111b5eaab095312d7fe84";
export const WSTETH = "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0";
export const RETH = "0xae78736cd615f374d3085123a210448e74fc6393";
export const EETH = "0x35fa164735182de50811e8e2e824cfb9b6118ac2";
export const WEETH = "0xcd5fe23c85820f7b72d0926fc9b05b43e359b7ee";
export const SUSDS = "0xa3931d71877c0e7a3148cb7eb4463524fec27fbd";
export const SUSDE = "0x9d39a5de30e57443bff2a8307a4256c8797a3497";
/** Savings DAI (ERC-4626, asset DAI). Verified 2026-12-06: asset(), convertToAssets, totalAssets. */
export const SDAI = "0x83f20f44975d03b1b09e64809b757c47f942beea";
/** ether.fi LiquidityPool, read from eETH.liquidityPool(): converts eETH shares to ETH and mints eETH on deposit. */
export const ETHERFI_LIQUIDITY_POOL = "0x308861a430be4cce5502d0a12724771fc6daf216";
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * How the underlying per token is read at a block.
 * - shares: balance-based token whose balance = shares x rate (stETH, eETH); the rate is underlying per share.
 * - rate: a fixed share count whose underlying per token moves (wstETH, rETH, weETH, ERC-4626 vaults).
 */
export type RateRead =
  | { kind: "shares"; sharesFn: "sharesOf" | "shares"; rateContract: string; rateFn: "getPooledEthByShares" | "amountForShare" }
  | { kind: "rate"; rateFn: "stEthPerToken" | "getExchangeRate" | "getRate" | "convertToAssets" }
  /** Aave V3: balance = scaledBalanceOf x the reserve's normalized index (ray), read from the Pool at the block. */
  | { kind: "aave"; pool: string; indexFn: "getReserveNormalizedIncome" | "getReserveNormalizedVariableDebt" }
  /** Morpho Blue and Uniswap v3: no token, the quantity is computed from protocol reads. */
  | { kind: "computed" };

/**
 * What a registry entry is. staking: liquid staking token. vault: allowlisted ERC-4626 vault.
 * aave_supply / aave_debt: Aave V3 aToken and variable debt token. morpho_*: a Morpho Blue
 * market position. uniswap_v3: one token side of a Uniswap v3 liquidity position.
 */
export type PositionKind =
  | "staking"
  | "vault"
  | "aave_supply"
  | "aave_debt"
  | "morpho_supply"
  | "morpho_collateral"
  | "morpho_borrow"
  | "uniswap_v3";

export interface StakingAsset {
  key: string;
  symbol: string;
  name: string;
  /** Asset key of what one token (or one share) is worth. */
  underlying: string;
  underlyingSymbol: string;
  /** Underlying decimals (default 18). */
  underlyingDecimals?: number;
  read: RateRead;
  /** Human-readable method, shown as the rate source. */
  rateSource: string;
  /**
   * Contracts that take the underlying in (or pay it out) when the token is minted or burned.
   * A two-leg transaction matching this pattern is a linked conversion. Empty: never linked.
   */
  convertVia: string[];
  note?: string;
  /** Defaults to "staking". */
  kind?: PositionKind;
  /** Protocol and version shown in the positions table, e.g. "Aave V3". */
  protocol?: string;
  /** Token decimals (default 18). Positions in underlying units use the underlying's decimals. */
  decimals?: number;
  /** A debt token or borrow position: tracked as a liability, never as an asset. */
  liability?: boolean;
  /** No ERC-20 behind it: the quantity comes from protocol reads, the movements from protocol events. */
  synthetic?: boolean;
  /** CAIP-19 id override for synthetic positions. */
  assetId?: string;
  /** Position id shown in the exports (market id, NFT token id, reserve). */
  positionId?: string;
}

export const kindOf = (s: StakingAsset): PositionKind => s.kind ?? "staking";

/** Positions measured in underlying units and valued at the underlying quote (no market for the receipt itself). */
export const UNDERLYING_VALUED: ReadonlySet<PositionKind> = new Set(["aave_supply", "aave_debt", "morpho_supply", "morpho_collateral", "morpho_borrow", "uniswap_v3"]);

/** Registry entries whose balance is shares x rate, so a balance change can be checked against share evidence. */
export const shareBased = (s: StakingAsset) => s.read.kind === "shares" || s.read.kind === "aave" || (s.read.kind === "computed" && kindOf(s) !== "uniswap_v3");

export type Registry = ReadonlyMap<string, StakingAsset>;

/**
 * Liquid staking and savings tokens. Verified 2026-12-06: on-chain symbol, decimals and
 * every read method below, the wrapped asset of wstETH, weETH, sUSDS and sUSDe, plus the
 * protocols' own docs. Enabled in this order: stETH, wstETH, rETH, eETH, weETH, sUSDS, sUSDe.
 */
export const STAKING_ASSETS: StakingAsset[] = [
  {
    key: STETH,
    symbol: "stETH",
    name: "Lido staked ETH",
    underlying: ETH_KEY,
    underlyingSymbol: "ETH",
    read: { kind: "shares", sharesFn: "sharesOf", rateContract: STETH, rateFn: "getPooledEthByShares" },
    rateSource: "stETH.sharesOf + getPooledEthByShares",
    convertVia: [STETH], // Lido submit: ETH to the stETH contract, stETH minted
    note: "Each stETH transfer can lose 1-2 wei to share rounding.",
  },
  {
    key: WSTETH,
    symbol: "wstETH",
    name: "Lido wrapped staked ETH",
    underlying: STETH,
    underlyingSymbol: "stETH",
    read: { kind: "rate", rateFn: "stEthPerToken" },
    rateSource: "wstETH.stEthPerToken",
    convertVia: [WSTETH],
  },
  {
    key: RETH,
    symbol: "rETH",
    name: "Rocket Pool ETH",
    underlying: ETH_KEY,
    underlyingSymbol: "ETH",
    read: { kind: "rate", rateFn: "getExchangeRate" },
    rateSource: "rETH.getExchangeRate",
    // The Rocket Pool deposit pool address changes with upgrades and is not verified here,
    // so a deposit stays a swap. Balances, rates and valuation are supported.
    convertVia: [],
  },
  {
    key: EETH,
    symbol: "eETH",
    name: "ether.fi ETH",
    underlying: ETH_KEY,
    underlyingSymbol: "ETH",
    read: { kind: "shares", sharesFn: "shares", rateContract: ETHERFI_LIQUIDITY_POOL, rateFn: "amountForShare" },
    rateSource: "eETH.shares + LiquidityPool.amountForShare",
    convertVia: [ETHERFI_LIQUIDITY_POOL],
  },
  {
    key: WEETH,
    symbol: "weETH",
    name: "ether.fi wrapped eETH",
    underlying: EETH,
    underlyingSymbol: "eETH",
    read: { kind: "rate", rateFn: "getRate" },
    rateSource: "weETH.getRate",
    convertVia: [WEETH],
  },
  {
    key: SUSDS,
    symbol: "sUSDS",
    name: "Savings USDS",
    underlying: USDS,
    underlyingSymbol: "USDS",
    read: { kind: "rate", rateFn: "convertToAssets" },
    rateSource: "sUSDS.convertToAssets (ERC-4626)",
    convertVia: [SUSDS],
    kind: "vault",
    protocol: "ERC-4626 (Sky)",
  },
  {
    key: SUSDE,
    symbol: "sUSDe",
    name: "Ethena staked USDe",
    underlying: USDE,
    underlyingSymbol: "USDe",
    read: { kind: "rate", rateFn: "convertToAssets" },
    rateSource: "sUSDe.convertToAssets (ERC-4626)",
    convertVia: [SUSDE],
    kind: "vault",
    protocol: "ERC-4626 (Ethena)",
    note: "Shares in cooldown sit in the USDe silo and are not the wallet's balance; the later unstake is a contract inflow.",
  },
  {
    key: SDAI,
    symbol: "sDAI",
    name: "Savings DAI",
    underlying: DAI,
    underlyingSymbol: "DAI",
    read: { kind: "rate", rateFn: "convertToAssets" },
    rateSource: "sDAI.convertToAssets (ERC-4626)",
    convertVia: [SDAI],
    kind: "vault",
    protocol: "ERC-4626 (Sky)",
  },
];

export const STAKING_BY_KEY: Registry = new Map(STAKING_ASSETS.map((s) => [s.key, s]));

/** Liquid staking tokens only (the vaults are listed with the other positions). */
export const LST_ASSETS = STAKING_ASSETS.filter((s) => kindOf(s) === "staking");

export function stakingAssetInfo(s: StakingAsset): AssetInfo {
  const a = withAssetId({
    key: s.key,
    symbol: s.symbol,
    name: s.name,
    decimals: s.decimals ?? 18,
    address: s.synthetic ? null : s.key,
    core: false,
    // Positions in underlying units are priced through the underlying.
    priceId: UNDERLYING_VALUED.has(kindOf(s)) ? priceIdOf(s.underlying) : tokenPriceId(s.key),
    rebasing: shareBased(s),
  });
  return s.assetId ? { ...a, assetId: s.assetId } : a;
}
