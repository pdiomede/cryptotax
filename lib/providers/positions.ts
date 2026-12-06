// Archive node reads for DeFi positions: Aave V3 reserves, ERC-4626 vault checks, Morpho Blue
// positions and Uniswap v3 liquidity positions. Every read is pinned to a block; a failure is
// returned to the caller as a coverage gap, never as a zero.
import { parseAbi, type PublicClient } from "viem";
import { AAVE_V3, MORPHO, UNISWAP_V3 } from "@/lib/config/positions";
import { amountsForLiquidity } from "@/lib/engine/uniswap";
import { assetsPerShare, expectedMarket, toAssetsDown, toAssetsUp, type MorphoMarket } from "@/lib/engine/morpho";

type Client = Pick<PublicClient, "readContract" | "getBlock">;
const lc = (s: string) => s.toLowerCase();
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

/**
 * Retries a read: with JSON-RPC batching, a rate-limited call fails inside the batch and the
 * transport does not retry it. Three attempts with a short backoff before it counts as failed.
 */
async function retry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      // A revert (a burned NFT, a missing function) or no code at the block is an answer, not a transient failure.
      if (i >= attempts || isRevert(e) || isNoCode(e)) throw e;
      await new Promise((r) => setTimeout(r, 300 * i));
    }
  }
}

const errText = (e: unknown) => String((e as Error)?.message ?? e ?? "");
const isRevert = (e: unknown) => /revert/i.test(errText(e));
/** The contract has no code at the block (not deployed yet): viem's zero-data error. */
export const isNoCode = (e: unknown) => /returned no data \("0x"\)/.test(errText(e));

async function inChunks<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

// ---------- Aave V3 ----------

const POOL_ABI = parseAbi([
  "function getReservesList() view returns (address[])",
  // ReserveDataLegacy: aTokenAddress is field 8, stableDebtTokenAddress 9, variableDebtTokenAddress 10.
  "function getReserveData(address) view returns ((uint256 configuration,uint128 liquidityIndex,uint128 currentLiquidityRate,uint128 variableBorrowIndex,uint128 currentVariableBorrowRate,uint128 currentStableBorrowRate,uint40 lastUpdateTimestamp,uint16 id,address aTokenAddress,address stableDebtTokenAddress,address variableDebtTokenAddress,address interestRateStrategyAddress,uint128 accruedToTreasury,uint128 unbacked,uint128 isolationModeTotalDebt))",
]);

export interface AaveReserve {
  asset: string;
  aToken: string;
  stableDebt: string;
  variableDebt: string;
}

/** Every reserve of the Pool at the block, with its aToken and debt tokens from getReserveData (never by symbol). */
export async function aaveReserves(client: Client, block: number): Promise<AaveReserve[]> {
  const blockNumber = BigInt(block);
  const list = (await retry(() => client.readContract({ address: AAVE_V3.pool as `0x${string}`, abi: POOL_ABI, functionName: "getReservesList", blockNumber }))) as readonly string[];
  return inChunks([...list], 20, async (asset) => {
    const d = await retry(() => client.readContract({ address: AAVE_V3.pool as `0x${string}`, abi: POOL_ABI, functionName: "getReserveData", args: [asset as `0x${string}`], blockNumber }));
    return { asset: lc(asset), aToken: lc(d.aTokenAddress), stableDebt: lc(d.stableDebtTokenAddress), variableDebt: lc(d.variableDebtTokenAddress) };
  });
}

// ---------- ERC-4626 vaults created by the verified Morpho factories ----------

const VAULT_ABI = parseAbi([
  "function isMetaMorpho(address) view returns (bool)",
  "function isVaultV2(address) view returns (bool)",
  "function asset() view returns (address)",
  "function decimals() view returns (uint8)",
]);

export interface VaultInfo {
  key: string;
  asset: string;
  assetDecimals: number;
  source: "MetaMorpho v1.0" | "MetaMorpho v1.1" | "Morpho Vault V2";
}

/**
 * Which candidate tokens are vaults created by a verified Morpho factory (the allowlist rule
 * for MetaMorpho and Vault V2), with their asset() at the block. Unknown tokens are skipped.
 */
export async function morphoVaults(client: Client, keys: string[], block: number): Promise<{ vaults: VaultInfo[]; failed: number }> {
  const blockNumber = BigInt(block);
  let failed = 0;
  const read = <T,>(address: string, functionName: string, args: unknown[] = []) =>
    retry(() => client.readContract({ address: address as `0x${string}`, abi: VAULT_ABI, functionName, args, blockNumber } as never) as Promise<T>);
  const found = await inChunks(keys, 10, async (k): Promise<VaultInfo | null> => {
    try {
      // A factory with no code at the block (deployed later) created no vault yet; any other failure counts as failed.
      const factory = (address: string, fn: string) => read<boolean>(address, fn, [k]).catch((e) => (isNoCode(e) ? false : Promise.reject(e)));
      const [v10, v11, v2] = await Promise.all([
        factory(MORPHO.metaMorphoFactories[0], "isMetaMorpho"),
        factory(MORPHO.metaMorphoFactories[1], "isMetaMorpho"),
        factory(MORPHO.vaultV2Factory, "isVaultV2"),
      ]);
      if (!v10 && !v11 && !v2) return null;
      const asset = lc(await read<string>(k, "asset"));
      const assetDecimals = Number(await read<number>(asset, "decimals"));
      return { key: k, asset, assetDecimals, source: v10 ? "MetaMorpho v1.0" : v11 ? "MetaMorpho v1.1" : "Morpho Vault V2" };
    } catch {
      failed++;
      return null;
    }
  });
  return { vaults: found.filter((v): v is VaultInfo => v !== null), failed };
}

// ---------- Morpho Blue ----------

const MORPHO_ABI = parseAbi([
  "function idToMarketParams(bytes32) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
  "function market(bytes32) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function position(bytes32, address) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function borrowRateView((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv), (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);

export interface MorphoParams {
  id: string;
  loanToken: string;
  collateralToken: string;
  oracle: string;
  irm: string;
  lltv: bigint;
}

export async function morphoParams(client: Client, ids: string[]): Promise<Map<string, MorphoParams>> {
  const out = new Map<string, MorphoParams>();
  await inChunks(ids, 10, async (id) => {
    const [loanToken, collateralToken, oracle, irm, lltv] = (await retry(() => client.readContract({
      address: MORPHO.blue as `0x${string}`,
      abi: MORPHO_ABI,
      functionName: "idToMarketParams",
      args: [id as `0x${string}`],
    }))) as readonly [string, string, string, string, bigint];
    out.set(id, { id, loanToken: lc(loanToken), collateralToken: lc(collateralToken), oracle: lc(oracle), irm: lc(irm), lltv });
  });
  return out;
}

/** One market position at a block, in raw units, with interest accrued to the block time. */
export interface MorphoFacts {
  supplyShares: bigint;
  borrowShares: bigint;
  collateral: bigint;
  supplyAssets: bigint;
  borrowAssets: bigint;
  /** Raw assets per raw share (supply and borrow side), for share evidence. */
  supplyRate: string;
  borrowRate: string;
}

export async function morphoReadsAt(
  client: Client,
  wallet: string,
  markets: MorphoParams[],
  block: number,
): Promise<{ facts: Record<string, MorphoFacts | null>; failed: string[] }> {
  const failed: string[] = [];
  if (block < MORPHO.deployBlock || markets.length === 0) return { facts: Object.fromEntries(markets.map((m) => [m.id, null])), failed };
  const blockNumber = BigInt(block);
  const ts = (await retry(() => client.getBlock({ blockNumber }))).timestamp;
  const entries = await inChunks(markets, 8, async (mp): Promise<[string, MorphoFacts | null]> => {
    try {
      const read = <T,>(functionName: string, args: unknown[], address: string = MORPHO.blue) =>
        retry(() => client.readContract({ address: address as `0x${string}`, abi: MORPHO_ABI, functionName, args, blockNumber } as never) as Promise<T>);
      const [p, raw] = await Promise.all([
        read<readonly [bigint, bigint, bigint]>("position", [mp.id, wallet]),
        read<readonly [bigint, bigint, bigint, bigint, bigint, bigint]>("market", [mp.id]),
      ]);
      const m: MorphoMarket = { totalSupplyAssets: raw[0], totalSupplyShares: raw[1], totalBorrowAssets: raw[2], totalBorrowShares: raw[3], lastUpdate: raw[4], fee: raw[5] };
      const params = [mp.loanToken, mp.collateralToken, mp.oracle, mp.irm, mp.lltv] as const;
      const rate = mp.irm === ZERO_ADDR ? null : await read<bigint>("borrowRateView", [params, raw], mp.irm);
      const e = expectedMarket(m, rate, ts);
      return [
        mp.id,
        {
          supplyShares: p[0],
          borrowShares: p[1],
          collateral: p[2],
          supplyAssets: toAssetsDown(p[0], e.totalSupplyAssets, e.totalSupplyShares),
          borrowAssets: toAssetsUp(p[1], e.totalBorrowAssets, e.totalBorrowShares),
          supplyRate: assetsPerShare(e.totalSupplyAssets, e.totalSupplyShares),
          borrowRate: assetsPerShare(e.totalBorrowAssets, e.totalBorrowShares),
        },
      ];
    } catch {
      failed.push(mp.id);
      return [mp.id, null];
    }
  });
  return { facts: Object.fromEntries(entries), failed };
}

/** Decimals and symbol of a token (for synthetic position labels). */
export async function tokenMeta(client: Client, address: string): Promise<{ decimals: number; symbol: string }> {
  const [decimals, symbol] = await Promise.all([
    retry(() => client.readContract({ address: address as `0x${string}`, abi: MORPHO_ABI, functionName: "decimals" })),
    retry(() => client.readContract({ address: address as `0x${string}`, abi: MORPHO_ABI, functionName: "symbol" })).catch(() => "?"),
  ]);
  return { decimals: Number(decimals), symbol: String(symbol) };
}

// ---------- Uniswap v3 ----------

const NPM_ABI = parseAbi([
  "function ownerOf(uint256) view returns (address)",
  "function positions(uint256) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
  "function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max)) returns (uint256 amount0, uint256 amount1)",
  "function getPool(address, address, uint24) view returns (address)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)",
]);
const MAX_UINT128 = BigInt(2) ** BigInt(128) - BigInt(1);

/** One liquidity position at a block. Amounts are raw token units. */
export interface UniswapFacts {
  owner: string;
  token0: string;
  token1: string;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  tick: number;
  /** Principal from the liquidity math at the pool price. */
  amount0: bigint;
  amount1: bigint;
  /** Collectible now: fees plus tokens owed, from a static collect call by the owner. Null when not verified. */
  collectible0: bigint | null;
  collectible1: bigint | null;
  /** tokensOwed from positions(): fees credited at the last touch plus principal not yet collected. */
  tokensOwed0: bigint;
  tokensOwed1: bigint;
  feeSource: "static_collect" | "tokens_owed";
}

/**
 * Whether each position holds liquidity or tokens owed at the block: true, false (empty, burned
 * or not minted yet), or null when the read failed. One call per position, for ranking under the cap.
 */
export async function uniswapHoldsAt(client: Client, tokenIds: string[], block: number): Promise<Record<string, boolean | null>> {
  const blockNumber = BigInt(block);
  const zero = BigInt(0);
  const entries = await inChunks(tokenIds, 20, async (id): Promise<[string, boolean | null]> => {
    try {
      const p = (await retry(() => client.readContract({ address: UNISWAP_V3.npm as `0x${string}`, abi: NPM_ABI, functionName: "positions", args: [BigInt(id)], blockNumber }))) as readonly bigint[];
      return [id, p[7] > zero || p[10] > zero || p[11] > zero];
    } catch (e) {
      return [id, isRevert(e) || isNoCode(e) ? false : null];
    }
  });
  return Object.fromEntries(entries);
}

export async function uniswapReadsAt(
  client: Client,
  tokenIds: string[],
  block: number,
): Promise<{ facts: Record<string, UniswapFacts | null>; failed: string[] }> {
  const blockNumber = BigInt(block);
  const failed: string[] = [];
  const npm = UNISWAP_V3.npm as `0x${string}`;
  const entries = await inChunks(tokenIds, 5, async (id): Promise<[string, UniswapFacts | null]> => {
    const tokenId = BigInt(id);
    let owner: string;
    try {
      owner = lc((await retry(() => client.readContract({ address: npm, abi: NPM_ABI, functionName: "ownerOf", args: [tokenId], blockNumber }))) as string);
    } catch (e) {
      // Not minted yet or burned (a revert), or no manager yet: no position at this block. Anything else failed.
      if (!isRevert(e) && !isNoCode(e)) failed.push(id);
      return [id, null];
    }
    try {
      const p = (await retry(() => client.readContract({ address: npm, abi: NPM_ABI, functionName: "positions", args: [tokenId], blockNumber }))) as readonly [
        bigint, string, string, string, number, number, number, bigint, bigint, bigint, bigint, bigint,
      ];
      const [, , token0, token1, fee, tickLower, tickUpper, liquidity, , , owed0, owed1] = p;
      const pool = (await retry(() => client.readContract({ address: UNISWAP_V3.factory as `0x${string}`, abi: NPM_ABI, functionName: "getPool", args: [token0 as `0x${string}`, token1 as `0x${string}`, fee], blockNumber }))) as string;
      const s0 = (await retry(() => client.readContract({ address: pool as `0x${string}`, abi: NPM_ABI, functionName: "slot0", blockNumber }))) as readonly [bigint, number, number, number, number, number, boolean];
      const { amount0, amount1 } = amountsForLiquidity(s0[0], Number(tickLower), Number(tickUpper), liquidity);
      // A static collect from the owner returns everything collectible, fees accrued since the last touch included.
      let collectible: readonly [bigint, bigint] | null = null;
      try {
        collectible = (await retry(() => client.readContract({
          address: npm,
          abi: NPM_ABI,
          functionName: "collect",
          args: [{ tokenId, recipient: owner as `0x${string}`, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }],
          account: owner as `0x${string}`,
          blockNumber,
        } as never))) as readonly [bigint, bigint];
      } catch {
        collectible = null;
      }
      return [
        id,
        {
          owner,
          token0: lc(token0),
          token1: lc(token1),
          fee: Number(fee),
          tickLower: Number(tickLower),
          tickUpper: Number(tickUpper),
          liquidity,
          tick: Number(s0[1]),
          amount0,
          amount1,
          collectible0: collectible ? collectible[0] : null,
          collectible1: collectible ? collectible[1] : null,
          tokensOwed0: owed0,
          tokensOwed1: owed1,
          feeSource: collectible ? "static_collect" : "tokens_owed",
        },
      ];
    } catch {
      failed.push(id);
      return [id, null];
    }
  });
  return { facts: Object.fromEntries(entries), failed };
}
