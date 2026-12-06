// Finds the wallet's DeFi positions for a report: Aave V3 reserves it touched, allowlisted
// ERC-4626 vaults, Morpho Blue markets (from the protocol's events) and Uniswap v3 position
// NFTs (from tokennfttx), with their reads at both blocks. Each protocol gets one
// positions_checked coverage entry; a failure never stops the report.
import { pad } from "viem";
import { MORPHO, NFT_CUSTODIANS, UNISWAP_V3 } from "@/lib/config/positions";
import { STAKING_BY_KEY, ZERO_ADDRESS, type StakingAsset } from "@/lib/config/staking";
import { CORE_ASSETS } from "@/lib/config/tokens";
import type { Etherscan } from "@/lib/providers/etherscan";
import type { RateFact } from "@/lib/providers/rpc";
import {
  aaveReserves,
  isNoCode,
  morphoParams,
  morphoReadsAt,
  morphoVaults,
  tokenMeta,
  uniswapHoldsAt,
  uniswapReadsAt,
  type AaveReserve,
  type MorphoFacts,
  type UniswapFacts,
} from "@/lib/providers/positions";
import type { CoverageCheck, EsLog, EsNftTx, Movement } from "@/lib/types";
import type { PositionExtra } from "./compute";
import type { DiscoveredToken } from "./discovery";
import {
  aaveEntries,
  morphoEntries,
  morphoMovements,
  parseMorphoLogs,
  parseUniswapLogs,
  uniswapEntries,
  custodyNote,
  uniswapMovements,
  uniswapStatus,
  vaultEntry,
  type Collects,
} from "./positions";

type Client = Parameters<typeof aaveReserves>[0] & Parameters<typeof uniswapReadsAt>[0];
type Meta = { symbol: string; decimals: number };

/** Most Uniswap v3 position NFTs read per report (each needs its own event query). */
export const MAX_UNISWAP_POSITIONS = 40;

export interface FoundPositions {
  entries: StakingAsset[];
  movements: Movement[];
  collects: Collects;
  /** Raw balances of the synthetic positions (Morpho, Uniswap) at both blocks. */
  opening: Record<string, bigint>;
  closing: Record<string, bigint>;
  /** Share facts for the synthetic positions (Morpho supply and borrow). */
  rates: Map<string, { opening: RateFact | null; closing: RateFact | null; failed: { opening: boolean; closing: boolean } }>;
  status: Map<string, { opening: PositionExtra; closing: PositionExtra }>;
  coverage: CoverageCheck[];
  /** Aave reserves could not be read: debt tokens cannot be told apart, so the caller keeps suspected ones out of the assets. */
  aaveUnavailable: boolean;
}

/** First line of an error, with any URL removed (a node URL can carry an API key). */
export const msg = (e: unknown) =>
  (e instanceof Error ? e.message : String(e))
    .split("\n")[0]
    .replace(/https?:\/\/\S+/g, "[url]")
    .replace(/apikey=\S+/gi, "apikey=[hidden]")
    .slice(0, 160);

export async function findPositions(o: {
  es: Etherscan;
  client: Client;
  wallet: string;
  startBlock: number;
  endBlock: number;
  endTs: number;
  discovered: Map<string, DiscoveredToken>;
  /** Tokens worth checking against the vault factories (non-core, not in a registry). */
  vaultCandidates: string[];
  cacheHistory: boolean;
  cachePeriod: boolean;
}): Promise<FoundPositions> {
  const w = o.wallet.toLowerCase();
  const out: FoundPositions = {
    entries: [],
    movements: [],
    collects: new Map(),
    opening: {},
    closing: {},
    rates: new Map(),
    status: new Map(),
    coverage: [],
    aaveUnavailable: false,
  };
  const core = new Map(CORE_ASSETS.map((a) => [a.key, a]));
  const metaCache = new Map<string, Meta>();
  const metaOf = (a: string): Meta | undefined => {
    const c = core.get(a);
    if (c) return { symbol: c.symbol, decimals: c.decimals };
    const d = o.discovered.get(a);
    if (d && !d.nonStandard) return { symbol: d.meta.symbol, decimals: d.meta.decimals };
    return metaCache.get(a);
  };
  const ensureMeta = async (addresses: string[]) => {
    const missing = [...new Set(addresses)].filter((a) => !metaOf(a));
    await Promise.all(missing.map(async (a) => metaCache.set(a, await tokenMeta(o.client, a))));
  };

  // ---------- Aave V3 ----------
  try {
    const byAsset = new Map<string, AaveReserve>();
    const startUnread: string[] = [];
    for (const b of [o.endBlock, o.startBlock]) {
      const list = await aaveReserves(o.client, b).catch((e) => {
        if (b === o.endBlock) throw e;
        // No Pool yet at the start block: nothing to miss. Any other failure may hide a reserve dropped in the period.
        if (!isNoCode(e)) startUnread.push(msg(e));
        return [];
      });
      for (const r of list) if (!byAsset.has(r.asset)) byAsset.set(r.asset, r);
    }
    const reserves = [...byAsset.values()];
    const touched = new Set([...o.discovered.keys()].filter((k) => reserves.some((r) => r.aToken === k || r.variableDebt === k || r.stableDebt === k)));
    const used = reserves.filter((r) => touched.has(r.aToken) || touched.has(r.variableDebt) || touched.has(r.stableDebt));
    await ensureMeta(used.map((r) => r.asset));
    const entries = aaveEntries(used, touched, metaOf);
    out.entries.push(...entries);
    out.coverage.push({
      key: "positions_checked",
      subject: "aave_v3",
      label: "Aave V3 positions checked",
      status: startUnread.length > 0 ? "partial" : "complete",
      detail: `${reserves.length} reserves read from the Pool; ${entries.filter((e) => !e.liability).length} supplied and ${entries.filter((e) => e.liability).length} debt token(s) touched`,
      count: entries.length,
      messages: startUnread.map((m) => `Aave V3 reserves could not be read at the start block (${m}): a reserve removed during the period may be missing.`),
    });
  } catch (e) {
    out.aaveUnavailable = true;
    out.coverage.push({
      key: "positions_checked",
      subject: "aave_v3",
      label: "Aave V3 positions checked",
      status: "unavailable",
      detail: `Reserves could not be read: ${msg(e)}`,
      count: null,
      messages: ["Aave V3 reserves could not be read, so aTokens and debt tokens are not tracked as positions. Tokens that look like debt tokens are kept out of the assets."],
    });
  }

  // ---------- ERC-4626 vaults: the static allowlist plus vaults from the verified Morpho factories ----------
  try {
    const { vaults, failed } = await morphoVaults(o.client, o.vaultCandidates, o.endBlock);
    await ensureMeta(vaults.map((v) => v.asset));
    for (const v of vaults) {
      const m = metaOf(v.key);
      if (m) out.entries.push(vaultEntry(v, m, metaOf(v.asset)?.symbol ?? "?"));
    }
    const fixed = [...STAKING_BY_KEY.values()].filter((s) => s.kind === "vault").map((s) => s.symbol);
    out.coverage.push({
      key: "positions_checked",
      subject: "erc4626_vaults",
      label: "ERC-4626 vaults checked",
      status: failed > 0 ? "partial" : "complete",
      detail: `Allowlist ${fixed.join(", ")} plus ${vaults.length} vault(s) from the MetaMorpho and Vault V2 factories among ${o.vaultCandidates.length} candidate token(s)`,
      count: vaults.length + fixed.length,
      messages: failed > 0 ? [`${failed} candidate token(s) could not be checked against the Morpho vault factories.`] : [],
    });
  } catch (e) {
    out.coverage.push({ key: "positions_checked", subject: "erc4626_vaults", label: "ERC-4626 vaults checked", status: "partial", detail: `Factory check failed: ${msg(e)}`, count: null, messages: ["Morpho vaults could not be checked; only the static vault allowlist is tracked."] });
  }

  // ---------- Morpho Blue ----------
  try {
    let logs: EsLog[] = [];
    if (o.endBlock >= MORPHO.deployBlock) {
      const topic = pad(w as `0x${string}`).toLowerCase();
      const [a, b] = await Promise.all([
        o.es.logs(MORPHO.blue, { topic3: topic }, MORPHO.deployBlock, o.endBlock, o.cacheHistory),
        o.es.logs(MORPHO.blue, { topic2: topic }, MORPHO.deployBlock, o.endBlock, o.cacheHistory),
      ]);
      logs = [...a, ...b];
    }
    const events = parseMorphoLogs(logs, w);
    const ids = [...new Set(events.map((e) => e.id))];
    const params = await morphoParams(o.client, ids);
    await ensureMeta([...params.values()].flatMap((p) => [p.loanToken, p.collateralToken]));
    const [open, close] = await Promise.all([
      morphoReadsAt(o.client, w, [...params.values()], o.startBlock),
      morphoReadsAt(o.client, w, [...params.values()], o.endBlock),
    ]);
    const facts0 = new Map<string, MorphoFacts | null>(Object.entries(open.facts));
    let active = 0;
    for (const mp of params.values()) {
      const f0 = open.facts[mp.id];
      const f1 = close.facts[mp.id];
      const inPeriod = events.some((e) => e.id === mp.id && e.block > o.startBlock && e.block <= o.endBlock);
      const held = (f: MorphoFacts | null | undefined) => !!f && (f.supplyShares > BigInt(0) || f.borrowShares > BigInt(0) || f.collateral > BigInt(0));
      // With no event in the period one good read settles it; with both reads failed the market is listed as read failed.
      const unread = open.failed.includes(mp.id) && close.failed.includes(mp.id);
      if (!inPeriod && !held(f0) && !held(f1) && !unread) continue;
      active++;
      const loan = metaOf(mp.loanToken) ?? { symbol: "?", decimals: 18 };
      const coll = metaOf(mp.collateralToken) ?? { symbol: "?", decimals: 18 };
      const [sup, col, bor] = morphoEntries(mp, loan, coll);
      out.entries.push(sup, col, bor);
      out.opening[sup.key] = f0?.supplyAssets ?? BigInt(0);
      out.opening[col.key] = f0?.collateral ?? BigInt(0);
      out.opening[bor.key] = f0?.borrowAssets ?? BigInt(0);
      out.closing[sup.key] = f1?.supplyAssets ?? BigInt(0);
      out.closing[col.key] = f1?.collateral ?? BigInt(0);
      out.closing[bor.key] = f1?.borrowAssets ?? BigInt(0);
      const failed = { opening: open.failed.includes(mp.id), closing: close.failed.includes(mp.id) };
      out.rates.set(sup.key, { opening: f0 ? { rate: f0.supplyRate, shares: f0.supplyShares } : null, closing: f1 ? { rate: f1.supplyRate, shares: f1.supplyShares } : null, failed });
      out.rates.set(bor.key, { opening: f0 ? { rate: f0.borrowRate, shares: f0.borrowShares } : null, closing: f1 ? { rate: f1.borrowRate, shares: f1.borrowShares } : null, failed });
      for (const e of [sup, col, bor]) {
        out.status.set(e.key, {
          opening: { status: failed.opening ? "read_failed" : (out.opening[e.key] ?? BigInt(0)) > BigInt(0) ? "held" : "not_held" },
          closing: { status: failed.closing ? "read_failed" : (out.closing[e.key] ?? BigInt(0)) > BigInt(0) ? "held" : "not_held" },
        });
      }
    }
    out.movements.push(...morphoMovements(events, facts0, o.startBlock, o.endBlock));
    const failedReads = [...new Set([...open.failed, ...close.failed])];
    out.coverage.push({
      key: "positions_checked",
      subject: "morpho_blue",
      label: "Morpho Blue positions checked",
      status: failedReads.length > 0 ? "partial" : "complete",
      detail: `${events.length} event(s) for the wallet in ${ids.length} market(s); ${active} active`,
      count: active,
      messages: failedReads.length > 0 ? [`${failedReads.length} Morpho market(s) could not be read at a boundary block: the value shows n/a, is left out of the totals, and the quantity change stays an open question.`] : [],
    });
  } catch (e) {
    out.coverage.push({ key: "positions_checked", subject: "morpho_blue", label: "Morpho Blue positions checked", status: "unavailable", detail: `Could not be loaded: ${msg(e)}`, count: null, messages: [`Morpho Blue positions could not be loaded (${msg(e)}). Deposits to Morpho stay provisional outflows.`] });
  }

  // ---------- Uniswap v3 ----------
  try {
    const nfts = await o.es.tokennfttx(w, UNISWAP_V3.npm, 0, o.endBlock, o.cachePeriod);
    const rows = nfts.filter((t) => t.contractAddress.toLowerCase() === UNISWAP_V3.npm);
    const ids = new Map<string, { before: number; inPeriod: boolean; lastOutTo: string | null }>();
    for (const t of rows) {
      const id = BigInt(t.tokenID).toString();
      const e = ids.get(id) ?? { before: 0, inPeriod: false, lastOutTo: null };
      const block = Number(t.blockNumber);
      const dir = t.to.toLowerCase() === w ? 1 : t.from.toLowerCase() === w ? -1 : 0;
      if (block <= o.startBlock) e.before += dir;
      else e.inPeriod = true;
      if (dir === -1) e.lastOutTo = t.to.toLowerCase();
      ids.set(id, e);
    }
    // Held at the start (net transfers in), moved in the period, or held by a custodian the wallet sent it to.
    let relevant = [...ids.entries()].filter(([, e]) => e.before > 0 || e.inPeriod || (e.lastOutTo && NFT_CUSTODIANS[e.lastOutTo])).map(([id]) => id);
    const toCheck = relevant.length;
    const capped = toCheck > MAX_UNISWAP_POSITIONS;
    if (capped) {
      // Open positions (liquidity or tokens owed at a boundary, or a failed check) and those moved in the period first, then the latest.
      const quiet = relevant.filter((id) => !ids.get(id)!.inPeriod);
      const [h0, h1] = await Promise.all([uniswapHoldsAt(o.client, quiet, o.startBlock), uniswapHoldsAt(o.client, quiet, o.endBlock)]);
      const first = (id: string) => ids.get(id)!.inPeriod || h0[id] !== false || h1[id] !== false;
      const keep = new Set([...relevant.filter((id) => !first(id)), ...relevant.filter(first)].slice(-MAX_UNISWAP_POSITIONS));
      relevant = relevant.filter((id) => keep.has(id));
    }
    const [open, close] = await Promise.all([uniswapReadsAt(o.client, relevant, o.startBlock), uniswapReadsAt(o.client, relevant, o.endBlock)]);
    const transfersInPeriod = rows.filter((t) => Number(t.blockNumber) > o.startBlock && Number(t.blockNumber) <= o.endBlock);
    const atTransfer = new Map<string, UniswapFacts | null>();
    for (const t of transfersInPeriod) {
      const from = t.from.toLowerCase();
      const to = t.to.toLowerCase();
      if (from === ZERO_ADDRESS || to === ZERO_ADDRESS) continue;
      const id = BigInt(t.tokenID).toString();
      if (!relevant.includes(id)) continue;
      const r = await uniswapReadsAt(o.client, [id], Number(t.blockNumber));
      atTransfer.set(`${id}@${t.blockNumber}`, r.facts[id] ?? null);
    }
    // A position that exists at neither block (minted and burned inside the period): read it where the wallet got it.
    const inner = new Map<string, UniswapFacts>();
    const innerFailed: string[] = [];
    for (const id of relevant) {
      if (open.facts[id] || close.facts[id] || open.failed.includes(id) || close.failed.includes(id)) continue;
      const t = transfersInPeriod.find((x) => BigInt(x.tokenID).toString() === id && x.to.toLowerCase() === w);
      if (!t) continue;
      const key = `${id}@${t.blockNumber}`;
      if (!atTransfer.get(key)) {
        const r = await uniswapReadsAt(o.client, [id], Number(t.blockNumber));
        if (r.failed.length > 0) innerFailed.push(id);
        atTransfer.set(key, r.facts[id] ?? null);
      }
      const f = atTransfer.get(key);
      if (f) inner.set(id, f);
    }
    const owned = (f: UniswapFacts | null | undefined) => !!f && f.owner === w;
    const withEvents = relevant.filter((id) => owned(open.facts[id]) || owned(close.facts[id]) || transfersInPeriod.some((t) => BigInt(t.tokenID).toString() === id));
    const logs: EsLog[] = [];
    for (const id of withEvents) {
      const topic1 = pad(`0x${BigInt(id).toString(16)}` as `0x${string}`);
      // Tokens owed at the start may hold principal removed earlier: the earlier events tell it apart from fees.
      const f0 = open.facts[id];
      if (owned(f0) && (f0!.tokensOwed0 > BigInt(0) || f0!.tokensOwed1 > BigInt(0))) logs.push(...(await o.es.logs(UNISWAP_V3.npm, { topic1 }, 0, o.startBlock, o.cacheHistory)));
      logs.push(...(await o.es.logs(UNISWAP_V3.npm, { topic1 }, o.startBlock + 1, o.endBlock, o.cachePeriod)));
    }
    const events = parseUniswapLogs(logs);
    const custody: string[] = [];
    await ensureMeta(relevant.flatMap((id) => [open.facts[id], close.facts[id], inner.get(id)]).flatMap((f) => (f ? [f.token0, f.token1] : [])));
    for (const id of relevant) {
      const f0 = open.facts[id];
      const f1 = close.facts[id];
      const f = f1 ?? f0 ?? inner.get(id);
      const note = custodyNote(id, [f0, f1], metaOf);
      if (note) custody.push(note);
      const custodian = !!note;
      if (!f) continue;
      const entries = uniswapEntries(id, f.token0, f.token1, metaOf(f.token0) ?? { symbol: "?", decimals: 18 }, metaOf(f.token1) ?? { symbol: "?", decimals: 18 });
      const active = owned(f0) || owned(f1) || transfersInPeriod.some((t) => BigInt(t.tokenID).toString() === id) || !!custodian;
      if (!active) continue;
      out.entries.push(...entries);
      const statusOf = (x: UniswapFacts | null | undefined, failed: boolean) => uniswapStatus(x, w, failed);
      entries.forEach((e, side) => {
        const amt = (x: UniswapFacts | null | undefined) => (owned(x) ? (side === 0 ? x!.amount0 : x!.amount1) : BigInt(0));
        out.opening[e.key] = amt(f0);
        out.closing[e.key] = amt(f1);
        const extra = (x: UniswapFacts | null | undefined, failed: boolean): PositionExtra => ({
          status: statusOf(x, failed),
          collectible: x ? (side === 0 ? (x.collectible0 ?? x.tokensOwed0) : (x.collectible1 ?? x.tokensOwed1)) : null,
          collectibleSource: x ? x.feeSource : null,
        });
        out.status.set(e.key, { opening: extra(f0, open.failed.includes(id)), closing: extra(f1, close.failed.includes(id)) });
      });
    }
    const timeline = uniswapMovements({
      wallet: w,
      tokenIds: relevant,
      opening: new Map(Object.entries(open.facts)),
      closing: new Map(Object.entries(close.facts)),
      atTransfer,
      events,
      nftTransfers: rows as EsNftTx[],
      startBlock: o.startBlock,
      endBlock: o.endBlock,
      endTs: o.endTs,
    });
    out.movements.push(...timeline.movements);
    // Owed principal is part of the position quantity: the collectible amount shown apart is what remains (fees).
    const counted = (side: "opening" | "closing", k: string, owed: bigint) => {
      out[side][k] = (out[side][k] ?? BigInt(0)) + owed;
      const x = out.status.get(k)?.[side];
      if (x && x.collectible !== undefined && x.collectible !== null) x.collectible = x.collectible > owed ? x.collectible - owed : BigInt(0);
    };
    for (const [k, owed] of timeline.owedAtEnd) counted("closing", k, owed);
    for (const [k, owed] of timeline.owedAtStart) counted("opening", k, owed);
    for (const [h, list] of timeline.collects) out.collects.set(h, list);
    const failedReads = [...new Set([...open.failed, ...close.failed, ...innerFailed])];
    out.coverage.push({
      key: "positions_checked",
      subject: "uniswap_v3",
      label: "Uniswap v3 positions checked",
      status: custody.length > 0 || failedReads.length > 0 || capped ? "partial" : "complete",
      detail: `${ids.size} position NFT(s) in the history, ${relevant.length} read at both blocks${custody.length > 0 ? `, ${custody.length} in unsupported custody` : ""}`,
      count: relevant.length,
      messages: [
        ...custody,
        ...(failedReads.length > 0 ? [`${failedReads.length} Uniswap v3 position(s) could not be read at a boundary block.`] : []),
        ...(capped ? [`Only ${MAX_UNISWAP_POSITIONS} of ${toCheck} Uniswap v3 positions to check were read: open ones and those moved in the period first, then the latest.`] : []),
      ],
    });
  } catch (e) {
    out.coverage.push({ key: "positions_checked", subject: "uniswap_v3", label: "Uniswap v3 positions checked", status: "unavailable", detail: `Could not be loaded: ${msg(e)}`, count: null, messages: [`Uniswap v3 positions could not be loaded (${msg(e)}). Liquidity deposits stay provisional outflows.`] });
  }

  return out;
}
