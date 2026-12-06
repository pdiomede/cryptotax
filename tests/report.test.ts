// The whole report pipeline (lib/engine/report.ts) with mocked providers: no network, no API keys.
// Covers what only the assembly step decides: failed balance reads and counterparty types.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STETH, SUSDE, ZERO_ADDRESS } from "@/lib/config/staking";
import type { EsNormalTx, EsTokenTx } from "@/lib/types";

const W = "0x1111111111111111111111111111111111111111";
const E18 = BigInt(10) ** BigInt(18);
const START = 1_700_000_000;
const tsOf = (block: number) => String(START + (block - 100) * 12);

/** What the mocked chain and Etherscan return; reset before each test. */
const S = {
  failStethAt: null as number | null,
  txs: [] as EsNormalTx[],
  tokentx: [] as EsTokenTx[],
  balances: {} as Record<string, Record<number, bigint>>,
};

vi.mock("@/lib/env", () => ({ env: () => undefined, requireEnv: () => "test" }));
vi.mock("@/lib/providers/cache", () => ({ cacheGet: async () => undefined, cacheSet: async () => {} }));
vi.mock("@/lib/providers/ecb", async (orig) => ({ ...(await orig<object>()), loadEcbRates: async () => null }));
vi.mock("@/lib/providers/llama", async (orig) => ({
  ...(await orig<object>()),
  // Dollar tokens at 1, everything else at 2,000.
  fetchPrices: async (req: Map<string, Set<number>>) =>
    new Map([...req].map(([id, set]) => [id, new Map([...set].map((t) => [t, { ts: t, price: /0x4c9edd5852cd905f086c759e8383e09bff1e68b3|0x9d39a5de30e57443bff2a8307a4256c8797a3497|usd|dai|0xa0b8|0xdac1|0x6b17|0xdc03/i.test(id) ? 1 : 2000, confidence: 0.99 }]))])),
}));
vi.mock("@/lib/engine/positionsReport", async (orig) => ({
  ...(await orig<object>()),
  findPositions: async () => ({ entries: [], movements: [], collects: new Map(), opening: {}, closing: {}, rates: new Map(), status: new Map(), coverage: [], aaveUnavailable: false }),
}));
vi.mock("@/lib/providers/etherscan", async (orig) => ({
  ...(await orig<object>()),
  Etherscan: class {
    async blockAtOrBefore(ts: number) {
      return ts < START + 1000 ? 100 : 200;
    }
    async txlist() {
      return S.txs;
    }
    async txlistInternal() {
      return [];
    }
    async tokentx() {
      return S.tokentx;
    }
    async beaconWithdrawals() {
      return [];
    }
    async tokentxHistory() {
      return { rows: [], complete: true, error: null };
    }
    async firstActivityTs() {
      return null;
    }
  },
}));
const client = {
  getBlock: async () => ({ hash: "0xabc" }),
  getBalance: async ({ blockNumber }: { blockNumber: bigint }) => (Number(blockNumber) === 100 ? BigInt(3) * E18 : BigInt(2) * E18),
  // Like the chain: no code at the zero address or at a wallet.
  getCode: async ({ address }: { address: string }) => (address.toLowerCase() === ZERO_ADDRESS || address.toLowerCase() === W ? "0x" : "0x6080"),
  getTransactionReceipt: async () => null,
  readContract: async ({ address, functionName, blockNumber }: { address: string; functionName: string; blockNumber: bigint }) => {
    const block = Number(blockNumber);
    const a = address.toLowerCase();
    if (functionName === "balanceOf") {
      if (a === STETH && block === S.failStethAt) throw new Error("node error");
      return S.balances[a]?.[block] ?? BigInt(0);
    }
    if (functionName === "sharesOf") return (E18 * BigInt(8)) / BigInt(10);
    if (functionName === "getPooledEthByShares") return BigInt(125) * BigInt(10) ** BigInt(25);
    if (functionName === "convertToAssets") return (BigInt(12) * BigInt(10) ** BigInt(26)) / BigInt(1);
    return BigInt(0);
  },
};
vi.mock("@/lib/providers/rpc", async (orig) => ({ ...(await orig<object>()), makeRpcClient: () => client }));

const { generateReport } = await import("@/lib/engine/report");

function tok(block: number, hash: string, contract: string, from: string, to: string, value: bigint, symbol: string): EsTokenTx {
  return { blockNumber: String(block), timeStamp: tsOf(block), hash, from, to, value: value.toString(), contractAddress: contract, tokenName: symbol, tokenSymbol: symbol, tokenDecimal: "18", transactionIndex: "0" };
}
function tx(block: number, hash: string, to: string, value: bigint): EsNormalTx {
  return { blockNumber: String(block), timeStamp: tsOf(block), hash, transactionIndex: "0", from: W, to, value: value.toString(), gasPrice: "0", gasUsed: "0", isError: "0", input: "0x", methodId: "0x" };
}
const run = () => generateReport({ address: W, startDate: "2023-11-14", endDate: "2023-11-15", scope: "all" });

beforeEach(() => {
  S.failStethAt = null;
  S.txs = [];
  S.tokentx = [];
  S.balances = {};
});

describe("report assembly with mocked providers", () => {
  it("keeps a staking token whose balance read failed: listed, its stake linked, never excluded as unsupported", async () => {
    // 1 stETH at the start, a Lido stake of 1 ETH in the period; the closing balanceOf fails.
    S.balances[STETH] = { 100: E18, 200: BigInt(2) * E18 };
    S.failStethAt = 200;
    S.txs = [tx(150, "0xlido", STETH, E18)];
    S.tokentx = [tok(150, "0xlido", STETH, ZERO_ADDRESS, W, E18 - BigInt(1), "stETH")];
    const r = await run();
    expect(r.unpricedTokens.some((t) => t.asset === STETH)).toBe(false);
    expect(r.staking.map((x) => x.asset)).toEqual([STETH]);
    expect(r.conversions).toHaveLength(1);
    expect(r.transfers).toHaveLength(0);
    expect(r.coverage.find((c) => c.key === "conversion_rates")!.status).not.toBe("skipped");
    const balances = r.coverage.find((c) => c.key === "balances")!;
    expect(balances.status).toBe("partial");
    expect(balances.messages.some((m) => m.startsWith("stETH:"))).toBe(true);
  });

  it("books an sUSDe cooldown (shares burned to 0x0) as a contract flow, never a transfer to a wallet", async () => {
    S.balances[SUSDE] = { 100: BigInt(100) * E18, 200: BigInt(0) };
    S.txs = [tx(150, "0xcooldown", SUSDE, BigInt(0))];
    S.tokentx = [tok(150, "0xcooldown", SUSDE, W, ZERO_ADDRESS, BigInt(100) * E18, "sUSDe")];
    const r = await run();
    const row = r.ledger.find((l) => l.hash === "0xcooldown" && l.asset === SUSDE)!;
    expect(row.category).toBe("OUTFLOW_CONTRACT");
    // Listed with the provisional contract flows, never as a transfer to one of the user's wallets.
    expect(r.transfers.map((t) => t.category)).toEqual(["OUTFLOW_CONTRACT"]);
  });
});
