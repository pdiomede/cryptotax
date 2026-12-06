import Decimal from "decimal.js";

// One configured Decimal constructor for the whole engine.
export const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP });
export type Dec = InstanceType<typeof D>;

export const ZERO = new D(0);

/** Raw integer units (bigint) to a Decimal amount. */
export function fromRaw(raw: bigint, decimals: number): Dec {
  return new D(raw.toString()).div(new D(10).pow(decimals));
}

/** Decimal to a plain string with no exponent and no trailing zeros. */
export function str(d: Dec): string {
  if (d.isZero()) return "0";
  const s = d.toFixed();
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

export function sum(values: Dec[]): Dec {
  return values.reduce((acc, v) => acc.add(v), ZERO);
}
