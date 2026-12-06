// Uniswap v3 liquidity math (TickMath.getSqrtRatioAtTick and LiquidityAmounts), in bigint,
// ported from the v3-core and v3-periphery libraries so amounts match the contracts exactly.

const Q96 = BigInt(2) ** BigInt(96);
const Q128 = BigInt(2) ** BigInt(128);
const MAX_UINT256 = BigInt(2) ** BigInt(256) - BigInt(1);
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

const STEPS: [number, bigint][] = [
  [0x2, BigInt("0xfff97272373d413259a46990580e213a")],
  [0x4, BigInt("0xfff2e50f5f656932ef12357cf3c7fdcc")],
  [0x8, BigInt("0xffe5caca7e10e4e61c3624eaa0941cd0")],
  [0x10, BigInt("0xffcb9843d60f6159c9db58835c926644")],
  [0x20, BigInt("0xff973b41fa98c081472e6896dfb254c0")],
  [0x40, BigInt("0xff2ea16466c96a3843ec78b326b52861")],
  [0x80, BigInt("0xfe5dee046a99a2a811c461f1969c3053")],
  [0x100, BigInt("0xfcbe86c7900a88aedcffc83b479aa3a4")],
  [0x200, BigInt("0xf987a7253ac413176f2b074cf7815e54")],
  [0x400, BigInt("0xf3392b0822b70005940c7a398e4b70f3")],
  [0x800, BigInt("0xe7159475a2c29b7443b29c7fa6e889d9")],
  [0x1000, BigInt("0xd097f3bdfd2022b8845ad8f792aa5825")],
  [0x2000, BigInt("0xa9f746462d870fdf8a65dc1f90e061e5")],
  [0x4000, BigInt("0x70d869a156d2a1b890bb3df62baf32f7")],
  [0x8000, BigInt("0x31be135f97d08fd981231505542fcfa6")],
  [0x10000, BigInt("0x9aa508b5b7a84e1c677de54f3e99bc9")],
  [0x20000, BigInt("0x5d6af8dedb81196699c329225ee604")],
  [0x40000, BigInt("0x2216e584f5fa1ea926041bedfe98")],
  [0x80000, BigInt("0x48a170391f7dc42444e8fa2")],
];

/** sqrt(1.0001^tick) as a Q64.96, exactly as TickMath.getSqrtRatioAtTick. */
export function sqrtRatioAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new Error(`tick out of range: ${tick}`);
  const abs = Math.abs(tick);
  let ratio = abs & 0x1 ? BigInt("0xfffcb933bd6fad37aa2d162d1a594001") : Q128;
  for (const [bit, mul] of STEPS) if (abs & bit) ratio = (ratio * mul) >> BigInt(128);
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  const shift = BigInt(32);
  return (ratio >> shift) + (ratio % (BigInt(1) << shift) === BigInt(0) ? BigInt(0) : BigInt(1));
}

/**
 * Token amounts (raw units) of a position with `liquidity` between two ticks at the pool price,
 * rounded down as LiquidityAmounts.getAmountsForLiquidity.
 */
export function amountsForLiquidity(sqrtPriceX96: bigint, tickLower: number, tickUpper: number, liquidity: bigint): { amount0: bigint; amount1: bigint } {
  let a = sqrtRatioAtTick(tickLower);
  let b = sqrtRatioAtTick(tickUpper);
  if (a > b) [a, b] = [b, a];
  const amount0 = (lo: bigint, hi: bigint) => (((liquidity << BigInt(96)) * (hi - lo)) / hi) / lo;
  const amount1 = (lo: bigint, hi: bigint) => (liquidity * (hi - lo)) / Q96;
  if (sqrtPriceX96 <= a) return { amount0: amount0(a, b), amount1: BigInt(0) };
  if (sqrtPriceX96 < b) return { amount0: amount0(sqrtPriceX96, b), amount1: amount1(a, sqrtPriceX96) };
  return { amount0: BigInt(0), amount1: amount1(a, b) };
}
