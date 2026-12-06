import { createPublicClient, erc20Abi, http, type PublicClient } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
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
