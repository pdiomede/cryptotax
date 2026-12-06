// Token discovery: which ERC-20 contracts the wallet held or moved, from the indexed
// Transfer history. Pure functions, so the report and the tests share the same logic.
import { tokenPriceId, withAssetId } from "@/lib/config/tokens";
import type { AssetInfo, CoverageCheck, EsTokenTx, ExclusionReason, TokenMeta } from "@/lib/types";

export interface DiscoveredToken {
  meta: TokenMeta;
  /** Net transferred quantity (raw units) up to the start block, from Transfer events only. */
  openingQty: bigint;
  /** Same, up to the end block. */
  closingQty: bigint;
  /** Transfer rows inside the period that moved a nonzero amount in or out. */
  periodRows: number;
  /** The index has no usable decimals or values for this token. */
  nonStandard: boolean;
}

const lc = (s: string) => (s || "").toLowerCase();

function parseValue(v: string): bigint | null {
  if (!/^\d+$/.test(v || "0")) return null;
  return BigInt(v || "0");
}

/**
 * Every token contract in the history (rows up to the start block) and the period
 * rows, with the quantity the transfers imply at both boundaries. These quantities
 * are a discovery filter only: balances of valued assets are read on-chain.
 */
export function discoverTokens(wallet: string, history: EsTokenTx[], period: EsTokenTx[]): Map<string, DiscoveredToken> {
  const w = lc(wallet);
  const out = new Map<string, DiscoveredToken>();
  const add = (t: EsTokenTx, inPeriod: boolean) => {
    const key = lc(t.contractAddress);
    let d = out.get(key);
    if (!d) {
      const dec = Number(t.tokenDecimal);
      const validDecimals = t.tokenDecimal !== "" && Number.isInteger(dec) && dec >= 0 && dec <= 77;
      d = {
        meta: { symbol: t.tokenSymbol || "?", name: t.tokenName || "", decimals: validDecimals ? dec : 0 },
        openingQty: BigInt(0),
        closingQty: BigInt(0),
        periodRows: 0,
        nonStandard: !validDecimals,
      };
      out.set(key, d);
    }
    const value = parseValue(t.value);
    if (value === null) {
      d.nonStandard = true;
      return;
    }
    const from = lc(t.from);
    const to = lc(t.to);
    if (from === to) return;
    const delta = to === w ? value : from === w ? -value : BigInt(0);
    // Zero-value transfers (address poisoning spam) are not activity.
    if (inPeriod && delta !== BigInt(0)) d.periodRows++;
    else d.openingQty += delta;
    d.closingQty += delta;
  };
  for (const t of history) add(t, false);
  for (const t of period) add(t, true);
  return out;
}

/**
 * Worth a price lookup and a balance read: it moved in the period, the transfers
 * imply a holding at either boundary, or its balance changes without transfers.
 */
export function isCandidate(t: DiscoveredToken, rebasing: boolean): boolean {
  return t.periodRows > 0 || t.openingQty !== BigInt(0) || t.closingQty !== BigInt(0) || rebasing;
}

export const MAX_DISCOVERY_ROWS = 50_000;

/** Coverage entry for token discovery. `history` is null when the scope skips it. */
export function discoveryCoverage(
  history: { rows: number; complete: boolean; error: string | null } | null,
  candidates: number,
): CoverageCheck {
  if (!history) {
    return {
      key: "token_discovery",
      label: "Token discovery before the start date",
      status: "skipped",
      detail: "Core scope: core assets are read on-chain at both blocks; other tokens come from the period transfers",
      count: candidates,
      messages: [],
    };
  }
  if (history.complete) {
    return {
      key: "token_discovery",
      label: "Token discovery before the start date",
      status: "complete",
      detail: `${history.rows} transfer rows before the period, ${candidates} token(s) held or moved`,
      count: candidates,
      messages: [],
    };
  }
  if (history.rows === 0) {
    // Nothing was loaded: holdings from before the period are not known at all.
    return {
      key: "token_discovery",
      label: "Token discovery before the start date",
      status: "unavailable",
      detail: `Could not be loaded: ${history.error}`,
      count: candidates,
      messages: [
        `Token discovery before the start date could not be loaded (${history.error}). Tokens held before the period with no activity in it are missing from the other tokens list.`,
      ],
    };
  }
  return {
    key: "token_discovery",
    label: "Token discovery before the start date",
    status: "partial",
    detail: `Incomplete after ${history.rows} rows: ${history.error}`,
    count: candidates,
    messages: [
      `Token discovery before the start date is incomplete (${history.error}). Tokens held before the period with no activity in it may be missing from the other tokens list.`,
    ],
  };
}

export type ExcludedToken = TokenMeta & { exclusionReason: ExclusionReason; openingQty?: bigint; closingQty?: bigint };

/** A valued token whose balance could not be read: excluded as unsupported, with its transfer-derived quantities. */
export function unreadableToken(a: AssetInfo, d: DiscoveredToken | undefined, withQuantities: boolean): ExcludedToken {
  return {
    symbol: a.symbol,
    name: a.name,
    decimals: a.decimals,
    exclusionReason: "unsupported",
    ...(d ? trustedQuantities(d, withQuantities) : {}),
  };
}

/**
 * Transfer-derived quantities, only when the whole history was loaded. A negative balance means
 * spoofed Transfer events (address poisoning) or flows without events: not trusted, shown as n/a.
 */
function trustedQuantities(d: DiscoveredToken, withQuantities: boolean): { openingQty?: bigint; closingQty?: bigint } {
  return withQuantities && d.openingQty >= BigInt(0) && d.closingQty >= BigInt(0) ? { openingQty: d.openingQty, closingQty: d.closingQty } : {};
}

/**
 * Split discovered candidates into valued assets (a reliable quote exists) and
 * excluded tokens: unsupported (non-standard), unpriced (only weak quotes) or
 * spam_or_unlisted (no quote at all).
 */
export function splitByPrice(
  candidates: string[],
  discovered: Map<string, DiscoveredToken>,
  confidencesOf: (key: string) => number[],
  opts: { minConfidence: number; isRebasing: (key: string) => boolean; withQuantities: boolean },
): { assets: AssetInfo[]; excluded: Map<string, ExcludedToken> } {
  const assets: AssetInfo[] = [];
  const excluded = new Map<string, ExcludedToken>();
  for (const k of candidates) {
    const d = discovered.get(k)!;
    const conf = confidencesOf(k);
    const qty = trustedQuantities(d, opts.withQuantities);
    if (d.nonStandard) excluded.set(k, { ...d.meta, ...qty, exclusionReason: "unsupported" });
    else if (conf.some((c) => c >= opts.minConfidence)) {
      assets.push(
        withAssetId({
          key: k,
          symbol: d.meta.symbol,
          name: d.meta.name,
          decimals: d.meta.decimals,
          address: k,
          core: false,
          priceId: tokenPriceId(k),
          rebasing: opts.isRebasing(k),
        }),
      );
    } else excluded.set(k, { ...d.meta, ...qty, exclusionReason: conf.length > 0 ? "unpriced" : "spam_or_unlisted" });
  }
  return { assets, excluded };
}
