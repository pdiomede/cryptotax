// Display formatting shared by the screen, the PDF and server-built text.
// Display only: CSV exports keep the full-precision strings.

const usd2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function toNum(v: string | number | null | undefined): number {
  if (v === null || v === undefined || v === "") return 0;
  return typeof v === "number" ? v : Number(v);
}

/**
 * USD for display, rounded to cents. A nonzero amount that rounds to 0.00 shows
 * as "<$0.01" with its sign, so dust never looks like a true zero.
 */
export function fmtUsd(v: string | number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (v === null || v === undefined || v === "") return "n/a";
  const n = toNum(v);
  if (!Number.isFinite(n)) return "n/a";
  const abs = usd2.format(Math.abs(n));
  if (abs === "0.00") {
    if (n === 0) return "$0.00";
    return n < 0 ? "-<$0.01" : opts.sign ? "+<$0.01" : "<$0.01";
  }
  if (n < 0) return `-$${abs}`;
  if (opts.sign && n > 0) return `+$${abs}`;
  return `$${abs}`;
}

export function fmtQty(v: string | number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (v === null || v === undefined) return "n/a";
  const n = toNum(v);
  if (n === 0) return "0";
  const abs = Math.abs(n);
  const formatted =
    abs >= 1000
      ? abs.toLocaleString("en-US", { maximumFractionDigits: 2 })
      : abs >= 1
        ? abs.toLocaleString("en-US", { maximumFractionDigits: 6 })
        : abs.toLocaleString("en-US", { maximumSignificantDigits: 6 });
  if (n < 0) return `-${formatted}`;
  return opts.sign ? `+${formatted}` : formatted;
}

export function fmtPrice(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "n/a";
  const n = toNum(v);
  if (n >= 1) return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${n.toLocaleString("en-US", { maximumSignificantDigits: 4 })}`;
}

export function shortAddr(a: string | null | undefined): string {
  if (!a) return "";
  if (!a.startsWith("0x") || a.length < 12) return a;
  return `${a.slice(0, 6)}...${a.slice(-4)}`;
}

export function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function fmtDateIso(ts: number): string {
  return new Date(ts * 1000).toISOString().replace(".000Z", "Z");
}

export const etherscanTx = (hash: string) =>
  hash.startsWith("beacon-") ? null : `https://etherscan.io/tx/${hash}`;
export const etherscanAddress = (a: string) => `https://etherscan.io/address/${a}`;
export const etherscanBlock = (b: number) => `https://etherscan.io/block/${b}`;

/** EUR for display, same rules as fmtUsd. */
export function fmtEur(v: string | number | null | undefined, opts: { sign?: boolean } = {}): string {
  return fmtUsd(v, opts).replace("$", "€");
}

/** A share (0.25) as a percentage ("25%"); one decimal below 10%. */
export function fmtPct(v: string | number | null | undefined): string {
  const n = toNum(v) * 100;
  if (n === 0) return "0%";
  return `${n < 10 ? n.toFixed(1) : Math.round(n)}%`;
}
