// Morpho Blue share math (SharesMathLib, MathLib) and expected balances with the interest
// accrued since the market's last update (MorphoBalancesLib.expectedMarketBalances), in bigint.

const WAD = BigInt(10) ** BigInt(18);
const VIRTUAL_SHARES = BigInt(10) ** BigInt(6);
const VIRTUAL_ASSETS = BigInt(1);
const ZERO = BigInt(0);
const ONE = BigInt(1);

export const toAssetsDown = (shares: bigint, totalAssets: bigint, totalShares: bigint) =>
  (shares * (totalAssets + VIRTUAL_ASSETS)) / (totalShares + VIRTUAL_SHARES);
export const toAssetsUp = (shares: bigint, totalAssets: bigint, totalShares: bigint) => {
  const d = totalShares + VIRTUAL_SHARES;
  return (shares * (totalAssets + VIRTUAL_ASSETS) + d - ONE) / d;
};
export const toSharesDown = (assets: bigint, totalAssets: bigint, totalShares: bigint) =>
  (assets * (totalShares + VIRTUAL_SHARES)) / (totalAssets + VIRTUAL_ASSETS);

/** e^(x n) - 1 by a third-order Taylor expansion, as MathLib.wTaylorCompounded. */
export function wTaylorCompounded(x: bigint, n: bigint): bigint {
  const first = x * n;
  const second = (first * first) / (BigInt(2) * WAD);
  const third = (second * first) / (BigInt(3) * WAD);
  return first + second + third;
}

export interface MorphoMarket {
  totalSupplyAssets: bigint;
  totalSupplyShares: bigint;
  totalBorrowAssets: bigint;
  totalBorrowShares: bigint;
  lastUpdate: bigint;
  fee: bigint;
}

/**
 * Market totals at `timestamp`, adding the interest accrued since lastUpdate at the
 * IRM's per-second borrow rate (WAD) and the fee shares minted on it.
 */
export function expectedMarket(m: MorphoMarket, borrowRate: bigint | null, timestamp: bigint): MorphoMarket {
  const elapsed = timestamp - m.lastUpdate;
  if (elapsed <= ZERO || m.totalBorrowAssets === ZERO || borrowRate === null) return m;
  const interest = (m.totalBorrowAssets * wTaylorCompounded(borrowRate, elapsed)) / WAD;
  const out = { ...m, totalBorrowAssets: m.totalBorrowAssets + interest, totalSupplyAssets: m.totalSupplyAssets + interest, lastUpdate: timestamp };
  if (m.fee !== ZERO) {
    const feeAmount = (interest * m.fee) / WAD;
    out.totalSupplyShares += toSharesDown(feeAmount, out.totalSupplyAssets - feeAmount, m.totalSupplyShares);
  }
  return out;
}

/** Raw assets per raw share as an exact decimal string with 30 places, for share evidence. */
export function assetsPerShare(totalAssets: bigint, totalShares: bigint): string {
  const scaled = ((totalAssets + VIRTUAL_ASSETS) * BigInt(10) ** BigInt(30)) / (totalShares + VIRTUAL_SHARES);
  const s = scaled.toString().padStart(31, "0");
  const frac = s.slice(-30).replace(/0+$/, "");
  return frac ? `${s.slice(0, -30)}.${frac}` : s.slice(0, -30);
}
