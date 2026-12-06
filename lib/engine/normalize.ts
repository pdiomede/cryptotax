import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import type { Movement, Normalized, RawWalletData, TokenMeta, TxMeta } from "@/lib/types";

const WETH_DEPOSIT = "0xd0e30db0";
const WETH_WITHDRAW = "0x2e1a7d4d";
const GWEI = BigInt(1_000_000_000);

const lc = (s: string | undefined | null) => (s ?? "").toLowerCase();

/**
 * Turn raw Etherscan rows into signed balance movements for the wallet plus
 * per-transaction metadata (gas, sender, method). Pure function.
 */
export function normalize(walletAddress: string, raw: RawWalletData): Normalized {
  const w = lc(walletAddress);
  const movements: Movement[] = [];
  const txMeta = new Map<string, TxMeta>();
  const tokens = new Map<string, TokenMeta>();

  // Normal transactions: native ETH value + gas + metadata.
  for (const tx of raw.txs) {
    const from = lc(tx.from);
    const to = lc(tx.to || tx.contractAddress);
    const isError = tx.isError === "1" || tx.txreceipt_status === "0";
    const hash = lc(tx.hash);
    const meta: TxMeta = {
      hash,
      block: Number(tx.blockNumber),
      ts: Number(tx.timeStamp),
      txIndex: Number(tx.transactionIndex || 0),
      from,
      to,
      gasWei: from === w ? BigInt(tx.gasUsed || "0") * BigInt(tx.gasPrice || "0") : BigInt(0),
      isError,
      methodId: lc(tx.methodId || (tx.input ? tx.input.slice(0, 10) : "")),
      functionName: tx.functionName || "",
      gasUsed: BigInt(tx.gasUsed || "0"),
      gasPrice: BigInt(tx.gasPrice || "0"),
    };
    txMeta.set(hash, meta);

    const value = BigInt(tx.value || "0");
    if (isError || value === BigInt(0) || from === to) continue;
    if (from === w) {
      movements.push({ hash, block: meta.block, ts: meta.ts, txIndex: meta.txIndex, asset: ETH_KEY, delta: -value, counterparty: to, source: "tx" });
    } else if (to === w) {
      movements.push({ hash, block: meta.block, ts: meta.ts, txIndex: meta.txIndex, asset: ETH_KEY, delta: value, counterparty: from, source: "tx" });
    }
  }

  // Position in the block of transactions the wallet did not send (a solver's settlement):
  // taken from their token transfers, so internal ETH in the same transaction sorts with them.
  const tokenTxIndex = new Map<string, number>();
  for (const t of raw.tokenTransfers) tokenTxIndex.set(lc(t.hash), Number(t.transactionIndex || 0));

  // Internal transactions (ETH sent by contracts, e.g. router payouts, unwraps).
  for (const itx of raw.internals) {
    if (itx.isError === "1") continue;
    const from = lc(itx.from);
    const to = lc(itx.to || itx.contractAddress);
    const value = BigInt(itx.value || "0");
    if (value === BigInt(0) || from === to) continue;
    const hash = lc(itx.hash);
    const base = { hash, block: Number(itx.blockNumber), ts: Number(itx.timeStamp), txIndex: txMeta.get(hash)?.txIndex ?? tokenTxIndex.get(hash) ?? 0, asset: ETH_KEY, source: "internal" as const };
    if (to === w) movements.push({ ...base, delta: value, counterparty: from });
    else if (from === w) movements.push({ ...base, delta: -value, counterparty: to });
  }

  // ERC-20 transfers.
  for (const t of raw.tokenTransfers) {
    const from = lc(t.from);
    const to = lc(t.to);
    const asset = lc(t.contractAddress);
    if (!tokens.has(asset)) {
      tokens.set(asset, {
        symbol: t.tokenSymbol || "?",
        name: t.tokenName || "",
        decimals: Number(t.tokenDecimal || 0),
      });
    }
    const value = BigInt(t.value || "0");
    if (value === BigInt(0) || from === to) continue;
    const hash = lc(t.hash);
    const base = { hash, block: Number(t.blockNumber), ts: Number(t.timeStamp), txIndex: Number(t.transactionIndex || 0), asset, source: "erc20" as const };
    if (to === w) movements.push({ ...base, delta: value, counterparty: from });
    else if (from === w) movements.push({ ...base, delta: -value, counterparty: to });
  }

  // WETH9 deposit/withdraw emit Deposit/Withdrawal events, not Transfer, so the
  // token transfer list misses them. Rebuild those WETH movements from the call.
  const wethSeen = new Set(
    movements.filter((m) => m.asset === WETH_ADDRESS).map((m) => `${m.hash}:${m.delta}`),
  );
  for (const tx of raw.txs) {
    const meta = txMeta.get(lc(tx.hash))!;
    if (meta.isError || meta.from !== w || meta.to !== WETH_ADDRESS) continue;
    const input = lc(tx.input);
    const value = BigInt(tx.value || "0");
    let delta: bigint | null = null;
    if (value > BigInt(0) && (input === "0x" || input === "" || input.startsWith(WETH_DEPOSIT))) {
      delta = value;
    } else if (input.startsWith(WETH_WITHDRAW) && input.length >= 74) {
      delta = -BigInt("0x" + input.slice(10, 74));
    }
    if (delta === null || delta === BigInt(0) || wethSeen.has(`${meta.hash}:${delta}`)) continue;
    movements.push({ hash: meta.hash, block: meta.block, ts: meta.ts, txIndex: meta.txIndex, asset: WETH_ADDRESS, delta, counterparty: WETH_ADDRESS, source: "weth" });
  }

  // Beacon chain (staking) withdrawals credit ETH without any transaction.
  for (const b of raw.beacon) {
    const amount = BigInt(b.amount || "0") * GWEI;
    if (amount === BigInt(0)) continue;
    movements.push({
      hash: `beacon-${b.withdrawalIndex}`,
      block: Number(b.blockNumber),
      ts: Number(b.timestamp ?? b.timeStamp ?? 0),
      txIndex: 100000,
      asset: ETH_KEY,
      delta: amount,
      counterparty: "beacon-chain",
      source: "beacon",
      validatorIndex: Number(b.validatorIndex),
    });
  }

  movements.sort((a, b) => a.block - b.block || a.txIndex - b.txIndex);
  return { movements, txMeta, tokens };
}
