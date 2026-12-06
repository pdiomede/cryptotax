import { getAddress, isAddress } from "viem";
import { STAKING_BY_KEY, ZERO_ADDRESS, stakingAssetInfo, type StakingAsset } from "@/lib/config/staking";
import { CORE_ASSETS, ETH_KEY, WETH_ADDRESS, isRebasing, priceIdOf as basePriceIdOf, tokenPriceId } from "@/lib/config/tokens";
import { VENUES } from "@/lib/config/venues";
import { D } from "@/lib/decimal";
import { env, requireEnv } from "@/lib/env";
import { Etherscan } from "@/lib/providers/etherscan";
import { bucket, fetchPrices } from "@/lib/providers/llama";
import { balancesAt, counterpartyTypes, makeRpcClient, resolveEns, stakingReadsAt } from "@/lib/providers/rpc";
import { APP_VERSION } from "@/lib/version";
import { type FxSeries, loadEcbRates } from "@/lib/providers/ecb";
import type { AssetInfo, CostMethod, CounterpartyType, CoverageCheck, Report, Scope } from "@/lib/types";
import { SCHEMA_VERSION } from "@/lib/snapshot";
import { type HistoryRun, cachedHistory, historyKey, storeHistory } from "./history";
import type { Lot } from "./lots";
import { groupAndClassify } from "./classify";
import { applyIntents, intentCandidates, readReceipts } from "./intents";
import { computeReport, type PositionExtra, type PriceBook, type PriceQuote } from "./compute";
import { MAX_DISCOVERY_ROWS, discoverTokens, discoveryCoverage, isCandidate, splitByPrice, unreadableToken, type ExcludedToken } from "./discovery";
import { normalize } from "./normalize";
import { isDebtLike, splitRegistry } from "./positions";
import { findPositions } from "./positionsReport";
import { type StakingRates, withConversionEstimates } from "./staking";

/** An error caused by the request itself (shown to the user as-is). */
export class UserError extends Error {}

export interface ReportRequest {
  address: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  scope: Scope;
  /** Cost basis method (default FIFO). */
  costMethod?: CostMethod;
}

/** Internal options: the cost basis history run is the same engine over the earlier period. */
interface ReportOptions {
  /** false: do not replay the history (the history run itself). */
  history?: boolean;
  /** Most rows per Etherscan list (the history run stops beyond it). */
  maxRows?: number;
  /** Filled with the closing lots of the run. */
  captureLots?: { lots?: Map<string, Lot[]> };
  /** EUR rates already loaded by the outer run. */
  fx?: FxSeries | null;
}

/** Most rows per list in the history replay; a larger history falls back to start-date prices. */
const MAX_HISTORY_ROWS = 20_000;

const dayOf = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** Error text without URLs (an RPC URL can carry an API key). */
const safeMessage = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0].replace(/https?:\/\/\S+/g, "<url>").slice(0, 200);

const MIN_PRICE_CONFIDENCE = 0.9;
/** Most candidate tokens checked against the Morpho vault factories. */
const MAX_VAULT_CHECKS = 300;
const MAX_COUNTERPARTY_LOOKUPS = 400;

function rpcUrlFrom(endpoint: string): string {
  return endpoint.startsWith("http") ? endpoint : `https://eth-mainnet.g.alchemy.com/v2/${endpoint}`;
}

export async function generateReport(req: ReportRequest, opts: ReportOptions = {}): Promise<Report> {
  const es = new Etherscan(requireEnv("ETHERSCAN_API"), 1, Number(env("ETHERSCAN_RPS") || 3));
  const client = makeRpcClient(rpcUrlFrom(requireEnv("ALCHEMY_ENDPOINT")));
  const coverage: CoverageCheck[] = [];

  // ---------- Wallet ----------
  const input = req.address.trim();
  let wallet: string;
  let ensName: string | null = null;
  if (isAddress(input, { strict: false })) {
    wallet = getAddress(input.toLowerCase());
  } else if (/\.eth$/i.test(input)) {
    const resolved = await resolveEns(client, input);
    if (!resolved) throw new UserError(`Could not resolve the ENS name ${input}.`);
    wallet = resolved;
    ensName = input.toLowerCase();
  } else {
    throw new UserError("Enter a valid Ethereum address (0x...) or an ENS name.");
  }
  const w = wallet.toLowerCase();

  // ---------- Period boundaries (UTC) ----------
  const now = Math.floor(Date.now() / 1000);
  const startTs = Date.parse(`${req.startDate}T00:00:00Z`) / 1000;
  const requestedEndTs = Date.parse(`${req.endDate}T23:59:59Z`) / 1000;
  if (!Number.isFinite(startTs) || !Number.isFinite(requestedEndTs)) throw new UserError("Invalid dates.");
  if (startTs > requestedEndTs) throw new UserError("The start date must be on or before the end date.");
  if (startTs >= now) throw new UserError("The start date is in the future.");
  // A period that ends today stops at the effective cutoff (partial period, shown in the report).
  const endTs = Math.min(requestedEndTs, now - 120);
  const settled = endTs < now - 3600; // old enough to cache safely
  const [startBlock, endBlock] = await Promise.all([
    es.blockAtOrBefore(startTs, startTs < now - 3600),
    es.blockAtOrBefore(endTs, settled),
  ]);

  // ---------- Flows inside the period ----------
  const from = startBlock + 1;
  let beaconError: string | null = null;
  const [txs, internals, tokenTransfers, beacon, startBlockHash, endBlockHash] = await Promise.all([
    es.txlist(w, from, endBlock, settled, opts.maxRows),
    es.txlistInternal(w, from, endBlock, settled, opts.maxRows),
    es.tokentx(w, from, endBlock, settled, opts.maxRows),
    es.beaconWithdrawals(w, from, endBlock, settled).catch((err: Error) => {
      beaconError = err.message;
      return [];
    }),
    blockHash(client, startBlock),
    blockHash(client, endBlock),
  ]);
  // The list helper pages through every 10,000-row window or throws, so reaching here means complete.
  coverage.push({
    key: "etherscan_lists",
    label: "Etherscan lists fully paginated",
    status: "complete",
    detail: `txlist ${txs.length}, txlistinternal ${internals.length}, tokentx ${tokenTransfers.length} rows`,
    count: txs.length + internals.length + tokenTransfers.length,
    messages: [],
  });
  coverage.push(
    beaconError
      ? {
          key: "beacon_withdrawals",
          label: "Beacon withdrawals loaded",
          status: "unavailable",
          detail: `Could not be loaded: ${beaconError}`,
          count: null,
          messages: [`Beacon chain withdrawals could not be loaded (${beaconError}). If the wallet receives staking withdrawals they will show as an unreconciled ETH difference.`],
        }
      : {
          key: "beacon_withdrawals",
          label: "Beacon withdrawals loaded",
          status: "complete",
          detail: beacon.length === 0 ? "Loaded, no withdrawals in the period" : `${beacon.length} withdrawals loaded`,
          count: beacon.length,
          messages: [],
        },
  );
  const n = normalize(w, { txs, internals, tokenTransfers, beacon });

  // ---------- Token discovery ----------
  // All scope: every token the wallet ever received or sent up to the start block, so a
  // holding with no activity in the period is still found. Core scope reads the core
  // assets on-chain and needs only the period transfers for the other tokens.
  const history =
    req.scope === "all" ? await es.tokentxHistory(w, startBlock, startTs < now - 3600, MAX_DISCOVERY_ROWS) : null;
  const discovered = discoverTokens(w, history?.rows ?? [], tokenTransfers);

  // ---------- DeFi positions (Aave V3, ERC-4626 vaults, Morpho Blue, Uniswap v3) ----------
  const coreMap = new Map(CORE_ASSETS.map((a) => [a.key, a]));
  const preCandidates = [...discovered.entries()]
    .filter(([k, d]) => !coreMap.has(k) && !STAKING_BY_KEY.has(k) && isCandidate(d, isRebasing(k)))
    .map(([k]) => k);
  const found = await findPositions({
    es,
    client,
    wallet: w,
    startBlock,
    endBlock,
    endTs,
    discovered,
    vaultCandidates: preCandidates.filter((k) => !discovered.get(k)?.nonStandard).slice(0, MAX_VAULT_CHECKS),
    cacheHistory: settled,
    cachePeriod: settled,
  });
  const registry = new Map<string, StakingAsset>(STAKING_BY_KEY);
  for (const e of found.entries) registry.set(e.key, e);
  coverage.push(...found.coverage);
  if (found.movements.length > 0) {
    n.movements.push(...found.movements);
    n.movements.sort((a, b) => a.block - b.block || a.txIndex - b.txIndex);
  }
  // A token that looks like a debt token and is not a verified Aave V3 one is kept out of the assets.
  const debtLike = new Set(preCandidates.filter((k) => isDebtLike(registry, k, discovered.get(k)!.meta)));

  // ---------- Prices ----------
  const candidates = preCandidates.filter((k) => !registry.has(k) && !debtLike.has(k));
  coverage.push(discoveryCoverage(history && { rows: history.rows.length, complete: history.complete, error: history.error }, candidates.length));
  const priceIdOf = (k: string): string => {
    const st = registry.get(k);
    return st ? stakingAssetInfo(st).priceId : basePriceIdOf(k);
  };
  // Staking tokens and positions are always read (both scopes); the underlying is priced too, for estimates.
  const underlyingChain = (k: string, depth = 0): string[] => {
    const st = registry.get(k);
    return st && depth < 4 ? [st.underlying, ...underlyingChain(st.underlying, depth + 1)] : [];
  };

  const requests = new Map<string, Set<number>>();
  const want = (asset: string, ts: number) => {
    const id = priceIdOf(asset);
    if (!requests.has(id)) requests.set(id, new Set());
    requests.get(id)!.add(bucket(ts));
  };
  for (const k of [...coreMap.keys(), ...candidates, ...registry.keys()]) {
    for (const x of [k, ...underlyingChain(k)]) {
      want(x, startTs);
      want(x, endTs);
    }
  }
  for (const m of n.movements) for (const x of [m.asset, ...underlyingChain(m.asset)]) want(x, m.ts);
  for (const meta of n.txMeta.values()) if (meta.gasWei > BigInt(0)) want(ETH_KEY, meta.ts);

  const priceMap = await fetchPrices(requests, { cacheBefore: now - 86400 });

  // ---------- Universe: core assets + tokens with a reliable price ----------
  const split = splitByPrice(candidates, discovered, (k) => [...(priceMap.get(tokenPriceId(k))?.values() ?? [])].map((p) => p.confidence), {
    minConfidence: MIN_PRICE_CONFIDENCE,
    isRebasing,
    // Transfer-derived quantities are only meaningful when the whole history was loaded.
    withQuantities: !!history?.complete,
  });
  const universe = new Map<string, AssetInfo>(coreMap);
  for (const a of split.assets) universe.set(a.key, a);
  const unpriced: Map<string, ExcludedToken> = split.excluded;
  for (const k of debtLike) {
    const d = discovered.get(k)!;
    unpriced.set(k, { ...d.meta, exclusionReason: "unsupported" });
  }
  // Liabilities are tracked on their own and never enter the assets.
  const liabAssets = splitRegistry(registry, universe);
  const market = (asset: string, ts: number): PriceQuote | null => {
    // The underlying of a position may sit outside the universe (it is priced for the estimate anyway).
    const id = universe.get(asset)?.priceId ?? priceIdOf(asset);
    const p = priceMap.get(id)?.get(bucket(ts));
    return p ? { price: new D(p.price), ts: p.ts, confidence: p.confidence } : null;
  };

  // ---------- Exact balances at both boundaries ----------
  // Synthetic positions (Morpho, Uniswap) have no balanceOf: their quantities come from the protocol reads.
  const readable = (a: AssetInfo) => a.key === ETH_KEY || !!a.address;
  const assetList = [...universe.values(), ...liabAssets.values()].filter(readable);
  const [openRead, closeRead] = await Promise.all([
    balancesAt(client, wallet as `0x${string}`, assetList, startBlock),
    balancesAt(client, wallet as `0x${string}`, assetList, endBlock),
  ]);
  const opening = { ...openRead.balances, ...found.opening };
  const closing = { ...closeRead.balances, ...found.closing };
  const unreadNotes: string[] = [];
  const unsupported = new Set<string>();
  for (const [read, block] of [[openRead, startBlock], [closeRead, endBlock]] as const) {
    for (const k of read.unread) {
      const a = universe.get(k);
      // A verified staking token or position stays listed, like a core asset, so its conversions stay linked.
      if (a && !a.core && !registry.has(k)) {
        // A non-core token whose balanceOf keeps failing (after retries): exclude it as unsupported.
        unsupported.add(k);
        unreadNotes.push(`${a.symbol}: the balance at block ${block} could not be read, so the token is excluded as unsupported.`);
      } else {
        unreadNotes.push(
          `${a?.symbol ?? k}: the balance at block ${block} could not be read from the archive node and is counted as 0. Build the report again.`,
        );
      }
    }
  }
  // A position or debt token whose balanceOf failed is a read failure in the positions table, never "not held" at 0.
  const positionStatus = new Map(found.status);
  const heldAt = (raw: bigint | undefined): PositionExtra => ({ status: (raw ?? BigInt(0)) > BigInt(0) ? "held" : "not_held" });
  for (const k of new Set([...openRead.unread, ...closeRead.unread])) {
    if (!registry.has(k) || positionStatus.has(k)) continue;
    positionStatus.set(k, {
      opening: openRead.unread.includes(k) ? { status: "read_failed" } : heldAt(opening[k]),
      closing: closeRead.unread.includes(k) ? { status: "read_failed" } : heldAt(closing[k]),
    });
  }
  for (const k of unsupported) {
    const a = universe.get(k)!;
    const d = discovered.get(k);
    universe.delete(k);
    delete opening[k];
    delete closing[k];
    unpriced.set(k, unreadableToken(a, d, !!history?.complete));
  }
  // ---------- Conversion rates of the staking and savings tokens held or moved ----------
  const movedAssets = new Set(n.movements.map((m) => m.asset));
  const activeStaking = [...registry.values()].filter(
    (st) =>
      !st.synthetic &&
      (universe.has(st.key) || liabAssets.has(st.key)) &&
      ((opening[st.key] ?? BigInt(0)) !== BigInt(0) || (closing[st.key] ?? BigInt(0)) !== BigInt(0) || movedAssets.has(st.key)),
  );
  const [openRates, closeRates] = await Promise.all([
    stakingReadsAt(client, wallet as `0x${string}`, activeStaking, startBlock),
    stakingReadsAt(client, wallet as `0x${string}`, activeStaking, endBlock),
  ]);
  const stakingRates = new Map<string, StakingRates>(
    activeStaking.map((st) => [
      st.key,
      {
        opening: openRates.facts[st.key] ?? null,
        closing: closeRates.facts[st.key] ?? null,
        failed: { opening: openRates.failed.includes(st.key), closing: closeRates.failed.includes(st.key) },
      },
    ]),
  );
  for (const [k, r] of found.rates) stakingRates.set(k, r);
  const quote = withConversionEstimates(market, stakingRates, { startTs, endTs }, MIN_PRICE_CONFIDENCE, registry);
  const prices: PriceBook = { at: (asset, ts) => quote(asset, ts)?.price ?? null, quote };

  coverage.push({
    key: "balances",
    label: "Balances read at both blocks",
    status: unreadNotes.length === 0 ? "complete" : "partial",
    detail: unreadNotes.length === 0 ? `${assetList.length * 2} balances read` : `${unreadNotes.length} of ${assetList.length * 2} balances could not be read`,
    count: assetList.length * 2 - unreadNotes.length,
    messages: unreadNotes,
  });

  // ---------- Counterparty type (EOA vs contract) for one-way flows ----------
  const universeKeys = new Set(universe.keys());
  const symbolOf = (k: string) => universe.get(k)?.symbol ?? n.tokens.get(k)?.symbol ?? "?";
  const liabilityKeys = new Set(liabAssets.keys());
  const classifyCtx = { wallet: w, universe: universeKeys, symbolOf, registry, liabilities: liabilityKeys, collects: found.collects };
  const draft = groupAndClassify(n, { ...classifyCtx, counterpartyType: () => "unknown" });
  const lookup = new Set<string>();
  for (const g of draft) {
    if (g.category !== "TRANSFER_IN" && g.category !== "TRANSFER_OUT") continue;
    for (const l of g.legs) if (l.counterparty.startsWith("0x") && l.counterparty !== ZERO_ADDRESS && !VENUES[l.counterparty]) lookup.add(l.counterparty);
  }
  let toCheck = [...lookup];
  const capped = toCheck.length > MAX_COUNTERPARTY_LOOKUPS;
  if (capped) toCheck = toCheck.slice(0, MAX_COUNTERPARTY_LOOKUPS);
  const types = await counterpartyTypes(client, toCheck);
  const failedChecks = toCheck.filter((a) => types[a] === "unknown").length;
  coverage.push({
    key: "counterparty_check",
    label: "Counterparty EOA or contract check",
    status: capped || failedChecks > 0 ? "partial" : "complete",
    detail: lookup.size === 0 ? "No one-way transfers to check" : capped ? `Capped: ${MAX_COUNTERPARTY_LOOKUPS} of ${lookup.size} checked` : `${toCheck.length - failedChecks} of ${lookup.size} checked`,
    count: toCheck.length - failedChecks,
    messages: [
      ...(capped ? [`Only the first ${MAX_COUNTERPARTY_LOOKUPS} of ${lookup.size} counterparties were checked for EOA vs contract.`] : []),
      ...(failedChecks > 0 ? [`${failedChecks} counterparty checks failed; those transfers are flagged as not checked.`] : []),
    ],
  });
  const counterpartyType = (a: string): CounterpartyType => {
    // A mint or burn (0x0) is a token contract acting, never a wallet, though 0x0 has no code.
    if (a === ZERO_ADDRESS) return "contract";
    if (types[a]) return types[a];
    if (VENUES[a] || a === WETH_ADDRESS || coreMap.has(a)) return "contract";
    return "unknown";
  };

  const groups = groupAndClassify(n, { ...classifyCtx, counterpartyType });

  // ---------- Intent swaps: link CoW Swap ETH orders, name the venue of solver fills ----------
  const intentHashes = intentCandidates(groups, w);
  const settledHash = new Set(groups.filter((g) => g.ts < now - 3600).map((g) => g.hash));
  const read = intentHashes.length > 0 ? await readReceipts(client, intentHashes, (h) => settledHash.has(h), w) : { receipts: new Map(), fusionInput: new Map(), capped: 0 };
  coverage.push(applyIntents(groups, read.receipts, w, { capped: read.capped, fusionInput: read.fusionInput }));

  // ---------- Cost basis from the full wallet history, EUR rates ----------
  const costMethod: CostMethod = req.costMethod ?? "fifo";
  const firstTs = opts.history === false ? null : await es.firstActivityTs(w, startBlock, startTs < now - 3600);
  const firstDay = firstTs !== null ? dayOf(firstTs) : null;
  const fx = opts.fx !== undefined ? opts.fx : await loadEcbRates(firstDay && firstDay < req.startDate ? firstDay : req.startDate, dayOf(endTs), settled);
  let openingLots: Map<string, Lot[]> | undefined;
  if (opts.history !== false) {
    const label = "Cost basis from the full wallet history";
    if (firstDay === null || firstDay >= req.startDate) {
      openingLots = new Map();
      coverage.push({ key: "basis_history", label, status: "skipped", detail: "No activity before the start date", count: 0, messages: [] });
    } else {
      const until = addDays(req.startDate, -1);
      // The replayed window is settled: its closing lots are cached (only with EUR rates, so a
      // run without them never fixes missing EUR costs in the cache).
      const cacheable = !!fx && Date.parse(`${until}T23:59:59Z`) / 1000 < now - 3600;
      const key = historyKey({ wallet: w, scope: req.scope, method: costMethod, from: firstDay, to: until, version: APP_VERSION, schema: SCHEMA_VERSION });
      try {
        let run: HistoryRun | undefined = cacheable ? await cachedHistory(key) : undefined;
        if (!run) {
          const capture: { lots?: Map<string, Lot[]> } = {};
          const hist = await generateReport(
            { address: w, startDate: firstDay, endDate: until, scope: req.scope, costMethod },
            { history: false, maxRows: MAX_HISTORY_ROWS, captureLots: capture, fx },
          );
          run = { lots: capture.lots ?? new Map(), txCount: hist.summary.txCount, assetsReconciled: hist.summary.assetsReconciled, assetsTracked: hist.summary.assetsTracked };
          if (cacheable) await storeHistory(key, run);
        }
        openingLots = run.lots;
        const s = run;
        const ok = s.assetsReconciled === s.assetsTracked;
        coverage.push({
          key: "basis_history",
          label,
          status: ok ? "complete" : "partial",
          detail: `Replayed ${firstDay} to ${until}: ${s.txCount} transactions, ${s.assetsReconciled} of ${s.assetsTracked} assets reconcile`,
          count: s.txCount,
          messages: ok ? [] : ["Some assets do not reconcile in the history before the start: their opening lots are topped up or trimmed to the on-chain balance, and the top-up uses the start-date price."],
        });
      } catch (err) {
        coverage.push({
          key: "basis_history",
          label,
          status: "partial",
          detail: "History could not be replayed",
          count: null,
          messages: [`The wallet's history before the start could not be replayed (${safeMessage(err)}): opening lots use the start-date price.`],
        });
      }
    }
    coverage.push({
      key: "fx_rates",
      label: "EUR/USD reference rates (ECB)",
      status: fx ? "complete" : "unavailable",
      detail: fx ? `${fx.count} daily fixings loaded` : "Could not be loaded",
      count: fx?.count ?? null,
      messages: fx ? [] : ["The ECB EUR/USD rates could not be loaded: the tax figures show USD only."],
    });
  }

  return computeReport({
    scope: req.scope,
    costMethod,
    fx: fx ? (ts: number) => fx.usdPerEur(ts) : undefined,
    fxFixingDay: fx ? (ts: number) => fx.fixingDay(ts) : undefined,
    openingLots,
    captureLots: opts.captureLots,
    meta: {
      version: APP_VERSION,
      generatedAt: new Date().toISOString(),
      wallet,
      ensName,
      chain: "Ethereum mainnet",
      startDate: req.startDate,
      endDate: req.endDate,
      startTs,
      endTs,
      requestedEndTs,
      startBlock,
      endBlock,
      startBlockHash,
      endBlockHash,
    },
    assets: universe,
    unpricedTokens: unpriced,
    groups,
    opening,
    closing,
    prices,
    counterpartyType,
    coverage,
    stakingRates,
    registry,
    liabilities: {
      assets: liabAssets,
      opening: Object.fromEntries([...liabAssets.keys()].map((k) => [k, opening[k] ?? BigInt(0)])),
      closing: Object.fromEntries([...liabAssets.keys()].map((k) => [k, closing[k] ?? BigInt(0)])),
    },
    positionStatus,
  });
}

/** Block hash from the archive node, so the snapshot pins the exact chain state. Null if the node fails. */
async function blockHash(client: ReturnType<typeof makeRpcClient>, block: number): Promise<string | null> {
  try {
    return (await client.getBlock({ blockNumber: BigInt(block) })).hash ?? null;
  } catch {
    return null;
  }
}
