import { getAddress, isAddress } from "viem";
import { STAKING_ASSETS, STAKING_BY_KEY, stakingAssetInfo } from "@/lib/config/staking";
import { CORE_ASSETS, ETH_KEY, WETH_ADDRESS, isRebasing, tokenPriceId } from "@/lib/config/tokens";
import { VENUES } from "@/lib/config/venues";
import { D } from "@/lib/decimal";
import { env, requireEnv } from "@/lib/env";
import { Etherscan } from "@/lib/providers/etherscan";
import { bucket, fetchPrices } from "@/lib/providers/llama";
import { balancesAt, counterpartyTypes, makeRpcClient, resolveEns, stakingReadsAt } from "@/lib/providers/rpc";
import { APP_VERSION } from "@/lib/version";
import type { AssetInfo, CounterpartyType, CoverageCheck, Report, Scope } from "@/lib/types";
import { groupAndClassify } from "./classify";
import { computeReport, type PriceBook, type PriceQuote } from "./compute";
import { MAX_DISCOVERY_ROWS, discoverTokens, discoveryCoverage, isCandidate, splitByPrice, type ExcludedToken } from "./discovery";
import { normalize } from "./normalize";
import { type StakingRates, withConversionEstimates } from "./staking";

/** An error caused by the request itself (shown to the user as-is). */
export class UserError extends Error {}

export interface ReportRequest {
  address: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  scope: Scope;
}

const MIN_PRICE_CONFIDENCE = 0.9;
const MAX_COUNTERPARTY_LOOKUPS = 400;

function rpcUrlFrom(endpoint: string): string {
  return endpoint.startsWith("http") ? endpoint : `https://eth-mainnet.g.alchemy.com/v2/${endpoint}`;
}

export async function generateReport(req: ReportRequest): Promise<Report> {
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
    es.txlist(w, from, endBlock, settled),
    es.txlistInternal(w, from, endBlock, settled),
    es.tokentx(w, from, endBlock, settled),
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

  // ---------- Prices ----------
  const coreMap = new Map(CORE_ASSETS.map((a) => [a.key, a]));
  const candidates = [...discovered.entries()]
    .filter(([k, d]) => !coreMap.has(k) && !STAKING_BY_KEY.has(k) && isCandidate(d, isRebasing(k, d.meta.symbol)))
    .map(([k]) => k);
  coverage.push(discoveryCoverage(history && { rows: history.rows.length, complete: history.complete, error: history.error }, candidates.length));
  const priceIdOf = (k: string) => coreMap.get(k)?.priceId ?? tokenPriceId(k);
  // Staking and savings tokens are always read (both scopes); the underlying is priced too, for estimates.
  const underlyingChain = (k: string): string[] => {
    const st = STAKING_BY_KEY.get(k);
    return st ? [st.underlying, ...underlyingChain(st.underlying)] : [];
  };

  const requests = new Map<string, Set<number>>();
  const want = (asset: string, ts: number) => {
    const id = priceIdOf(asset);
    if (!requests.has(id)) requests.set(id, new Set());
    requests.get(id)!.add(bucket(ts));
  };
  for (const k of [...coreMap.keys(), ...candidates, ...STAKING_BY_KEY.keys()]) {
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
  for (const st of STAKING_ASSETS) universe.set(st.key, stakingAssetInfo(st));
  const unpriced: Map<string, ExcludedToken> = split.excluded;
  const market = (asset: string, ts: number): PriceQuote | null => {
    const a = universe.get(asset);
    if (!a) return null;
    const p = priceMap.get(a.priceId)?.get(bucket(ts));
    return p ? { price: new D(p.price), ts: p.ts, confidence: p.confidence } : null;
  };

  // ---------- Exact balances at both boundaries ----------
  const assetList = [...universe.values()];
  const [openRead, closeRead] = await Promise.all([
    balancesAt(client, wallet as `0x${string}`, assetList, startBlock),
    balancesAt(client, wallet as `0x${string}`, assetList, endBlock),
  ]);
  const opening = openRead.balances;
  const closing = closeRead.balances;
  const unreadNotes: string[] = [];
  const unsupported = new Set<string>();
  for (const [read, block] of [[openRead, startBlock], [closeRead, endBlock]] as const) {
    for (const k of read.unread) {
      const a = universe.get(k);
      if (a && !a.core) {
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
  for (const k of unsupported) {
    const a = universe.get(k)!;
    const d = discovered.get(k);
    universe.delete(k);
    delete opening[k];
    delete closing[k];
    unpriced.set(k, {
      symbol: a.symbol,
      name: a.name,
      decimals: a.decimals,
      exclusionReason: "unsupported",
      ...(history?.complete && d ? { openingQty: d.openingQty, closingQty: d.closingQty } : {}),
    });
  }
  // ---------- Conversion rates of the staking and savings tokens held or moved ----------
  const movedAssets = new Set(n.movements.map((m) => m.asset));
  const activeStaking = STAKING_ASSETS.filter(
    (st) => universe.has(st.key) && ((opening[st.key] ?? BigInt(0)) !== BigInt(0) || (closing[st.key] ?? BigInt(0)) !== BigInt(0) || movedAssets.has(st.key)),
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
  const quote = withConversionEstimates(market, stakingRates, { startTs, endTs }, MIN_PRICE_CONFIDENCE);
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
  const draft = groupAndClassify(n, { wallet: w, universe: universeKeys, symbolOf, counterpartyType: () => "unknown" });
  const lookup = new Set<string>();
  for (const g of draft) {
    if (g.category !== "TRANSFER_IN" && g.category !== "TRANSFER_OUT") continue;
    for (const l of g.legs) if (l.counterparty.startsWith("0x") && !VENUES[l.counterparty]) lookup.add(l.counterparty);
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
    if (types[a]) return types[a];
    if (VENUES[a] || a === WETH_ADDRESS || coreMap.has(a)) return "contract";
    return "unknown";
  };

  const groups = groupAndClassify(n, { wallet: w, universe: universeKeys, symbolOf, counterpartyType });

  return computeReport({
    scope: req.scope,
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
