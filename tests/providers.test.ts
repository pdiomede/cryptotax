import { describe, expect, it } from "vitest";
import { CORE_ASSETS } from "@/lib/config/tokens";
import { Etherscan, FIRST_BLOCK_TS } from "@/lib/providers/etherscan";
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
