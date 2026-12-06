import { ContractFunctionExecutionError, ContractFunctionRevertedError, ContractFunctionZeroDataError, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { MORPHO } from "@/lib/config/positions";
import { CORE_ASSETS } from "@/lib/config/tokens";
import { Etherscan, FIRST_BLOCK_TS } from "@/lib/providers/etherscan";
import { morphoVaults, tokenMeta, uniswapReadsAt } from "@/lib/providers/positions";
import { balancesAt } from "@/lib/providers/rpc";

describe("Etherscan client", () => {
  it("maps times before block 1 (the first day of mainnet) to the genesis block without a request", async () => {
    const es = new Etherscan("unused");
    expect(await es.blockAtOrBefore(Date.parse("2015-07-30T00:00:00Z") / 1000, false)).toBe(0);
    expect(FIRST_BLOCK_TS).toBe(Date.parse("2015-07-30T15:26:28Z") / 1000);
  });

  it("keeps rate limiting when ETHERSCAN_RPS is invalid", () => {
    const interval = (rps: number) => (new Etherscan("unused", 1, rps) as unknown as { interval: number }).interval;
    expect(interval(Number("abc"))).toBe(interval(3));
    expect(interval(0)).toBe(interval(3));
    expect(interval(10)).toBeLessThan(interval(3));
  });
});

describe("balancesAt", () => {
  const W = "0x1111111111111111111111111111111111111111" as const;
  const usdc = CORE_ASSETS.find((a) => a.symbol === "USDC")!;
  const eurc = CORE_ASSETS.find((a) => a.symbol === "EURC")!;
  const client = (opts: { codeFor: string[] }) => ({
    getBalance: async () => BigInt(5),
    readContract: async () => {
      throw new Error("node error");
    },
    getCode: async ({ address }: { address: string }) => (opts.codeFor.includes(address) ? ("0x6080" as `0x${string}`) : undefined),
  });

  it("reads 0 without a warning for a token that did not exist yet", async () => {
    const r = await balancesAt(client({ codeFor: [] }) as never, W, [eurc], 100);
    expect(r.balances[eurc.key]).toBe(BigInt(0));
    expect(r.unread).toEqual([]);
  });

  it("reports a failed read of an existing token instead of a silent 0", async () => {
    const r = await balancesAt(client({ codeFor: [usdc.address!] }) as never, W, [usdc], 100);
    expect(r.unread).toEqual([usdc.key]);
  });
});

// ---------- DeFi fix: position reads ----------

describe("DeFi position reads", () => {
  const VAULT = "0xbee0000000000000000000000000000000000001";
  const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
  const ABI = parseAbi(["function isMetaMorpho(address) view returns (bool)"]);
  /** The error viem raises for a call to an address with no code (a factory not deployed yet at the block). */
  const noCode = (functionName: string) => new ContractFunctionExecutionError(new ContractFunctionZeroDataError({ functionName }), { abi: ABI, functionName: "isMetaMorpho", args: [VAULT] });
  const reverted = (functionName: string) =>
    new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi: ABI, functionName, message: "ERC721: owner query for nonexistent token" }), { abi: ABI, functionName: "isMetaMorpho", args: [VAULT] });
  type Call = { address: string; functionName: string; blockNumber?: bigint };
  const fake = (answer: (c: Call) => unknown) => ({
    readContract: async (c: Call) => {
      const v = answer(c);
      if (v instanceof Error) throw v;
      return v;
    },
    getBlock: async () => ({ timestamp: BigInt(1_700_000_000) }),
  });

  it("finds a MetaMorpho v1.0 vault at a block before the v1.1 and Vault V2 factories existed", async () => {
    const client = fake(({ address, functionName }) => {
      if (address === MORPHO.metaMorphoFactories[0]) return true;
      if (address === MORPHO.metaMorphoFactories[1] || address === MORPHO.vaultV2Factory) return noCode(functionName);
      if (functionName === "asset") return USDC;
      if (functionName === "decimals") return 6;
      throw new Error(`unexpected ${functionName}`);
    });
    const r = await morphoVaults(client as never, [VAULT], 21_000_000);
    expect(r.failed).toBe(0);
    expect(r.vaults.map((v) => [v.key, v.source, v.assetDecimals])).toEqual([[VAULT, "MetaMorpho v1.0", 6]]);
  });

  it("counts a failed Vault V2 factory read as a failed check, never as not a vault", async () => {
    const client = fake(({ address, functionName }) => {
      if (address === MORPHO.vaultV2Factory) return new Error("HTTP request failed. Status: 429");
      if (functionName === "isMetaMorpho") return false;
      throw new Error(`unexpected ${functionName}`);
    });
    const r = await morphoVaults(client as never, [VAULT], 23_500_000);
    expect(r.vaults).toEqual([]);
    expect(r.failed).toBe(1);
  }, 10_000);

  it("reports a failed ownerOf read of a Uniswap v3 position, and reads a burned NFT as no position", async () => {
    const transient = await uniswapReadsAt(fake(({ functionName }) => (functionName === "ownerOf" ? new Error("HTTP request failed. Status: 503") : null)) as never, ["7"], 100);
    expect(transient.facts["7"]).toBeNull();
    expect(transient.failed).toEqual(["7"]);
    const burned = await uniswapReadsAt(fake(({ functionName }) => (functionName === "ownerOf" ? reverted("ownerOf") : null)) as never, ["7"], 100);
    expect(burned.facts["7"]).toBeNull();
    expect(burned.failed).toEqual([]);
  }, 10_000);

  it("retries a token metadata read like every other position read", async () => {
    let calls = 0;
    const client = fake(({ functionName }) => {
      if (functionName === "decimals") return ++calls === 1 ? new Error("HTTP request failed. Status: 429") : 6;
      return "USDC";
    });
    expect(await tokenMeta(client as never, USDC)).toEqual({ decimals: 6, symbol: "USDC" });
  });
});
