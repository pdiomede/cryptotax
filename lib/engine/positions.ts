// DeFi positions: registry entries for Aave V3, ERC-4626 vaults, Morpho Blue and Uniswap v3,
// the synthetic movements built from protocol events, and the matcher that links position
// legs to the asset legs of the same transaction. Pure functions (the reads live in providers).
import { AAVE_V3, MORPHO, NFT_CUSTODIANS, UNISWAP_V3, morphoKey, uniswapKey } from "@/lib/config/positions";
import { ZERO_ADDRESS, kindOf, stakingAssetInfo, type Registry, type StakingAsset } from "@/lib/config/staking";
import { ETH_KEY, WETH_ADDRESS } from "@/lib/config/tokens";
import { fromRaw } from "@/lib/decimal";
import type { AssetInfo, EsLog, EsNftTx, Leg, Movement, PositionLink, PositionStatus } from "@/lib/types";
import type { AaveReserve, MorphoFacts, MorphoParams, UniswapFacts, VaultInfo } from "@/lib/providers/positions";

const ZERO = BigInt(0);
const lc = (s: string) => (s || "").toLowerCase();
type Meta = { symbol: string; decimals: number };

// ---------- Assets and liabilities ----------

/** Debt tokens of lending markets outside the registry (other markets): never valued as assets. */
const DEBT_TOKEN_HINT = /debt/i;

/** A token that looks like a debt token and is not a verified registry entry: excluded as unsupported. */
export const isDebtLike = (registry: Registry, key: string, meta: { symbol: string; name: string }) =>
  !registry.has(key) && (DEBT_TOKEN_HINT.test(meta.symbol) || DEBT_TOKEN_HINT.test(meta.name));

/**
 * Puts every registry entry on its side: positions join the asset universe, liabilities go to
 * their own map and are removed from the universe even if a price made them look like assets.
 */
export function splitRegistry(registry: Registry, universe: Map<string, AssetInfo>): Map<string, AssetInfo> {
  const liabilities = new Map<string, AssetInfo>();
  for (const st of registry.values()) {
    if (st.liability) {
      liabilities.set(st.key, stakingAssetInfo(st));
      universe.delete(st.key);
    } else universe.set(st.key, stakingAssetInfo(st));
  }
  return liabilities;
}

// ---------- Registry entries ----------

/** aToken, variable debt and stable debt entries for the reserves the wallet touched. */
export function aaveEntries(reserves: AaveReserve[], touched: Set<string>, metaOf: (address: string) => Meta | undefined): StakingAsset[] {
  const out: StakingAsset[] = [];
  for (const r of reserves) {
    const u = metaOf(r.asset);
    if (!u) continue;
    const base = { underlying: r.asset, underlyingSymbol: u.symbol, underlyingDecimals: u.decimals, decimals: u.decimals, protocol: AAVE_V3.protocol, positionId: r.asset };
    if (touched.has(r.aToken)) {
      out.push({
        ...base,
        key: r.aToken,
        symbol: metaOf(r.aToken)?.symbol ?? `a${u.symbol}`,
        name: `Aave V3 supplied ${u.symbol}`,
        read: { kind: "aave", pool: AAVE_V3.pool, indexFn: "getReserveNormalizedIncome" },
        rateSource: "aToken.scaledBalanceOf + Pool.getReserveNormalizedIncome",
        // The gateway takes aWETH back when the user withdraws ETH (the current gateway or an earlier one).
        convertVia: [AAVE_V3.wethGateway, ...AAVE_V3.wethGatewaysPast],
        kind: "aave_supply",
      });
    }
    for (const [debt, variable] of [[r.variableDebt, true], [r.stableDebt, false]] as const) {
      if (!touched.has(debt) || debt === ZERO_ADDRESS) continue;
      out.push({
        ...base,
        key: debt,
        symbol: metaOf(debt)?.symbol ?? `${variable ? "variable" : "stable"}Debt${u.symbol}`,
        name: `Aave V3 ${variable ? "variable" : "stable"} debt ${u.symbol}`,
        read: variable ? { kind: "aave", pool: AAVE_V3.pool, indexFn: "getReserveNormalizedVariableDebt" } : { kind: "computed" },
        rateSource: variable ? "debtToken.scaledBalanceOf + Pool.getReserveNormalizedVariableDebt" : "stableDebtToken.balanceOf (no share evidence)",
        convertVia: [],
        kind: "aave_debt",
        liability: true,
      });
    }
  }
  return out;
}

export function vaultEntry(v: VaultInfo, meta: Meta, underlyingSymbol: string): StakingAsset {
  return {
    key: v.key,
    symbol: meta.symbol,
    name: `${meta.symbol} (${v.source})`,
    underlying: v.asset,
    underlyingSymbol,
    underlyingDecimals: v.assetDecimals,
    decimals: meta.decimals,
    read: { kind: "rate", rateFn: "convertToAssets" },
    rateSource: `${meta.symbol}.convertToAssets (ERC-4626, ${v.source} factory)`,
    convertVia: [v.key],
    kind: "vault",
    protocol: `ERC-4626 (${v.source})`,
    positionId: v.key,
  };
}

const pct = (lltv: bigint) => `${Number(lltv / BigInt(10) ** BigInt(14)) / 100}%`;

/** Supply, collateral and borrow sides of a Morpho Blue market. */
export function morphoEntries(mp: MorphoParams, loan: Meta, coll: Meta): StakingAsset[] {
  const market = `${coll.symbol}/${loan.symbol} ${pct(mp.lltv)}`;
  const base = { protocol: MORPHO.protocol, positionId: mp.id, convertVia: [], synthetic: true as const, read: { kind: "computed" as const } };
  return [
    {
      ...base,
      key: morphoKey(mp.id, "supply"),
      symbol: `${loan.symbol} supplied`,
      name: `Morpho Blue ${market} supply`,
      underlying: mp.loanToken,
      underlyingSymbol: loan.symbol,
      underlyingDecimals: loan.decimals,
      decimals: loan.decimals,
      rateSource: "Morpho.position supplyShares x market totals (interest accrued to the block)",
      kind: "morpho_supply",
      assetId: `eip155:1/morpho:${mp.id}/supply`,
    },
    {
      ...base,
      key: morphoKey(mp.id, "collateral"),
      symbol: `${coll.symbol} collateral`,
      name: `Morpho Blue ${market} collateral`,
      underlying: mp.collateralToken,
      underlyingSymbol: coll.symbol,
      underlyingDecimals: coll.decimals,
      decimals: coll.decimals,
      rateSource: "Morpho.position collateral",
      kind: "morpho_collateral",
      assetId: `eip155:1/morpho:${mp.id}/collateral`,
    },
    {
      ...base,
      key: morphoKey(mp.id, "borrow"),
      symbol: `${loan.symbol} borrowed`,
      name: `Morpho Blue ${market} borrow`,
      underlying: mp.loanToken,
      underlyingSymbol: loan.symbol,
      underlyingDecimals: loan.decimals,
      decimals: loan.decimals,
      rateSource: "Morpho.position borrowShares x market totals (interest accrued to the block)",
      kind: "morpho_borrow",
      liability: true,
      assetId: `eip155:1/morpho:${mp.id}/borrow`,
    },
  ];
}

/** The two token sides of a Uniswap v3 position NFT. */
export function uniswapEntries(tokenId: string, token0: string, token1: string, m0: Meta, m1: Meta): StakingAsset[] {
  return ([0, 1] as const).map((side) => {
    const [u, m] = side === 0 ? [token0, m0] : [token1, m1];
    return {
      key: uniswapKey(tokenId, side),
      symbol: `${m.symbol} in #${tokenId}`,
      name: `Uniswap v3 position #${tokenId} (${m0.symbol}/${m1.symbol}), ${m.symbol} side`,
      underlying: u,
      underlyingSymbol: m.symbol,
      underlyingDecimals: m.decimals,
      decimals: m.decimals,
      read: { kind: "computed" },
      rateSource: "NonfungiblePositionManager.positions + pool slot0 (liquidity math)",
      convertVia: [],
      kind: "uniswap_v3",
      protocol: UNISWAP_V3.protocol,
      synthetic: true,
      positionId: tokenId,
      assetId: `eip155:1/erc721:${UNISWAP_V3.npm}/${tokenId}`,
    } satisfies StakingAsset;
  });
}

// ---------- Morpho Blue events ----------

const word = (data: string, i: number) => BigInt("0x" + (data.slice(2 + i * 64, 2 + (i + 1) * 64) || "0"));
const topicAddr = (t: string | undefined) => (t ? "0x" + t.slice(-40).toLowerCase() : "");
const num = (hexOrDec: string) => Number(hexOrDec.startsWith("0x") ? BigInt(hexOrDec) : hexOrDec);

export interface MorphoEvent {
  name: keyof typeof MORPHO.topics;
  id: string;
  hash: string;
  block: number;
  ts: number;
  logIndex: number;
  txIndex: number;
  assets: bigint;
  shares: bigint;
  /** Liquidate only. */
  seized: bigint;
  counterparty: string;
}

/** Parses Morpho Blue logs into the wallet's position events, sorted by block and log index. */
export function parseMorphoLogs(logs: EsLog[], wallet: string): MorphoEvent[] {
  const byTopic = new Map<string, keyof typeof MORPHO.topics>(Object.entries(MORPHO.topics).map(([k, v]) => [v, k as keyof typeof MORPHO.topics]));
  const seen = new Set<string>();
  const out: MorphoEvent[] = [];
  for (const l of logs) {
    const name = byTopic.get(lc(l.topics[0]));
    if (!name) continue;
    const key = `${lc(l.transactionHash)}:${num(l.logIndex)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const onBehalf = ["Supply", "Repay", "SupplyCollateral", "Liquidate"].includes(name) ? topicAddr(l.topics[3]) : topicAddr(l.topics[2]);
    if (onBehalf !== lc(wallet)) continue;
    const d = l.data;
    let assets = ZERO;
    let shares = ZERO;
    let seized = ZERO;
    if (name === "Supply" || name === "Repay") [assets, shares] = [word(d, 0), word(d, 1)];
    else if (name === "Withdraw" || name === "Borrow") [assets, shares] = [word(d, 1), word(d, 2)];
    else if (name === "SupplyCollateral") assets = word(d, 0);
    else if (name === "WithdrawCollateral") assets = word(d, 1);
    else if (name === "Liquidate") {
      // repaidAssets, repaidShares, seizedAssets, badDebtAssets, badDebtShares
      assets = word(d, 0) + word(d, 3);
      shares = word(d, 1) + word(d, 4);
      seized = word(d, 2);
    }
    out.push({
      name,
      id: lc(l.topics[1]),
      hash: lc(l.transactionHash),
      block: num(l.blockNumber),
      ts: num(l.timeStamp),
      logIndex: num(l.logIndex),
      txIndex: num(l.transactionIndex || "0"),
      assets,
      shares,
      seized,
      // The Morpho contract is the counterparty (a contract), so an unlinked change stays a provisional contract flow.
      counterparty: MORPHO.blue,
    });
  }
  return out.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}

/**
 * Synthetic movements of the Morpho positions inside the period. Interest earned on the
 * supply side since the last event is added to the same transaction (from the event's own
 * assets per share), so a withdrawal that includes interest still links exactly.
 */
export function morphoMovements(events: MorphoEvent[], opening: Map<string, MorphoFacts | null>, startBlock: number, endBlock: number): Movement[] {
  const out: Movement[] = [];
  const state = new Map<string, { shares: bigint; tracked: bigint }>();
  for (const [id, f] of opening) state.set(id, { shares: f?.supplyShares ?? ZERO, tracked: f?.supplyAssets ?? ZERO });
  for (const e of events) {
    if (e.block <= startBlock || e.block > endBlock) continue;
    const st = state.get(e.id) ?? { shares: ZERO, tracked: ZERO };
    state.set(e.id, st);
    const mv = (side: "supply" | "collateral" | "borrow", delta: bigint) =>
      out.push({ hash: e.hash, block: e.block, ts: e.ts, txIndex: e.txIndex, asset: morphoKey(e.id, side), delta, counterparty: e.counterparty, source: "position" });
    if ((e.name === "Supply" || e.name === "Withdraw") && e.shares > ZERO && st.shares > ZERO) {
      const current = (st.shares * e.assets) / e.shares;
      const interest = current - st.tracked;
      // The event's assets are rounded to one unit (SharesMathLib), which moves this estimate of the whole position
      // by up to shares / event shares units. Interest inside that noise waits for a later event or the cutoff.
      const noise = st.shares / e.shares + st.tracked / e.shares + BigInt(2);
      if (interest > noise || interest < -noise) {
        mv("supply", interest);
        st.tracked += interest;
      }
    }
    switch (e.name) {
      case "Supply":
        mv("supply", e.assets);
        st.shares += e.shares;
        st.tracked += e.assets;
        break;
      case "Withdraw":
        mv("supply", -e.assets);
        st.shares -= e.shares;
        st.tracked -= e.assets;
        break;
      case "SupplyCollateral":
        mv("collateral", e.assets);
        break;
      case "WithdrawCollateral":
        mv("collateral", -e.assets);
        break;
      case "Borrow":
        mv("borrow", e.assets);
        break;
      case "Repay":
        mv("borrow", -e.assets);
        break;
      case "Liquidate":
        mv("borrow", -e.assets);
        if (e.seized > ZERO) mv("collateral", -e.seized);
        break;
    }
  }
  return out;
}

// ---------- Uniswap v3 events ----------

export interface UniswapEvent {
  name: "IncreaseLiquidity" | "DecreaseLiquidity" | "Collect";
  tokenId: string;
  hash: string;
  block: number;
  ts: number;
  txIndex: number;
  logIndex: number;
  liquidity: bigint;
  amount0: bigint;
  amount1: bigint;
}

export function parseUniswapLogs(logs: EsLog[]): UniswapEvent[] {
  const names = new Map<string, UniswapEvent["name"]>(Object.entries(UNISWAP_V3.topics).map(([k, v]) => [v, k as UniswapEvent["name"]]));
  const out: UniswapEvent[] = [];
  const seen = new Set<string>();
  for (const l of logs) {
    const name = names.get(lc(l.topics[0]));
    if (!name || lc(l.address) !== UNISWAP_V3.npm) continue;
    const key = `${lc(l.transactionHash)}:${num(l.logIndex)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const d = l.data;
    const base = { name, tokenId: BigInt(l.topics[1]).toString(), hash: lc(l.transactionHash), block: num(l.blockNumber), ts: num(l.timeStamp), txIndex: num(l.transactionIndex || "0"), logIndex: num(l.logIndex) };
    // Increase/Decrease: liquidity, amount0, amount1. Collect: recipient, amount0, amount1.
    out.push(name === "Collect" ? { ...base, liquidity: ZERO, amount0: word(d, 1), amount1: word(d, 2) } : { ...base, liquidity: word(d, 0), amount0: word(d, 1), amount1: word(d, 2) });
  }
  return out.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}

/** Collected amounts per transaction, used to link fees. */
export type Collects = Map<string, { tokenId: string; token0: string; token1: string; amount0: bigint; amount1: bigint }[]>;

export interface UniswapTimeline {
  movements: Movement[];
  collects: Collects;
  /** Principal removed from the liquidity but not collected by the end block, per side key. */
  owedAtEnd: Map<string, bigint>;
  /** Same at the start block (from the events before the start), part of the opening quantity. */
  owedAtStart: Map<string, bigint>;
}

/**
 * Synthetic movements of the wallet's Uniswap v3 positions. The position quantity of each
 * side is the principal in the liquidity plus principal removed but not yet collected.
 * Before each liquidity change the composition is re-measured from the event (amounts are
 * proportional to liquidity), and the difference is posted as a rebalance in its own group;
 * the closing facts give the last rebalance. Fees are what a collect pays beyond principal.
 */
export function uniswapMovements(o: {
  wallet: string;
  tokenIds: string[];
  opening: Map<string, UniswapFacts | null>;
  closing: Map<string, UniswapFacts | null>;
  /** Facts right after an NFT transfer in or out, keyed by `${tokenId}@${block}`. */
  atTransfer: Map<string, UniswapFacts | null>;
  events: UniswapEvent[];
  nftTransfers: EsNftTx[];
  startBlock: number;
  endBlock: number;
  endTs: number;
}): UniswapTimeline {
  const w = lc(o.wallet);
  const movements: Movement[] = [];
  const collects: Collects = new Map();
  const owedAtEnd = new Map<string, bigint>();
  const owedAtStart = new Map<string, bigint>();
  for (const id of o.tokenIds) {
    const f0 = o.opening.get(id);
    let owned = !!f0 && f0.owner === w;
    let token0 = f0?.token0 ?? o.closing.get(id)?.token0 ?? "";
    let token1 = f0?.token1 ?? o.closing.get(id)?.token1 ?? "";
    let L = owned ? f0!.liquidity : ZERO;
    // Principal removed before the start and not collected yet: the same rule as in the period (a collect pays
    // owed principal first), replayed on the earlier events, and never more than tokensOwed at the start.
    const owed: [bigint, bigint] = [ZERO, ZERO];
    if (owned) {
      for (const e of o.events) {
        if (e.tokenId !== id || e.block > o.startBlock) continue;
        for (const side of [0, 1] as const) {
          const amount = side === 0 ? e.amount0 : e.amount1;
          if (e.name === "DecreaseLiquidity") owed[side] += amount;
          else if (e.name === "Collect") owed[side] -= amount < owed[side] ? amount : owed[side];
        }
      }
      for (const side of [0, 1] as const) {
        const cap = side === 0 ? f0!.tokensOwed0 : f0!.tokensOwed1;
        if (owed[side] > cap) owed[side] = cap;
        if (owed[side] > ZERO) owedAtStart.set(uniswapKey(id, side), owed[side]);
      }
    }
    const tracked: [bigint, bigint] = owned ? [f0!.amount0 + owed[0], f0!.amount1 + owed[1]] : [ZERO, ZERO];
    const liq: [bigint, bigint] = owned ? [f0!.amount0, f0!.amount1] : [ZERO, ZERO];
    type Step = { block: number; ts: number; txIndex: number; hash: string; order: number; apply: () => void };
    const steps: Step[] = [];
    const push = (s: Omit<Step, "apply">, apply: () => void) => steps.push({ ...s, apply });
    const mv = (hash: string, block: number, ts: number, txIndex: number, side: 0 | 1, delta: bigint, counterparty: string) => {
      if (delta === ZERO) return;
      movements.push({ hash, block, ts, txIndex, asset: uniswapKey(id, side), delta, counterparty, source: "position" });
      tracked[side] += delta;
    };
    /** `noise`: raw units the measured composition may be off by; a change within it is not a rebalance. */
    const rebalanceTo = (hash: string, block: number, ts: number, txIndex: number, cur: [bigint, bigint], noise = ZERO) => {
      const h = `${hash}#rebalance-${id}`;
      for (const side of [0, 1] as const) {
        const d = cur[side] - liq[side];
        if (d <= noise && d >= -noise) continue;
        mv(h, block, ts, txIndex, side, d, "rebalance");
        liq[side] = cur[side];
      }
    };
    // Transfers of one block have no log index: if the wallet held the NFT before the block, it left first and came
    // back last (a helper contract such as V3Utils acting in between); otherwise it came in first.
    const transfers = o.nftTransfers
      .filter((t) => BigInt(t.tokenID).toString() === id && Number(t.blockNumber) > o.startBlock && Number(t.blockNumber) <= o.endBlock)
      .sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber));
    const heldBefore = new Map<number, boolean>();
    const inAndOut = new Map<number, number>();
    let holds = owned;
    for (const t of transfers) {
      const block = Number(t.blockNumber);
      if (!heldBefore.has(block)) heldBefore.set(block, holds);
      const dir = lc(t.to) === w ? 1 : lc(t.from) === w ? 2 : 0;
      inAndOut.set(block, (inAndOut.get(block) ?? 0) | dir);
      if (dir === 1) holds = true;
      else if (dir === 2) holds = false;
    }
    for (const t of transfers) {
      const block = Number(t.blockNumber);
      const from = lc(t.from);
      const to = lc(t.to);
      const hash = lc(t.hash);
      const base = { block, ts: Number(t.timeStamp), txIndex: Number(t.transactionIndex || 0), hash };
      const outFirst = heldBefore.get(block) === true && inAndOut.get(block) === 3;
      if (to === w) {
        push({ ...base, order: outFirst ? 1e9 + 1 : -1 }, () => {
          owned = true;
          const f = o.atTransfer.get(`${id}@${block}`);
          if (f) {
            token0 = f.token0;
            token1 = f.token1;
          }
          if (from === ZERO_ADDRESS || !f) return; // a mint: the IncreaseLiquidity in the same tx adds the principal
          L = f.liquidity;
          liq[0] = f.amount0;
          liq[1] = f.amount1;
          mv(hash, base.block, base.ts, base.txIndex, 0, f.amount0, from);
          mv(hash, base.block, base.ts, base.txIndex, 1, f.amount1, from);
        });
      } else if (from === w) {
        push({ ...base, order: outFirst ? -2 : 1e9 }, () => {
          if (to !== ZERO_ADDRESS) {
            // The facts are read at the end of the block: they describe the position at this transfer only if it
            // did not come back to the wallet in the same block.
            const f = o.atTransfer.get(`${id}@${block}`);
            if (f && f.owner !== w) rebalanceTo(hash, base.block, base.ts, base.txIndex, [f.amount0, f.amount1]);
            mv(hash, base.block, base.ts, base.txIndex, 0, -tracked[0], to);
            mv(hash, base.block, base.ts, base.txIndex, 1, -tracked[1], to);
          }
          owned = false;
          L = ZERO;
          liq[0] = liq[1] = owed[0] = owed[1] = ZERO;
        });
      }
    }
    for (const e of o.events) {
      if (e.tokenId !== id || e.block <= o.startBlock || e.block > o.endBlock) continue;
      push({ block: e.block, ts: e.ts, txIndex: e.txIndex, hash: e.hash, order: e.logIndex }, () => {
        if (!owned) return;
        const amounts: [bigint, bigint] = [e.amount0, e.amount1];
        if (e.name === "IncreaseLiquidity" || e.name === "DecreaseLiquidity") {
          // Amounts are proportional to the liquidity, so the position before the event held amount x L / dL. The pool
          // rounds each amount to one unit, so the estimate is off by up to L / dL units: a small dL measures nothing.
          if (L > ZERO && e.liquidity > ZERO) rebalanceTo(e.hash, e.block, e.ts, e.txIndex, [(amounts[0] * L) / e.liquidity, (amounts[1] * L) / e.liquidity], L / e.liquidity + BigInt(1));
          const sign = e.name === "IncreaseLiquidity" ? BigInt(1) : BigInt(-1);
          L += sign * e.liquidity;
          for (const side of [0, 1] as const) {
            liq[side] += sign * amounts[side];
            if (sign > ZERO) mv(e.hash, e.block, e.ts, e.txIndex, side, amounts[side], UNISWAP_V3.npm);
            else owed[side] += amounts[side]; // principal moves from the liquidity to tokens owed
          }
        } else {
          // Collect pays the owed principal first; the rest is fees.
          const paid: [bigint, bigint] = [ZERO, ZERO];
          for (const side of [0, 1] as const) {
            paid[side] = amounts[side] < owed[side] ? amounts[side] : owed[side];
            owed[side] -= paid[side];
            mv(e.hash, e.block, e.ts, e.txIndex, side, -paid[side], UNISWAP_V3.npm);
          }
          const list = collects.get(e.hash) ?? [];
          list.push({ tokenId: id, token0, token1, amount0: amounts[0] - paid[0], amount1: amounts[1] - paid[1] });
          collects.set(e.hash, list);
        }
      });
    }
    steps.sort((a, b) => a.block - b.block || a.order - b.order);
    for (const s of steps) s.apply();
    // Closing: re-measure the liquidity part at the end block.
    const f1 = o.closing.get(id);
    if (owned && f1 && f1.owner === w && L > ZERO) {
      rebalanceTo(`period-end`, o.endBlock, o.endTs, 1e9, [f1.amount0, f1.amount1]);
    }
    if (owned) for (const side of [0, 1] as const) if (owed[side] > ZERO) owedAtEnd.set(uniswapKey(id, side), owed[side]);
  }
  return { movements, collects, owedAtEnd, owedAtStart };
}

/** Status of a Uniswap v3 position NFT at a block: held by the wallet, by a known custodian (staking, lending), or neither. */
export function uniswapStatus(f: UniswapFacts | null | undefined, wallet: string, failed: boolean): PositionStatus {
  if (failed) return "read_failed";
  if (!f) return "not_held";
  if (f.owner === lc(wallet)) return "held";
  return NFT_CUSTODIANS[f.owner] ? "unsupported_custody" : "not_held";
}

/**
 * The custody note for a position NFT held by a staking or lending contract at either block,
 * or null. It names the amounts left out of the totals (the valuation gap) at the last block read.
 */
export function custodyNote(tokenId: string, facts: (UniswapFacts | null | undefined)[], metaOf?: (address: string) => Meta | undefined): string | null {
  const held = facts.filter((x): x is UniswapFacts => !!x && !!NFT_CUSTODIANS[x.owner]);
  if (held.length === 0) return null;
  const last = held[held.length - 1];
  const amount = (raw: bigint, token: string) => {
    const m = metaOf?.(token);
    return m ? `${fromRaw(raw, m.decimals).toFixed()} ${m.symbol}` : null;
  };
  const a0 = amount(last.amount0, last.token0);
  const a1 = amount(last.amount1, last.token1);
  const gap = a0 && a1 ? `; ${a0} and ${a1} in the liquidity are not counted` : "";
  return `Uniswap v3 position #${tokenId} is held by ${NFT_CUSTODIANS[last.owner]} (unsupported custody): read and listed, not counted${gap}.`;
}

/** Closing quantity of a Uniswap side as tracked: liquidity principal plus owed principal. Held only if the wallet owns the NFT. */
export function uniswapQty(f: UniswapFacts | null | undefined, wallet: string, side: 0 | 1, owedPrincipal = ZERO): bigint {
  if (!f || f.owner !== lc(wallet)) return ZERO;
  return (side === 0 ? f.amount0 : f.amount1) + owedPrincipal;
}

// ---------- Link matcher ----------

/** Wei of rounding allowed between an aToken mint or burn and the principal it moved. */
const ROUNDING = BigInt(2);

const POSITION_KINDS = new Set(["aave_supply", "vault", "morpho_supply", "morpho_collateral", "uniswap_v3"]);

/**
 * Links every leg of a transaction to a verified protocol action, or returns null so the
 * normal rules apply (a swap, a provisional outflow, an unlinked liability change).
 * A position leg needs mint or burn evidence (from 0x0 or to 0x0, a protocol event for the
 * synthetic positions) and an asset leg of its underlying (ETH counts for WETH).
 * `gross` (the unnetted movements) lets a batch of Aave legs on one underlying link (see matchAaveGross).
 */
export function matchLinks(legs: Leg[], liabilityLegs: Leg[], registry: Registry, collects: Collects | undefined, hash: string, gross?: Leg[]): PositionLink[] | null {
  return matchNet(legs, liabilityLegs, registry, collects, hash) ?? (gross && !collects?.get(hash)?.length ? matchAaveGross(legs, liabilityLegs, registry, gross) : null);
}

function matchNet(legs: Leg[], liabilityLegs: Leg[], registry: Registry, collects: Collects | undefined, hash: string): PositionLink[] | null {
  const positionLegs = legs.filter((l) => {
    const s = registry.get(l.asset);
    return !!s && POSITION_KINDS.has(kindOf(s));
  });
  const txCollects = collects?.get(hash) ?? [];
  if (positionLegs.length === 0 && liabilityLegs.length === 0 && txCollects.length === 0) return null;
  const rem = new Map<string, bigint>();
  for (const l of legs) if (!positionLegs.includes(l)) rem.set(l.asset, (rem.get(l.asset) ?? ZERO) + l.delta);
  const links: PositionLink[] = [];
  const underlyingOf = (s: StakingAsset) => [s.underlying, ...(s.underlying === WETH_ADDRESS ? [ETH_KEY] : [])];
  const pick = (s: StakingAsset, sign: 1 | -1) => underlyingOf(s).find((a) => (rem.get(a) ?? ZERO) * BigInt(sign) > ZERO);
  const take = (asset: string, qty: bigint) => rem.set(asset, (rem.get(asset) ?? ZERO) - qty);

  for (const p of positionLegs) {
    const s = registry.get(p.asset)!;
    const kind = kindOf(s);
    const protocol = s.protocol ?? "";
    const mintBurn = p.counterparty === ZERO_ADDRESS || s.convertVia.includes(p.counterparty);
    if (kind === "aave_supply" || kind === "morpho_supply") {
      if (kind === "aave_supply" && !mintBurn) return null;
      // Supply (asset out) or withdraw (asset in); the rest of the position leg is interest.
      const out = pick(s, -1);
      const inn = out ? undefined : pick(s, 1);
      const a = out ?? inn;
      if (!a) return null;
      const amount = rem.get(a)!;
      const principal = amount < ZERO ? -amount : amount;
      const interest = amount < ZERO ? p.delta - principal : p.delta + principal;
      if (interest < -ROUNDING) return null;
      take(a, amount);
      links.push({ kind: "convert", direction: amount < ZERO ? "in" : "out", asset: a, assetQty: principal, position: p.asset, positionQty: principal, interest, protocol });
    } else if (kind === "vault") {
      if (p.counterparty !== ZERO_ADDRESS) return null;
      const a = pick(s, p.delta > ZERO ? -1 : 1);
      if (!a) return null;
      // The underlying goes to or comes from the vault itself (or is minted or burned): a router or a wallet is not a deposit.
      const under = legs.find((l) => l.asset === a && !positionLegs.includes(l));
      if (!under || (under.counterparty !== ZERO_ADDRESS && !s.convertVia.includes(under.counterparty))) return null;
      const amount = rem.get(a)!;
      take(a, amount);
      const q = p.delta < ZERO ? -p.delta : p.delta;
      links.push({ kind: "convert", direction: p.delta > ZERO ? "in" : "out", asset: a, assetQty: amount < ZERO ? -amount : amount, position: p.asset, positionQty: q, interest: ZERO, protocol });
    } else {
      // Morpho collateral and Uniswap sides: the asset leg covers the position change exactly.
      const sign = p.delta > ZERO ? -1 : 1;
      const q = p.delta < ZERO ? -p.delta : p.delta;
      const a = underlyingOf(s).find((x) => (rem.get(x) ?? ZERO) * BigInt(sign) >= q);
      if (!a) return null;
      take(a, BigInt(sign) * q);
      links.push({ kind: "convert", direction: p.delta > ZERO ? "in" : "out", asset: a, assetQty: q, position: p.asset, positionQty: q, interest: ZERO, protocol });
    }
  }

  for (const d of liabilityLegs) {
    const s = registry.get(d.asset);
    if (!s) return null;
    const kind = kindOf(s);
    const protocol = s.protocol ?? "";
    if (kind === "aave_debt") {
      if (d.counterparty !== ZERO_ADDRESS) return null;
      const a = pick(s, 1) ?? pick(s, -1);
      if (!a) return null;
      const amount = rem.get(a)!;
      const principal = amount < ZERO ? -amount : amount;
      const interest = amount > ZERO ? d.delta - principal : d.delta + principal;
      if (interest < -ROUNDING) return null;
      take(a, amount);
      links.push({ kind: amount > ZERO ? "borrow" : "repay", direction: amount > ZERO ? "in" : "out", asset: a, assetQty: principal, position: d.asset, positionQty: principal, interest, protocol });
    } else {
      const sign = d.delta > ZERO ? 1 : -1;
      const q = d.delta < ZERO ? -d.delta : d.delta;
      const a = underlyingOf(s).find((x) => (rem.get(x) ?? ZERO) * BigInt(sign) >= q);
      if (!a) return null;
      take(a, BigInt(sign) * q);
      links.push({ kind: sign > 0 ? "borrow" : "repay", direction: sign > 0 ? "in" : "out", asset: a, assetQty: q, position: d.asset, positionQty: q, interest: ZERO, protocol });
    }
  }

  // Uniswap fees: what a collect paid beyond the principal, on the position's tokens.
  for (const c of txCollects) {
    for (const [token, amount, side] of [[c.token0, c.amount0, 0], [c.token1, c.amount1, 1]] as const) {
      if (amount <= ZERO) continue;
      const a = [token, ...(token === WETH_ADDRESS ? [ETH_KEY] : [])].find((x) => (rem.get(x) ?? ZERO) >= amount);
      if (!a) return null;
      take(a, amount);
      links.push({ kind: "fees", direction: "in", asset: a, assetQty: amount, position: uniswapKey(c.tokenId, side), positionQty: ZERO, interest: ZERO, protocol: UNISWAP_V3.protocol });
    }
  }

  for (const v of rem.values()) if (v !== ZERO) return null;
  return links.length > 0 ? links : null;
}

/**
 * Aave V3 batch on one underlying (supply and borrow, or withdraw and repay, of the same asset): the net
 * leg hides both principals. Each Aave leg takes the gross underlying that went out (supply, repay) or
 * came in (withdraw, borrow); a direction serves one leg only, and every gross movement must be used.
 */
function matchAaveGross(legs: Leg[], liabilityLegs: Leg[], registry: Registry, gross: Leg[]): PositionLink[] | null {
  const positionLegs = legs.filter((l) => {
    const s = registry.get(l.asset);
    return !!s && POSITION_KINDS.has(kindOf(s));
  });
  const all = [...positionLegs, ...liabilityLegs];
  if (all.length < 2 || !all.every((l) => ["aave_supply", "aave_debt"].includes(kindOf(registry.get(l.asset) ?? ({} as StakingAsset))))) return null;
  const pools = new Map<string, { out: bigint; in: bigint; used: Set<"out" | "in"> }>();
  for (const m of gross) {
    if (positionLegs.some((l) => l.asset === m.asset)) continue;
    const p = pools.get(m.asset) ?? { out: ZERO, in: ZERO, used: new Set<"out" | "in">() };
    if (m.delta < ZERO) p.out -= m.delta;
    else p.in += m.delta;
    pools.set(m.asset, p);
  }
  const links: PositionLink[] = [];
  for (const l of all) {
    const s = registry.get(l.asset)!;
    const debt = kindOf(s) === "aave_debt";
    if (l.counterparty !== ZERO_ADDRESS && (debt || !s.convertVia.includes(l.counterparty))) return null;
    // Supply and repay pay the underlying out; withdraw and borrow bring it in (the other way when interest exceeds the amount).
    const prefer: ("out" | "in")[] = (debt ? l.delta < ZERO : l.delta > ZERO) ? ["out", "in"] : ["in", "out"];
    const underlying = [s.underlying, ...(s.underlying === WETH_ADDRESS ? [ETH_KEY] : [])];
    let hit: { asset: string; dir: "out" | "in"; amount: bigint } | null = null;
    for (const dir of prefer) {
      for (const a of underlying) {
        const p = pools.get(a);
        if (!hit && p && p[dir] > ZERO && !p.used.has(dir)) hit = { asset: a, dir, amount: p[dir] };
      }
    }
    if (!hit) return null;
    pools.get(hit.asset)!.used.add(hit.dir);
    const out = hit.dir === "out";
    const principal = hit.amount;
    const interest = debt === out ? l.delta + principal : l.delta - principal;
    if (interest < -ROUNDING) return null;
    const protocol = s.protocol ?? "";
    links.push(
      debt
        ? { kind: out ? "repay" : "borrow", direction: out ? "out" : "in", asset: hit.asset, assetQty: principal, position: l.asset, positionQty: principal, interest, protocol }
        : { kind: "convert", direction: out ? "in" : "out", asset: hit.asset, assetQty: principal, position: l.asset, positionQty: principal, interest, protocol },
    );
  }
  for (const p of pools.values()) if ((p.out > ZERO && !p.used.has("out")) || (p.in > ZERO && !p.used.has("in"))) return null;
  // What comes in (withdraw, borrow) is booked first, so a borrow can fund the supply of the same batch.
  const bringsIn = (x: PositionLink) => (x.kind === "convert" ? x.direction === "out" : x.kind === "borrow");
  return links.sort((x, y) => Number(bringsIn(y)) - Number(bringsIn(x)));
}
