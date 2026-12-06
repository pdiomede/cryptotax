import type {
  EsBeaconWithdrawal,
  EsInternalTx,
  EsLog,
  EsNftTx,
  EsNormalTx,
  EsTokenTx,
} from "@/lib/types";
import { cacheGet, cacheSet } from "./cache";

const BASE = "https://api.etherscan.io/v2/api";
const PAGE_SIZE = 10000; // Etherscan caps page * offset at 10,000.
/** Block 1 was mined at 2015-07-30 15:26:28 UTC. Earlier times map to the genesis block. */
export const FIRST_BLOCK_TS = 1438269988;
const DEFAULT_RPS = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class EtherscanError extends Error {}

/**
 * Etherscan V2 client (Ethereum mainnet, chainid=1) with a simple rate limiter,
 * retries, block-window pagination and an optional file cache.
 */
export class Etherscan {
  private nextSlot = 0;
  private readonly interval: number;

  constructor(
    private readonly apiKey: string,
    private readonly chainId = 1,
    requestsPerSecond = DEFAULT_RPS,
  ) {
    // A missing or invalid setting (NaN, 0, negative) falls back to the free plan rate
    // instead of turning the rate limiter off.
    const rps = Number.isFinite(requestsPerSecond) && requestsPerSecond > 0 ? requestsPerSecond : DEFAULT_RPS;
    this.interval = Math.ceil(1000 / rps) + 20;
  }

  private async slot() {
    const now = Date.now();
    const wait = Math.max(0, this.nextSlot - now);
    this.nextSlot = Math.max(now, this.nextSlot) + this.interval;
    if (wait > 0) await sleep(wait);
  }

  async call<T>(params: Record<string, string | number>, opts: { cache?: boolean } = {}): Promise<T> {
    const query = new URLSearchParams({ chainid: String(this.chainId) });
    for (const [k, v] of Object.entries(params)) query.set(k, String(v));
    const cacheKey = query.toString();
    if (opts.cache) {
      const hit = await cacheGet<T>("etherscan", cacheKey);
      if (hit !== undefined) return hit;
    }
    query.set("apikey", this.apiKey);

    let lastError: unknown;
    for (let attempt = 0; attempt < 6; attempt++) {
      await this.slot();
      try {
        const res = await fetch(`${BASE}?${query.toString()}`, { cache: "no-store" });
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { status: string; message: string; result: unknown };
        if (json.status === "1") {
          if (opts.cache) await cacheSet("etherscan", cacheKey, json.result);
          return json.result as T;
        }
        const detail = typeof json.result === "string" ? json.result : "";
        if (/no (transactions|records) found/i.test(json.message) || (Array.isArray(json.result) && json.result.length === 0)) {
          const empty = [] as unknown as T;
          if (opts.cache) await cacheSet("etherscan", cacheKey, empty);
          return empty;
        }
        if (/rate limit|too many|timeout|try again/i.test(detail + json.message)) {
          throw new Error(detail || json.message);
        }
        // A real API error (bad key, bad params, plan restriction): do not retry.
        throw new EtherscanError(`Etherscan ${params.action}: ${detail || json.message}`);
      } catch (err) {
        if (err instanceof EtherscanError) throw err;
        lastError = err;
        await sleep(400 * 2 ** attempt);
      }
    }
    throw new EtherscanError(`Etherscan ${params.action} failed after retries: ${String(lastError)}`);
  }

  /** Last block mined at or before the timestamp. */
  async blockAtOrBefore(ts: number, cache: boolean): Promise<number> {
    // Etherscan finds no block before block 1, so the first day of mainnet would fail.
    if (ts < FIRST_BLOCK_TS) return 0;
    const result = await this.call<string>(
      { module: "block", action: "getblocknobytime", timestamp: ts, closest: "before" },
      { cache },
    );
    const n = Number(result);
    if (!Number.isFinite(n)) throw new EtherscanError(`Etherscan getblocknobytime returned ${result}`);
    return n;
  }

  /**
   * Fetch a full account list for a block range. When a page hits the 10k cap,
   * rows from the last block are dropped and the next query starts at that
   * block, so nothing is duplicated or lost without needing a unique row key.
   */
  private async list<T extends { blockNumber: string }>(
    action: string,
    address: string,
    startBlock: number,
    endBlock: number,
    cache: boolean,
    out: T[] = [],
    maxRows = Infinity,
    extra: Record<string, string> = {},
  ): Promise<T[]> {
    let from = startBlock;
    for (;;) {
      if (out.length >= maxRows) throw new EtherscanError(`stopped after ${out.length} rows (limit ${maxRows})`);
      const rows = await this.call<T[]>(
        {
          module: "account",
          action,
          address,
          ...extra,
          startblock: from,
          endblock: endBlock,
          page: 1,
          offset: PAGE_SIZE,
          sort: "asc",
        },
        { cache },
      );
      if (!Array.isArray(rows)) throw new EtherscanError(`Etherscan ${action} returned an unexpected result`);
      if (rows.length < PAGE_SIZE) {
        out.push(...rows);
        return out;
      }
      const lastBlock = Number(rows[rows.length - 1].blockNumber);
      if (lastBlock === from) {
        throw new EtherscanError(`More than ${PAGE_SIZE} ${action} rows in block ${from}; cannot paginate.`);
      }
      out.push(...rows.filter((r) => Number(r.blockNumber) < lastBlock));
      from = lastBlock;
    }
  }

  txlist(address: string, startBlock: number, endBlock: number, cache: boolean, maxRows = Infinity) {
    return this.list<EsNormalTx>("txlist", address, startBlock, endBlock, cache, [], maxRows);
  }

  /** Time of the wallet's first transaction, internal transaction or token transfer up to `endBlock`; null if none. */
  async firstActivityTs(address: string, endBlock: number, cache: boolean): Promise<number | null> {
    const first = async (action: string) => {
      const rows = await this.call<{ timeStamp: string }[]>(
        { module: "account", action, address, startblock: 0, endblock: endBlock, page: 1, offset: 1, sort: "asc" },
        { cache },
      );
      return Array.isArray(rows) && rows[0] ? Number(rows[0].timeStamp) : null;
    };
    const ts = (await Promise.all(["txlist", "txlistinternal", "tokentx"].map(first))).filter((x): x is number => x !== null);
    return ts.length > 0 ? Math.min(...ts) : null;
  }

  txlistInternal(address: string, startBlock: number, endBlock: number, cache: boolean, maxRows = Infinity) {
    return this.list<EsInternalTx>("txlistinternal", address, startBlock, endBlock, cache, [], maxRows);
  }

  tokentx(address: string, startBlock: number, endBlock: number, cache: boolean, maxRows = Infinity) {
    return this.list<EsTokenTx>("tokentx", address, startBlock, endBlock, cache, [], maxRows);
  }

  /**
   * Token transfers from the first block up to `endBlock`, for discovery only. Never
   * throws: a failure or the row limit returns the rows loaded so far, marked incomplete.
   */
  async tokentxHistory(
    address: string,
    endBlock: number,
    cache: boolean,
    maxRows: number,
  ): Promise<{ rows: EsTokenTx[]; complete: boolean; error: string | null }> {
    const rows: EsTokenTx[] = [];
    try {
      await this.list<EsTokenTx>("tokentx", address, 0, endBlock, cache, rows, maxRows);
      return { rows, complete: true, error: null };
    } catch (err) {
      return { rows, complete: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** ERC-721 transfers of one collection (the Uniswap v3 position manager) to or from the wallet. */
  tokennfttx(address: string, contract: string, startBlock: number, endBlock: number, cache: boolean) {
    return this.list<EsNftTx>("tokennfttx", address, startBlock, endBlock, cache, [], Infinity, { contractaddress: contract });
  }

  /**
   * Event logs of one contract with topic filters (e.g. { topic2: <wallet> }), paged by
   * block window like the account lists. Etherscan returns at most 1,000 logs per call.
   */
  async logs(contract: string, topics: Partial<Record<"topic0" | "topic1" | "topic2" | "topic3", string>>, startBlock: number, endBlock: number, cache: boolean): Promise<EsLog[]> {
    const out: EsLog[] = [];
    const LOG_PAGE = 1000;
    let from = startBlock;
    for (;;) {
      const rows = await this.call<EsLog[]>(
        { module: "logs", action: "getLogs", address: contract, ...topics, fromBlock: from, toBlock: endBlock, page: 1, offset: LOG_PAGE },
        { cache },
      );
      if (!Array.isArray(rows)) throw new EtherscanError("Etherscan getLogs returned an unexpected result");
      if (rows.length < LOG_PAGE) {
        out.push(...rows);
        return out;
      }
      const lastBlock = Number(rows[rows.length - 1].blockNumber);
      if (lastBlock === from) throw new EtherscanError(`More than ${LOG_PAGE} logs in block ${from}; cannot paginate.`);
      out.push(...rows.filter((r) => Number(r.blockNumber) < lastBlock));
      from = lastBlock;
    }
  }

  beaconWithdrawals(address: string, startBlock: number, endBlock: number, cache: boolean) {
    return this.list<EsBeaconWithdrawal>("txsBeaconWithdrawal", address, startBlock, endBlock, cache);
  }
}
