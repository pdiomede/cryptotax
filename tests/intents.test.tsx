import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, parseAbi, toHex, type Hex } from "viem";
import { INTENTS } from "@/lib/config/positions";
import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { D } from "@/lib/decimal";
import { groupAndClassify } from "@/lib/engine/classify";
import { computeReport } from "@/lib/engine/compute";
import { applyIntents, COW_DOMAIN_SEPARATOR, cowOrderUid, intentCandidates, readReceipts, type CowOrder, type LopKinds, type ReceiptLog, type Receipts } from "@/lib/engine/intents";
import { normalize } from "@/lib/engine/normalize";
import { lopOrderHash, ORDER_FILLED, walletOrderKind } from "@/lib/engine/oneinch";
import { FLAG } from "@/lib/labels";
import type { CounterpartyType, EsInternalTx, EsNormalTx, EsTokenTx, RawWalletData } from "@/lib/types";
import { END_TS, EOA, START_TS, USDC, W, coreAssets, prices } from "./fixtures";

const E18 = BigInt(10) ** BigInt(18);
const ETH_FLOW = INTENTS.cow.ethFlows[1];
const SETTLEMENT = INTENTS.cow.settlement;
const FILLER = "0x6666666666666666666666666666666666666666";
const REACTOR = INTENTS.uniswapx.reactors[0];
const usdc = (x: number) => BigInt(x) * BigInt(1_000_000);
const ts = (block: number) => String(START_TS + (block - 100) * 12);
const cpType = (a: string): CounterpartyType => (a === EOA || a === FILLER ? "eoa" : "contract");

const tx = (block: number, hash: string, to: string, value: bigint, from = W): EsNormalTx => ({
  blockNumber: String(block), timeStamp: ts(block), hash, transactionIndex: "1", from, to, value: value.toString(),
  gasPrice: "20000000000", gasUsed: "50000", isError: "0", txreceipt_status: "1", input: "0x", methodId: "0x",
});
const token = (block: number, hash: string, contract: string, from: string, to: string, value: bigint, symbol: string, decimals: number, txIndex = "0"): EsTokenTx => ({
  blockNumber: String(block), timeStamp: ts(block), hash, from, to, value: value.toString(), contractAddress: contract,
  tokenName: symbol, tokenSymbol: symbol, tokenDecimal: String(decimals), transactionIndex: txIndex,
});
const internal = (block: number, hash: string, from: string, to: string, value: bigint): EsInternalTx => ({ blockNumber: String(block), timeStamp: ts(block), hash, from, to, value: value.toString(), isError: "0" });

const ABI = parseAbi([
  "event OrderPlacement(address indexed sender, (address sellToken, address buyToken, address receiver, uint256 sellAmount, uint256 buyAmount, uint32 validTo, bytes32 appData, uint256 feeAmount, bytes32 kind, bool partiallyFillable, bytes32 sellTokenBalance, bytes32 buyTokenBalance) order, (uint8 scheme, bytes data) signature, bytes data)",
  "event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)",
  "event OrderInvalidation(bytes orderUid)",
]);
const ZERO32 = `0x${"0".repeat(64)}` as Hex;
const order = (sellAmount: bigint, buyAmount: bigint, salt: number): CowOrder => ({
  sellToken: WETH_ADDRESS, buyToken: USDC, receiver: W, sellAmount, buyAmount, validTo: 4294967295,
  appData: `0x${salt.toString(16).padStart(64, "0")}`, feeAmount: BigInt(0), kind: ZERO32, partiallyFillable: false, sellTokenBalance: ZERO32, buyTokenBalance: ZERO32,
});
const placementLog = (o: CowOrder): ReceiptLog => ({
  address: ETH_FLOW,
  topics: encodeEventTopics({ abi: ABI, eventName: "OrderPlacement", args: { sender: W as Hex } }) as string[],
  data: encodeAbiParameters(
    [
      { type: "tuple", components: ["address", "address", "address", "uint256", "uint256", "uint32", "bytes32", "uint256", "bytes32", "bool", "bytes32", "bytes32"].map((t, i) => ({ type: t, name: `f${i}` })) },
      { type: "tuple", components: [{ type: "uint8", name: "scheme" }, { type: "bytes", name: "data" }] },
      { type: "bytes" },
    ],
    [
      { f0: o.sellToken as Hex, f1: o.buyToken as Hex, f2: o.receiver as Hex, f3: o.sellAmount, f4: o.buyAmount, f5: o.validTo, f6: o.appData as Hex, f7: o.feeAmount, f8: o.kind as Hex, f9: o.partiallyFillable, f10: o.sellTokenBalance as Hex, f11: o.buyTokenBalance as Hex },
      { scheme: 0, data: "0x" },
      "0x",
    ],
  ),
});
const tradeLog = (uid: string, sellAmount: bigint, buyAmount: bigint): ReceiptLog => ({
  address: SETTLEMENT,
  topics: encodeEventTopics({ abi: ABI, eventName: "Trade", args: { owner: ETH_FLOW as Hex } }) as string[],
  data: encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }], [WETH_ADDRESS as Hex, USDC as Hex, sellAmount, buyAmount, BigInt(0), uid as Hex]),
});
const invalidationLog = (uid: string): ReceiptLog => ({
  address: ETH_FLOW,
  topics: encodeEventTopics({ abi: ABI, eventName: "OrderInvalidation" }) as string[],
  data: encodeAbiParameters([{ type: "bytes" }], [uid as Hex]),
});

// Opening 10 ETH. A: 1 ETH order, filled by a solver in B for 2,100 USDC. C: 0.5 ETH order,
// cancelled by the owner in D (ETH back). E: 0.2 ETH order still open at the cutoff.
// F: a UniswapX fill (100 USDC for 0.04 WETH) sent by a filler.
const filled = order(E18, usdc(2000), 1);
const cancelled = order(E18 / BigInt(2), usdc(1000), 2);
const open = order(E18 / BigInt(5), usdc(400), 3);
const uidFilled = cowOrderUid(filled, ETH_FLOW);
const uidCancelled = cowOrderUid(cancelled, ETH_FLOW);

function wallet(): RawWalletData {
  return {
    txs: [tx(102, "0xa", ETH_FLOW, E18), tx(106, "0xc", ETH_FLOW, E18 / BigInt(2)), tx(108, "0xd", ETH_FLOW, BigInt(0)), tx(110, "0xe", ETH_FLOW, E18 / BigInt(5))],
    internals: [internal(108, "0xd", ETH_FLOW, W, E18 / BigInt(2))],
    tokenTransfers: [
      token(104, "0xb", USDC, SETTLEMENT, W, usdc(2100), "USDC", 6),
      token(112, "0xf", USDC, W, FILLER, usdc(100), "USDC", 6, "7"),
      token(112, "0xf", WETH_ADDRESS, FILLER, W, E18 / BigInt(25), "WETH", 18, "7"),
    ],
    beacon: [],
  };
}
const receipts = (): Receipts =>
  new Map<string, ReceiptLog[] | null>([
    ["0xa", [placementLog(filled)]],
    ["0xb", [tradeLog(uidFilled, E18, usdc(2100))]],
    ["0xc", [placementLog(cancelled)]],
    ["0xd", [invalidationLog(uidCancelled)]],
    ["0xe", [placementLog(open)]],
    ["0xf", [{ address: REACTOR, topics: [ZERO32], data: "0x" }]],
  ]);

function build(rc: Receipts = receipts(), lopKinds?: LopKinds) {
  const assets = coreAssets();
  const n = normalize(W, wallet());
  const universe = new Set(assets.keys());
  const groups = groupAndClassify(n, { wallet: W, universe, symbolOf: (k) => assets.get(k)?.symbol ?? "?", counterpartyType: cpType });
  const candidates = intentCandidates(groups, W);
  const coverage = applyIntents(groups, rc, W, { lopKinds });
  const gas = BigInt(4) * BigInt(10) ** BigInt(15);
  const report = computeReport({
    scope: "core",
    meta: { version: "test", generatedAt: "", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "", endDate: "", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
    assets,
    unpricedTokens: new Map(),
    groups,
    opening: { [ETH_KEY]: BigInt(10) * E18 },
    closing: { [ETH_KEY]: BigInt(10) * E18 - E18 - E18 / BigInt(5) - gas, [USDC]: usdc(2000), [WETH_ADDRESS]: E18 / BigInt(25) },
    prices,
    counterpartyType: cpType,
    coverage: [coverage],
  });
  return { groups, candidates, coverage, report };
}
const byHash = (groups: ReturnType<typeof build>["groups"], h: string) => groups.find((g) => g.hash === h)!;

describe("intent swaps", () => {
  it("computes the GPv2Settlement mainnet domain separator", () => {
    // Read on-chain from domainSeparator() of 0x9008d19f...ab41.
    expect(COW_DOMAIN_SEPARATOR).toBe("0xc078f884a2676e1345748b1feace7b0abee5d00ecadb6e574dcdd109a63e8943");
    expect(uidFilled.length).toBe(2 + 56 * 2);
    expect(uidFilled.endsWith(`${ETH_FLOW.slice(2)}ffffffff`)).toBe(true);
  });

  it("reads receipts only for placements, solver fills, refunds and unnamed solver swaps", () => {
    const { candidates } = build();
    expect(candidates.sort()).toEqual(["0xa", "0xb", "0xc", "0xd", "0xe", "0xf"]);
  });

  it("links a CoW Swap ETH order across two transactions into one swap", () => {
    const { groups, report } = build();
    expect(byHash(groups, "0xa").category).toBe("ORDER");
    expect(byHash(groups, "0xb").category).toBe("SWAP");
    const swap = report.swaps.find((s) => s.hash === "0xb")!;
    expect(swap.venue).toBe("CoW Swap (ETH order)");
    expect(swap.sold.map((x) => [x.symbol, x.qty])).toEqual([["ETH", "1"]]);
    expect(swap.bought.map((x) => [x.symbol, x.qty])).toEqual([["USDC", "2100"]]);
    // Basis: the opening ETH at 2,000; proceeds 2,100.
    expect(new D(swap.costBasisUsd!).toFixed(2)).toBe("2000.00");
    expect(new D(swap.realizedUsd!).toFixed(2)).toBe("100.00");
    expect(swap.eventIds).toContain("0xa:ETH:out");
    expect(swap.flags).not.toContain(FLAG.solverPaid);
  });

  it("returns a cancelled order's ETH without an external flow", () => {
    const { groups, report } = build();
    expect(byHash(groups, "0xc").category).toBe("ORDER");
    expect(byHash(groups, "0xd").category).toBe("ORDER");
    expect(byHash(groups, "0xd").intent?.kind).toBe("refund");
    expect(report.transfers.some((t) => t.hash === "0xc" || t.hash === "0xd")).toBe(false);
  });

  it("keeps an order still open at the cutoff as a provisional outflow", () => {
    const { groups, report, coverage } = build();
    expect(byHash(groups, "0xe").category).toBe("OUTFLOW_CONTRACT");
    expect(byHash(groups, "0xe").flags).toContain(FLAG.orderOpen);
    expect(report.review.some((q) => q.hash === "0xe" && q.classificationStatus === "provisional")).toBe(true);
    // Only the open order is an external flow: 0.2 ETH at 2,000.
    expect(new D(report.summary.netExternalUsd).toFixed(2)).toBe("-400.00");
    expect(coverage.messages.join(" ")).toContain("1 CoW Swap ETH order(s) not filled");
  });

  it("names a UniswapX fill from the receipt and notes the solver-paid gas", () => {
    const { report } = build();
    const swap = report.swaps.find((s) => s.hash === "0xf")!;
    expect(swap.venue).toBe("UniswapX");
    expect(swap.flags).toContain(FLAG.solverPaid);
  });

  it("reconciles every asset and closes the bridge", () => {
    const { report } = build();
    expect(report.summary.assetsReconciled).toBe(report.summary.assetsTracked);
    const gap = report.bridge.find((b) => b.key === "gap");
    expect(!gap || new D(gap.usd ?? "0").abs().lt("0.000001")).toBe(true);
  });

  it("leaves both halves unlinked when the receipts cannot be read", () => {
    const rc: Receipts = new Map([...receipts()].map(([h]) => [h, null]));
    const { groups, coverage } = build(rc);
    expect(byHash(groups, "0xa").category).toBe("OUTFLOW_CONTRACT");
    expect(byHash(groups, "0xb").category).toBe("INFLOW_CONTRACT");
    expect(coverage.status).toBe("partial");
  });
});

// ---------- DeFi fix: CoW Swap ETH orders ----------

describe("DeFi fix: CoW Swap ETH orders", () => {
  const SIGNER = "0x5165000000000000000000000000000000000001";
  const TRANSFER = "0xddf252ad1be2e89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const pad = (a: string) => `0x${a.slice(2).padStart(64, "0")}`;
  const paid = (amount: bigint): ReceiptLog => ({ address: USDC, topics: [TRANSFER, pad(SETTLEMENT), pad(W)], data: encodeAbiParameters([{ type: "uint256" }], [amount]) });
  function run(raw: RawWalletData, rc: Receipts, closing: Record<string, bigint>) {
    const assets = coreAssets();
    const groups = groupAndClassify(normalize(W, raw), { wallet: W, universe: new Set(assets.keys()), symbolOf: (k) => assets.get(k)?.symbol ?? "?", counterpartyType: cpType });
    const candidates = intentCandidates(groups, W);
    const coverage = applyIntents(groups, rc, W);
    const report = computeReport({
      scope: "core",
      meta: { version: "test", generatedAt: "", wallet: W, ensName: null, chain: "Ethereum mainnet", startDate: "", endDate: "", startTs: START_TS, endTs: END_TS, startBlock: 100, endBlock: 200 },
      assets,
      unpricedTokens: new Map(),
      groups,
      opening: { [ETH_KEY]: BigInt(10) * E18 },
      closing,
      prices,
      counterpartyType: cpType,
      coverage: [coverage],
    });
    return { groups, candidates, coverage, report };
  }

  it("does not flag the wallet's fill because another user's ETH order traded in the same settlement", () => {
    // Settlement 0xb also fills someone else's ETH order for USDC; its USDC goes to that user, not to the wallet.
    const other = cowOrderUid(order(E18 * BigInt(3), usdc(6000), 99), ETH_FLOW);
    const rc = receipts();
    rc.set("0xb", [tradeLog(uidFilled, E18, usdc(2100)), paid(usdc(2100)), tradeLog(other, E18 * BigInt(3), usdc(6300))]);
    const { groups, coverage } = build(rc);
    expect(byHash(groups, "0xb").category).toBe("SWAP");
    expect(byHash(groups, "0xb").flags).not.toContain(FLAG.orderFillOutside);
    expect(coverage.messages.join(" ")).not.toContain("possible fill");
    // A fill that did pay the wallet for an order placed before the start is still flagged.
    const early = cowOrderUid(order(E18, usdc(2000), 77), ETH_FLOW);
    const raw = wallet();
    raw.tokenTransfers.push(token(120, "0xold", USDC, SETTLEMENT, W, usdc(1900), "USDC", 6));
    rc.set("0xold", [tradeLog(early, E18, usdc(1900)), paid(usdc(1900)), tradeLog(other, E18 * BigInt(3), usdc(6300))]);
    const r = run(raw, rc, { [ETH_KEY]: BigInt(10) * E18 - E18 - E18 / BigInt(5) - BigInt(4) * BigInt(10) ** BigInt(15), [USDC]: usdc(3900), [WETH_ADDRESS]: E18 / BigInt(25) });
    expect(byHash(r.groups, "0xold").flags).toContain(FLAG.orderFillOutside);
    expect(r.coverage.messages.join(" ")).toContain("1 possible fill(s)");
  });

  it("never books one order's ETH against two orders filled in the same settlement", () => {
    // Two ETH orders (1 ETH and 0.5 ETH) filled together in 0xb: 2,100 and 1,050 USDC.
    const second = order(E18 / BigInt(2), usdc(1000), 4);
    const uidSecond = cowOrderUid(second, ETH_FLOW);
    const raw = wallet();
    raw.txs.push(tx(103, "0xg", ETH_FLOW, E18 / BigInt(2)));
    raw.tokenTransfers.push(token(104, "0xb", USDC, SETTLEMENT, W, usdc(1050), "USDC", 6));
    const rc = receipts();
    rc.set("0xg", [placementLog(second)]);
    rc.set("0xb", [tradeLog(uidFilled, E18, usdc(2100)), tradeLog(uidSecond, E18 / BigInt(2), usdc(1050))]);
    const gas = BigInt(5) * BigInt(10) ** BigInt(15);
    const { groups, report } = run(raw, rc, { [ETH_KEY]: BigInt(10) * E18 - E18 - E18 / BigInt(2) - E18 / BigInt(5) - gas, [USDC]: usdc(3050), [WETH_ADDRESS]: E18 / BigInt(25) });
    // No swap that sells 1 ETH for 3,150 USDC, and neither order is called open: both are left for review.
    expect(report.swaps.some((s) => s.hash === "0xb")).toBe(false);
    for (const h of ["0xa", "0xg"]) {
      expect(byHash(groups, h).category).toBe("OUTFLOW_CONTRACT");
      expect(byHash(groups, h).flags).not.toContain(FLAG.orderOpen);
      expect(byHash(groups, h).flags).toContain(FLAG.orderSharedFill);
    }
    expect(byHash(groups, "0xb").flags).toContain(FLAG.orderSharedFill);
  });

  it("links an ETH order placed from a smart account (the owner's key sends the transaction)", () => {
    // W is a Safe: its owner's key sends the transaction to W, and W sends the 1 ETH to the ETH flow contract.
    const raw: RawWalletData = {
      txs: [tx(102, "0xa", W, BigInt(0), SIGNER)],
      internals: [internal(102, "0xa", W, ETH_FLOW, E18)],
      tokenTransfers: [token(104, "0xb", USDC, SETTLEMENT, W, usdc(2100), "USDC", 6)],
      beacon: [],
    };
    const rc: Receipts = new Map([
      ["0xa", [placementLog(filled)]],
      ["0xb", [tradeLog(uidFilled, E18, usdc(2100))]],
    ]);
    const { groups, candidates, report } = run(raw, rc, { [ETH_KEY]: BigInt(9) * E18, [USDC]: usdc(2100) });
    expect(candidates.sort()).toEqual(["0xa", "0xb"]);
    expect(byHash(groups, "0xa").category).toBe("ORDER");
    const swap = report.swaps.find((s) => s.hash === "0xb")!;
    expect(swap.sold.map((x) => [x.symbol, x.qty])).toEqual([["ETH", "1"]]);
    expect(new D(report.summary.netExternalUsd).toFixed(2)).toBe("0.00");
    expect(report.summary.assetsReconciled).toBe(report.summary.assetsTracked);
  });
});

describe("DeFi fix: CoW Swap ETH orders outside the wallet's view", () => {
  it("does not call an order that pays another address open: its fill never shows in this wallet", () => {
    const gift = { ...order(E18 / BigInt(5), usdc(400), 3), receiver: EOA };
    const rc = receipts();
    rc.set("0xe", [placementLog(gift)]);
    const { groups, coverage } = build(rc);
    expect(byHash(groups, "0xe").flags).not.toContain(FLAG.orderOpen);
    expect(byHash(groups, "0xe").flags).toContain(FLAG.orderOtherReceiver);
    expect(coverage.messages.join(" ")).not.toContain("not filled or refunded");
  });

  it("reads and flags the refund of an order placed before the start, like an early order's fill", () => {
    // Only a refund in the period: 0.3 ETH back from the ETH flow contract for an order placed earlier.
    const early = cowOrderUid(order((E18 * BigInt(3)) / BigInt(10), usdc(600), 55), ETH_FLOW);
    const raw: RawWalletData = { txs: [], internals: [internal(130, "0xr", ETH_FLOW, W, (E18 * BigInt(3)) / BigInt(10))], tokenTransfers: [], beacon: [] };
    const assets = coreAssets();
    const groups = groupAndClassify(normalize(W, raw), { wallet: W, universe: new Set(assets.keys()), symbolOf: (k) => assets.get(k)?.symbol ?? "?", counterpartyType: cpType });
    expect(intentCandidates(groups, W)).toEqual(["0xr"]);
    const coverage = applyIntents(groups, new Map([["0xr", [invalidationLog(early)]]]), W);
    expect(byHash(groups, "0xr").flags).toContain(FLAG.orderRefundOutside);
    expect(coverage.messages.join(" ")).toContain("1 possible refund(s)");
  });
});

describe("DeFi fix: venues of third-party fills", () => {
  const venueOf = (logs: ReceiptLog[], lopKinds?: LopKinds) => {
    const rc = receipts();
    rc.set("0xf", logs);
    return build(rc, lopKinds).report.swaps.find((s) => s.hash === "0xf")!.venue;
  };
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" as Hex;
  const word = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}` as Hex;

  it("names a 2023 fill through the first UniswapX reactor", () => {
    // ExclusiveDutchOrderReactor deployed in June 2023 (block 17545186) by the UniswapX deployer; fills from July 2023.
    expect(venueOf([{ address: "0xe80bf394d190851e215d5f67b67f8f5a52783f1e", topics: [ZERO32], data: "0x" }])).toBe("UniswapX");
  });

  it("calls a 1inch fill Fusion only with Fusion evidence; a plain limit order fill is a limit order", () => {
    const router = INTENTS.fusion.limitOrderProtocol;
    const filled: ReceiptLog = { address: router, topics: [ZERO32], data: "0x" };
    expect(venueOf([filled])).toBe("1inch Limit Order");
    // The Fusion settlement emits no event: it shows only in the transfers it routes (fees and payout).
    const payout: ReceiptLog = { address: USDC, topics: [TRANSFER, word(INTENTS.fusion.settlements[3]), word(W)], data: "0x" };
    expect(venueOf([filled, payout])).toBe("1inch Fusion");
    // A settlement paying someone else in the same transaction is another maker's Fusion order.
    const other: ReceiptLog = { address: USDC, topics: [TRANSFER, word(INTENTS.fusion.settlements[3]), word(EOA)], data: "0x" };
    expect(venueOf([filled, other], new Map([["0xf", "plain" as const]]))).toBe("1inch Limit Order");
  });
});

describe("1inch Fusion from the transaction input", () => {
  const ROUTER = INTENTS.fusion.limitOrderProtocol;
  const SETTLE = INTENTS.fusion.settlements[3];
  const MAKER_B = "0x7777777777777777777777777777777777777777";
  const filled: ReceiptLog = { address: ROUTER, topics: [ZERO32], data: "0x" };
  const swapOf = (lopKinds: LopKinds) => {
    const rc = receipts();
    rc.set("0xf", [filled]);
    const { report, coverage } = build(rc, lopKinds);
    return { venue: report.swaps.find((s) => s.hash === "0xf")!.venue, coverage };
  };

  // Real Limit Order Protocol v4 encodings: an order of eight words, a Fusion extension whose
  // post-interaction target is the settlement (its hash in the salt), the router's fill calls.
  const LOP = parseAbi([
    "function fillOrderArgs((uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256) order, bytes32 r, bytes32 vs, uint256 amount, uint256 takerTraits, bytes args)",
    "function fillOrder((uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256) order, bytes32 r, bytes32 vs, uint256 amount, uint256 takerTraits)",
    "function settleBatch(bytes[] calls)",
    "function settleOwn(uint256 id, (uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256) order, bytes signature, uint256 zero, uint256 amount, bytes args)",
  ]);
  const one = BigInt(1);
  const extension = (target: string) => {
    const fields = ["", "", `${target.slice(2)}${"ab".repeat(10)}`, `${target.slice(2)}${"cd".repeat(10)}`, "", "", "", `${target.slice(2)}${"ef".repeat(12)}`];
    let end = 0;
    let offsets = BigInt(0);
    fields.forEach((f, k) => {
      end += f.length / 2;
      offsets |= BigInt(end) << BigInt(32 * k);
    });
    return `0x${offsets.toString(16).padStart(64, "0")}${fields.join("")}` as Hex;
  };
  type Built = { tuple: readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint]; hash: string; ext: Hex | null };
  const makeOrder = (maker: string, ext: Hex | null, nonce: number): Built => {
    const low = ext ? BigInt(keccak256(ext)) & ((one << BigInt(160)) - one) : BigInt(nonce);
    const salt = (BigInt(nonce) << BigInt(160)) | low;
    const traits = ext ? (one << BigInt(249)) | (one << BigInt(251)) : BigInt(0);
    const tuple = [salt, BigInt(maker), BigInt(0), BigInt(USDC), BigInt(WETH_ADDRESS), usdc(100), E18 / BigInt(25), traits] as const;
    return { tuple, hash: lopOrderHash(tuple.map((v) => v.toString(16).padStart(64, "0"))), ext };
  };
  const fill = (o: Built) =>
    o.ext
      ? encodeFunctionData({ abi: LOP, functionName: "fillOrderArgs", args: [o.tuple, ZERO32, ZERO32, usdc(100), BigInt((o.ext.length - 2) / 2) << BigInt(224), o.ext] })
      : encodeFunctionData({ abi: LOP, functionName: "fillOrder", args: [o.tuple, ZERO32, ZERO32, usdc(100), BigInt(0)] });
  const orderFilled = (o: Built): ReceiptLog => ({ address: ROUTER, topics: [ORDER_FILLED], data: `${o.hash}${"0".repeat(64)}` });
  const fusionOf = (w: string) => makeOrder(w, extension(SETTLE), 11);
  const plainOf = (w: string) => makeOrder(w, null, 12);

  it("names a fill Fusion when the wallet's order carries the Fusion settlement, even with no settlement transfer", () => {
    expect(swapOf(new Map([["0xf", "fusion" as const]])).venue).toBe("1inch Fusion");
    expect(swapOf(new Map([["0xf", "plain" as const]])).venue).toBe("1inch Limit Order");
  });

  it("keeps the limit order name and marks the check partial when the wallet's order could not be checked", () => {
    const { venue, coverage } = swapOf(new Map([["0xf", null]]));
    expect(venue).toBe("1inch Limit Order");
    expect(coverage.status).toBe("partial");
    expect(coverage.messages.join(" ")).toContain("1 1inch fill(s) could not be checked for Fusion");
  });

  it("decodes the wallet's own order in a resolver batch that mixes Fusion and plain orders", () => {
    // Another maker's Fusion order and the wallet's plain order: the input names the settlement, the wallet's order does not.
    const a = [fusionOf(MAKER_B), plainOf(W)];
    const batchA = encodeFunctionData({ abi: LOP, functionName: "settleBatch", args: [a.map(fill)] });
    expect(walletOrderKind(batchA, a.map(orderFilled), W)).toBe("plain");
    expect(walletOrderKind(batchA, a.map(orderFilled), MAKER_B)).toBe("fusion");
    // The other way round.
    const b = [plainOf(MAKER_B), fusionOf(W)];
    const batchB = encodeFunctionData({ abi: LOP, functionName: "settleBatch", args: [b.map(fill)] });
    expect(walletOrderKind(batchB, b.map(orderFilled), W)).toBe("fusion");
  });

  it("finds the extension when a resolver passes the order in its own layout, and checks it against the salt", () => {
    const o = fusionOf(W);
    const own = encodeFunctionData({ abi: LOP, functionName: "settleOwn", args: [BigInt(7), o.tuple, "0x", BigInt(0), usdc(100), o.ext!] });
    expect(walletOrderKind(own, [orderFilled(o)], W)).toBe("fusion");
    // An extension that does not hash to the salt is not the order's: it proves nothing.
    const forged = { ...o, tuple: [o.tuple[0] ^ one, ...o.tuple.slice(1)] as unknown as Built["tuple"] };
    const hash = lopOrderHash(forged.tuple.map((v) => v.toString(16).padStart(64, "0")));
    const other = plainOf(MAKER_B);
    const input = encodeFunctionData({ abi: LOP, functionName: "settleBatch", args: [[fill({ ...forged, hash }), fill(other)]] });
    expect(walletOrderKind(input, [orderFilled({ ...forged, hash }), orderFilled(other)], W)).toBe(null);
  });

  it("falls back to the whole input only for a single fill; an undecoded batch stays unchecked", () => {
    const named = `0xdeadbeef${"00".repeat(12)}${SETTLE.slice(2)}`;
    const x = plainOf(MAKER_B);
    const y = plainOf(EOA);
    expect(walletOrderKind(named, [orderFilled(x)], W)).toBe("fusion");
    expect(walletOrderKind("0xdeadbeef", [orderFilled(x)], W)).toBe("plain");
    expect(walletOrderKind(named, [orderFilled(x), orderFilled(y)], W)).toBe(null);
  });

  it("labels a fill of the wallet's FeeTaker order as a limit order with a fee, also inside a batch", async () => {
    const FEE_TAKER = "0xc0dfdb9e7a392c3dbbe7c6fbe8fbc1789c9fe05e";
    const feeOrder = makeOrder(W, extension(FEE_TAKER), 13);
    const batch = [fusionOf(MAKER_B), feeOrder];
    const transfer = keccak256(toHex("Transfer(address,address,uint256)"));
    const pad = (a: string) => `0x${"0".repeat(24)}${a.slice(2)}`;
    const logsOf: Record<string, ReceiptLog[]> = {
      "0x01": batch.map(orderFilled), // another maker's Fusion order and the wallet's FeeTaker order
      "0x02": [orderFilled(feeOrder), { address: USDC, topics: [transfer, pad(FEE_TAKER), pad(W)], data: "0x" }], // paid by the FeeTaker
    };
    const inputs: Record<string, string> = { "0x01": encodeFunctionData({ abi: LOP, functionName: "settleBatch", args: [batch.map(fill)] }), "0x02": fill(feeOrder) };
    const client = {
      getTransactionReceipt: async ({ hash }: { hash: string }) => ({ logs: logsOf[hash].map((l) => ({ ...l, data: l.data as Hex })) }),
      getTransaction: async ({ hash }: { hash: string }) => ({ input: inputs[hash] }),
    };
    const venues: string[] = [];
    for (const h of ["0x01", "0x02"]) {
      const { receipts: rc0, lopKinds: kindsRead } = await readReceipts(client as never, [h], () => false, W);
      const rc = receipts();
      rc.set("0xf", rc0.get(h)!);
      const kinds: LopKinds = new Map([...kindsRead].map(([, v]) => ["0xf", v]));
      venues.push(build(rc, kinds).report.swaps.find((s) => s.hash === "0xf")!.venue!);
    }
    expect(venues).toEqual(["1inch Limit Order (fee)", "1inch Limit Order (fee)"]);
  });

  it("reads the input only for 1inch fills no settlement paid to the wallet", async () => {
    const mixed = [fusionOf(MAKER_B), plainOf(W)];
    const logsOf: Record<string, ReceiptLog[]> = {
      "0x01": mixed.map(orderFilled), // batch: another maker's Fusion order and the wallet's plain order
      "0x02": [orderFilled(fusionOf(W))], // Fusion without fee routing: only the input shows it
      "0x03": [filled, { address: USDC, topics: [keccak256(toHex("Transfer(address,address,uint256)")), `0x${"0".repeat(24)}${SETTLE.slice(2)}`, `0x${"0".repeat(24)}${W.slice(2)}`], data: "0x" }], // paid by the settlement
      "0x04": [{ address: SETTLEMENT, topics: [ZERO32], data: "0x" }], // CoW: no 1inch log
      "0x05": [filled], // the transaction cannot be read
    };
    const inputs: Record<string, string> = { "0x01": encodeFunctionData({ abi: LOP, functionName: "settleBatch", args: [mixed.map(fill)] }), "0x02": fill(fusionOf(W)) };
    const asked: string[] = [];
    const client = {
      getTransactionReceipt: async ({ hash }: { hash: string }) => ({ logs: logsOf[hash].map((l) => ({ ...l, data: l.data as Hex })) }),
      getTransaction: async ({ hash }: { hash: string }) => {
        asked.push(hash);
        if (hash === "0x05") throw new Error("HTTP request failed. Status: 503");
        return { input: inputs[hash] };
      },
    };
    const { lopKinds: kindsRead } = await readReceipts(client as never, Object.keys(logsOf), () => false, W);
    expect([...new Set(asked)].sort()).toEqual(["0x01", "0x02", "0x05"]);
    expect(Object.fromEntries(kindsRead)).toEqual({ "0x01": "plain", "0x02": "fusion", "0x05": null });
  });
});
