import { createPublicClient, erc20Abi, http, parseAbi, type PublicClient } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import type { StakingAsset } from "@/lib/config/staking";
import type { AssetInfo, CounterpartyType } from "@/lib/types";

export function makeRpcClient(url: string): PublicClient {
  return createPublicClient({
    chain: mainnet,
    transport: http(url, { batch: { batchSize: 20, wait: 10 }, retryCount: 5, retryDelay: 400 }),
  }) as PublicClient;
}

async function inChunks<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  }
  return out;
}

export interface BalanceRead {
  balances: Record<string, bigint>;
  /** Asset keys whose balance could not be read (counted as 0, the caller must warn). */
  unread: string[];
}

/**
 * Exact balances at a block from an archive node. A token that did not exist
 * yet at that block (no code) reads as 0. Any other failure is reported in
 * `unread`, so a node error never turns into a silent zero balance.
 */
export async function balancesAt(
  client: Pick<PublicClient, "getBalance" | "readContract" | "getCode">,
  wallet: `0x${string}`,
  assets: AssetInfo[],
  block: number,
): Promise<BalanceRead> {
  const blockNumber = BigInt(block);
  const unread: string[] = [];
  const entries = await inChunks(assets, 10, async (a): Promise<[string, bigint]> => {
    if (!a.address) {
      return [a.key, await client.getBalance({ address: wallet, blockNumber })];
    }
    try {
      const bal = await client.readContract({
        address: a.address as `0x${string}`,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [wallet],
        blockNumber,
      });
      return [a.key, bal];
    } catch {
      // No code at that block: the token did not exist yet, so the balance really is 0.
      const code = await client.getCode({ address: a.address as `0x${string}`, blockNumber }).then(
        (c) => c ?? "0x",
        () => null,
      );
      if (code !== "0x") unread.push(a.key);
      return [a.key, BigInt(0)];
    }
  });
  return { balances: Object.fromEntries(entries), unread };
}

/** One block's conversion facts for a staking or savings token. */
export interface RateFact {
  /** Underlying per token (rate tokens) or per share (stETH, eETH), as a decimal string. */
  rate: string;
  /** stETH and eETH: the wallet's share count (raw, 18 decimals). Null for rate tokens. */
  shares: bigint | null;
}

export interface RateRead {
  /** Null value: the contract did not exist yet at that block (nothing to read). */
  facts: Record<string, RateFact | null>;
  /** Keys whose rate or shares could not be read: a coverage gap, never a silent value. */
  failed: string[];
}

const RATE_ABI = parseAbi([
  "function scaledBalanceOf(address) view returns (uint256)",
  "function getReserveNormalizedIncome(address) view returns (uint256)",
  "function getReserveNormalizedVariableDebt(address) view returns (uint256)",
  "function sharesOf(address) view returns (uint256)",
  "function shares(address) view returns (uint256)",
  "function getPooledEthByShares(uint256) view returns (uint256)",
  "function amountForShare(uint256) view returns (uint256)",
  "function stEthPerToken() view returns (uint256)",
  "function getExchangeRate() view returns (uint256)",
  "function getRate() view returns (uint256)",
  "function convertToAssets(uint256) view returns (uint256)",
]);
/** Rates read with 27 decimals where the method takes an amount, so share math keeps sub-wei precision. */
const SCALE_27 = BigInt(10) ** BigInt(27);
const SCALE_18 = BigInt(10) ** BigInt(18);

function ratio(raw: bigint, scale: bigint): string {
  return ratioDigits(raw, scale === SCALE_27 ? 27 : 18);
}

/** raw / 10^digits as an exact decimal string. */
export function ratioDigits(raw: bigint, digits: number): string {
  if (digits <= 0) return (raw * BigInt(10) ** BigInt(-digits)).toString();
  const s = raw.toString().padStart(digits + 1, "0");
  const int = s.slice(0, -digits);
  const frac = s.slice(-digits).replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

/**
 * Conversion rate (and the wallet's shares for stETH and eETH) at a block, from the
 * archive node. A contract with no code at that block reads as null (not deployed yet);
 * any other failure is listed in `failed`, so a node error never becomes a rate.
 */
export async function stakingReadsAt(
  client: Pick<PublicClient, "readContract" | "getCode">,
  wallet: `0x${string}`,
  assets: StakingAsset[],
  block: number,
): Promise<RateRead> {
  const blockNumber = BigInt(block);
  const failed: string[] = [];
  const call = (address: string, functionName: string, args: unknown[] = []) =>
    client.readContract({ address: address as `0x${string}`, abi: RATE_ABI, functionName, args, blockNumber } as never) as Promise<bigint>;
  const entries = await inChunks(assets, 7, async (s): Promise<[string, RateFact | null]> => {
    try {
      if (s.read.kind === "computed") return [s.key, null];
      if (s.read.kind === "shares") {
        const [shares, perShare] = await Promise.all([call(s.key, s.read.sharesFn, [wallet]), call(s.read.rateContract, s.read.rateFn, [SCALE_27])]);
        return [s.key, { rate: ratio(perShare, SCALE_27), shares }];
      }
      if (s.read.kind === "aave") {
        // Balance = scaled balance x the reserve's normalized index (a ray, 27 decimals).
        const [shares, index] = await Promise.all([call(s.key, "scaledBalanceOf", [wallet]), call(s.read.pool, s.read.indexFn, [s.underlying])]);
        return [s.key, { rate: ratio(index, SCALE_27), shares }];
      }
      if (s.read.rateFn === "convertToAssets") {
        // Underlying per share in display units: convertToAssets(1e9 shares) / 1e9 underlying units.
        const sd = s.decimals ?? 18;
        const ud = s.underlyingDecimals ?? 18;
        const raw = await call(s.key, "convertToAssets", [BigInt(10) ** BigInt(sd + 9)]);
        return [s.key, { rate: ratioDigits(raw, ud + 9), shares: null }];
      }
      const raw = await call(s.key, s.read.rateFn);
      return [s.key, { rate: ratio(raw, SCALE_18), shares: null }];
    } catch {
      const code = await client.getCode({ address: s.key as `0x${string}`, blockNumber }).then(
        (c) => c ?? "0x",
        () => null,
      );
      if (code === "0x") return [s.key, null];
      failed.push(s.key);
      return [s.key, null];
    }
  });
  return { facts: Object.fromEntries(entries), failed };
}

/**
 * EOA vs contract for each address. EIP-7702 delegated accounts (code starting
 * with 0xef0100) are still externally owned, so they count as EOA.
 */
export async function counterpartyTypes(
  client: PublicClient,
  addresses: string[],
): Promise<Record<string, CounterpartyType>> {
  const entries = await inChunks(addresses, 10, async (addr): Promise<[string, CounterpartyType]> => {
    try {
      const code = await client.getCode({ address: addr as `0x${string}` });
      if (!code || code === "0x" || code.toLowerCase().startsWith("0xef0100")) return [addr, "eoa"];
      return [addr, "contract"];
    } catch {
      return [addr, "unknown"];
    }
  });
  return Object.fromEntries(entries);
}

export async function resolveEns(client: PublicClient, name: string): Promise<string | null> {
  try {
    return (await client.getEnsAddress({ name: normalize(name) })) ?? null;
  } catch {
    return null;
  }
}

export async function latestBlock(client: PublicClient): Promise<number> {
  return Number(await client.getBlockNumber());
}
