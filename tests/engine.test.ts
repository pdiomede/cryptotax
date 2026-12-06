import { describe, expect, it } from "vitest";
import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { D } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport } from "@/lib/engine/compute";
import { LotBook } from "@/lib/engine/lots";
import { normalize } from "@/lib/engine/normalize";
import type { StakingRates } from "@/lib/engine/staking";
import type { CounterpartyType } from "@/lib/types";
import type { AssetInfo, RawWalletData, Scope } from "@/lib/types";
import { END_TS, EOA, GAS_TXS, PEPE, START_TS, STETH, USDC, W, coreAssets, extendedAssets, prices, sampleWallet, walletWithPepeSwap } from "./fixtures";

const E18 = BigInt(10) ** BigInt(18);
/** Cents, as displayed: the report keeps full precision. */
const c = (v: string | null | undefined) => new D(v ?? "NaN").toFixed(2);
const cpType = (a: string): CounterpartyType => (a === EOA ? "eoa" : "contract");

function build(
  closingOverride?: Partial<Record<string, bigint>>,
  opts: { scope?: Scope; assets?: Map<string, AssetInfo>; raw?: RawWalletData; openingExtra?: Record<string, bigint>; stakingRates?: Map<string, StakingRates> } = {},
) {
  const assets = opts.assets ?? coreAssets();
  const n = normalize(W, opts.raw ?? sampleWallet());
  const universe = new Set(assets.keys());
  const symbolOf = (k: string) => assets.get(k)?.symbol ?? n.tokens.get(k)?.symbol ?? "?";
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf, counterpartyType: cpType });
  const unpriced = new Map([...n.tokens].filter(([k]) => !universe.has(k)));
  const gas = BigInt(GAS_TXS) * BigInt(10) ** BigInt(15);
  const closing: Record<string, bigint> = {
    [ETH_KEY]: BigInt(10) * E18 + E18 - BigInt(2) * E18 + E18 / BigInt(2) - E18 - gas,
    [USDC]: BigInt(7100) * BigInt(1_000_000),
    [WETH_ADDRESS]: E18 / BigInt(2),
    ...closingOverride,
  };
  const report = computeReport({
    scope: opts.scope ?? "core",
    meta: { version: "test", generatedAt: "", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "", endDate: "", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
    assets,
    unpricedTokens: unpriced,
    groups,
    opening: { [ETH_KEY]: BigInt(10) * E18, [USDC]: BigInt(1000) * BigInt(1_000_000), ...opts.openingExtra },
    closing: closing as Record<string, bigint>,
    prices,
    counterpartyType: cpType,
    stakingRates: opts.stakingRates,
  });
  return { n, groups, report };
}

describe("normalize", () => {
  it("synthesizes WETH movements for deposit and withdraw calls", () => {
    const { n } = build();
    const weth = n.movements.filter((m) => m.asset === WETH_ADDRESS && m.source === "weth");
    expect(weth.map((m) => m.delta)).toEqual([BigInt(2) * E18, -E18 / BigInt(2)]);
  });

  it("does not double count a WETH deposit that already has a Transfer row", () => {
    const raw = sampleWallet();
    raw.tokenTransfers.push({ ...raw.tokenTransfers[0], hash: "0xwrap", contractAddress: WETH_ADDRESS, from: "0x0000000000000000000000000000000000000000", to: W, value: (BigInt(2) * E18).toString(), tokenSymbol: "WETH", tokenDecimal: "18" });
    const n = normalize(W, raw);
    const wrapWeth = n.movements.filter((m) => m.hash === "0xwrap" && m.asset === WETH_ADDRESS);
    expect(wrapWeth).toHaveLength(1);
  });

  it("charges gas only for transactions the wallet sent, failed ones included", () => {
    const { n } = build();
    const paid = [...n.txMeta.values()].filter((t) => t.gasWei > BigInt(0));
    expect(paid).toHaveLength(GAS_TXS);
  });
});

describe("classify", () => {
  it("gives each transaction the expected category", () => {
    const { groups } = build();
    const byHash = Object.fromEntries(groups.map((g) => [g.hash, g.category]));
    expect(byHash).toEqual({
      "0xdeposit": "TRANSFER_IN",
      "0xswap": "SWAP",
      "0xwrap": "WRAP",
      "0xcow": "SWAP",
      "0xunwrap": "UNWRAP",
      "0xsend": "TRANSFER_OUT",
      "0xfailed": "FAILED",
      "0xapprove": "CONTRACT_CALL",
      "0xspam": "UNPRICED_ONLY",
    });
  });

  it("labels router and solver-settled swaps", () => {
    const { groups } = build();
    expect(groups.find((g) => g.hash === "0xswap")!.venue).toBe("Uniswap Universal Router");
    expect(groups.find((g) => g.hash === "0xcow")!.venue).toBe("CoW Protocol");
  });

  it("classifies a transaction sent to the wallet itself as a self transfer", () => {
    const raw = sampleWallet();
    raw.txs.push({ ...raw.txs[3], hash: "0xself", to: W, blockNumber: "111", transactionIndex: "99" });
    const n = normalize(W, raw);
    const groups = groupAndClassify(n, { wallet: W, universe: new Set(coreAssets().keys()), symbolOf: () => "X", counterpartyType: cpType });
    const self = groups.find((g) => g.hash === "0xself")!;
    expect(self.category).toBe("SELF");
    expect(self.gasWei).toBeGreaterThan(BigInt(0));
  });

  it("sends a one-way outflow to a contract to review", () => {
    const raw = sampleWallet();
    const n = normalize(W, raw);
    const groups = groupAndClassify(n, {
      wallet: W,
      universe: new Set(coreAssets().keys()),
      symbolOf: () => "X",
      counterpartyType: () => "contract",
    });
    expect(groups.find((g) => g.hash === "0xsend")!.category).toBe("OUTFLOW_CONTRACT");
  });
});

describe("lots", () => {
  it("consumes FIFO and reports a shortfall at zero basis", () => {
    const book = new LotBook();
    book.add("A", new D(1), new D(100), 1);
    book.add("A", new D(1), new D(200), 2);
    const c = book.consume("A", new D("1.5"));
    expect(c.basis.toString()).toBe("200");
    expect(c.shortfall.toString()).toBe("0");
    const c2 = book.consume("A", new D(1));
    expect(c2.basis.toString()).toBe("100");
    expect(c2.shortfall.toString()).toBe("0.5");
  });
});

describe("computeReport", () => {
  it("reconciles every core asset to the on-chain closing balance", () => {
    const { report } = build();
    expect(report.summary.reconciled).toBe(true);
    for (const r of report.rollforward) expect(r.difference).toBe("0");
    const eth = report.rollforward.find((r) => r.symbol === "ETH")!;
    expect(eth.swapIn).toBe("1");
    expect(eth.wrapNet).toBe("-1.5");
    expect(eth.transfersOut).toBe("-1");
    expect(eth.gas).toBe("-0.006");
    expect(eth.onchainClosing).toBe("8.494");
  });

  it("computes FIFO realized P&L with wrap lots carried over", () => {
    const { report } = build();
    const cow = report.swaps.find((s) => s.hash === "0xcow")!;
    expect(c(cow.valueUsd)).toBe("3100.00");
    expect(c(cow.costBasisUsd)).toBe("2000.00");
    expect(c(cow.realizedUsd)).toBe("1100.00");
    expect(c(report.summary.realizedUsd)).toBe("1100.00");
  });

  it("keeps external flows out of the investment result", () => {
    const { report } = build();
    const s = report.summary;
    expect(c(s.openingUsd)).toBe("21000.00");
    expect(c(s.closingUsd)).toBe("29585.00");
    expect(c(s.netExternalUsd)).toBe("3000.00");
    expect(c(s.periodChangeUsd)).toBe("5585.00");
    expect(c(s.unrealizedUsd)).toBe("4497.00");
    expect(c(s.gasUsd)).toBe("12.00");
  });

  it("closes the value bridge exactly", () => {
    const { report } = build();
    const lines = report.bridge.filter((b) => b.kind === "start" || b.kind === "delta");
    const total = lines.reduce((acc, b) => acc.add(new D(b.usd)), new D(0));
    expect(total.toFixed()).toBe(new D(report.summary.closingUsd).toFixed());
    expect(c(report.bridge.find((b) => b.key === "gap")!.usd)).toBe("0.00");
  });

  it("surfaces a missing flow as an unreconciled difference", () => {
    const { report } = build({ [USDC]: BigInt(7150) * BigInt(1_000_000) });
    expect(report.summary.reconciled).toBe(false);
    expect(report.rollforward.find((r) => r.symbol === "USDC")!.difference).toBe("50");
    expect(c(report.bridge.find((b) => b.key === "gap")!.usd)).toBe("50.00");
    const total = report.bridge
      .filter((b) => b.kind === "start" || b.kind === "delta")
      .reduce((acc, b) => acc.add(new D(b.usd)), new D(0));
    expect(total.toFixed()).toBe(new D(report.summary.closingUsd).toFixed());
  });

  it("lists unpriced tokens separately and counts failed transactions", () => {
    const { report } = build();
    expect(report.unpricedTokens.map((t) => t.symbol)).toEqual(["SCAM"]);
    expect(report.gas.failed).toHaveLength(1);
    expect(report.gas.totalEth).toBe("0.006");
  });
});

describe("scope", () => {
  const sumBridge = (r: ReturnType<typeof build>["report"]) =>
    r.bridge.filter((b) => b.kind === "start" || b.kind === "delta").reduce((acc, b) => acc.add(new D(b.usd)), new D(0)).toFixed(2);
  const closing = { [USDC]: BigInt(6600) * BigInt(1_000_000), [PEPE]: BigInt(1_000_000) * E18 };

  it("core scope moves value out of scope on a swap into a non-core token", () => {
    const { report } = build(closing, { scope: "core", assets: extendedAssets(), raw: walletWithPepeSwap() });
    expect(report.rollforward.map((r) => r.symbol)).not.toContain("PEPE");
    expect(c(report.summary.scopeSwapsUsd)).toBe("-500.00");
    expect(c(report.summary.periodChangeUsd)).toBe("5585.00");
    expect(report.summary.reconciled).toBe(true);
    expect(sumBridge(report)).toBe(c(report.summary.closingUsd));
    const pepe = report.swaps.find((s) => s.hash === "0xpepe")!;
    expect(c(pepe.realizedUsd)).toBe("0.00");
    expect(report.otherTokens.find((t) => t.symbol === "PEPE")!.inScope).toBe(false);
  });

  it("all scope keeps the token in totals and its price change in P&L", () => {
    const { report } = build(closing, { scope: "all", assets: extendedAssets(), raw: walletWithPepeSwap() });
    expect(report.rollforward.map((r) => r.symbol)).toContain("PEPE");
    expect(c(report.summary.scopeSwapsUsd)).toBe("0.00");
    expect(c(report.summary.periodChangeUsd)).toBe("5685.00");
    expect(report.bridge.find((b) => b.key === "scopeSwaps")).toBeUndefined();
    expect(sumBridge(report)).toBe(c(report.summary.closingUsd));
  });

  it("keeps swaps with no asset in scope out of the swap volume", () => {
    const raw = walletWithPepeSwap();
    const t = raw.tokenTransfers[raw.tokenTransfers.length - 1];
    raw.tokenTransfers.push(
      { ...t, hash: "0xmeme", blockNumber: "112", from: W, to: "0x9999999999999999999999999999999999999999", value: (BigInt(500_000) * E18).toString() },
      { ...t, hash: "0xmeme", blockNumber: "112", from: "0x9999999999999999999999999999999999999999", to: W, contractAddress: STETH, tokenSymbol: "stETH", value: (E18 / BigInt(10)).toString() },
    );
    const { report } = build({ [PEPE]: BigInt(500_000) * E18, [STETH]: E18 / BigInt(10) }, { assets: extendedAssets(), raw });
    const meme = report.swaps.find((x) => x.hash === "0xmeme")!;
    expect(meme.flags.join(" ")).toContain("not in totals");
    const inScopeVolume = report.swaps.filter((x) => x.hash !== "0xmeme").reduce((a, x) => a + Number(x.valueUsd), 0);
    expect(Number(report.summary.swapVolumeUsd)).toBeCloseTo(inScopeVolume, 2);
  });

  // 0.8 shares at 1.25 ETH per share = 1 stETH; the rate rises to 1.2625, so 1.01 stETH.
  const shares = (E18 * BigInt(8)) / BigInt(10);
  const stethRates = (): Map<string, StakingRates> =>
    new Map([[STETH, { opening: { rate: "1.25", shares }, closing: { rate: "1.2625", shares }, failed: { opening: false, closing: false } }]]);

  it("explains stETH growth as a rebase when the share reads support it", () => {
    const { report } = build(
      { [STETH]: (E18 * BigInt(101)) / BigInt(100) },
      { scope: "all", assets: extendedAssets(), openingExtra: { [STETH]: E18 }, stakingRates: stethRates() },
    );
    expect(report.ledger.find((l) => l.movementType === "rebase")!.categoryLabel).toBe("Rebase (evidence: shares unchanged)");
    const steth = report.rollforward.find((r) => r.symbol === "stETH")!;
    expect(steth.rebase).toBe("0.01");
    expect(steth.difference).toBe("0");
    expect(report.summary.reconciled).toBe(true);
    expect(c(report.bridge.find((b) => b.key === "rebase")!.usd)).toBe("25.00");
    expect(c(report.bridge.find((b) => b.key === "gap")!.usd)).toBe("0.00");
    expect(report.review.some((r) => r.categoryLabel === "Rebase")).toBe(true);
    expect(sumBridge(report)).toBe(c(report.summary.closingUsd));
  });

  it("keeps stETH growth unexplained when the share reads do not support it", () => {
    const rates = stethRates();
    rates.set(STETH, { ...rates.get(STETH)!, closing: { rate: "1.25", shares } }); // rate unchanged
    const { report } = build(
      { [STETH]: (E18 * BigInt(101)) / BigInt(100) },
      { scope: "all", assets: extendedAssets(), openingExtra: { [STETH]: E18 }, stakingRates: rates },
    );
    const steth = report.rollforward.find((r) => r.symbol === "stETH")!;
    expect(steth.rebase).toBe("0");
    expect(steth.difference).toBe("0.01");
    expect(report.summary.reconciled).toBe(false);
    expect(report.review.find((r) => r.categoryLabel === "Unreconciled difference")!.classificationStatus).toBe("needs_review");
    expect(sumBridge(report)).toBe(c(report.summary.closingUsd));
  });
});
