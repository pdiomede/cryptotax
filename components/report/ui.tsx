"use client";

import Image from "next/image";
import { useId, useState, type ReactNode } from "react";
import { assetIcon } from "@/lib/config/tokens";
import { etherscanAddress, etherscanTx, fmtQty, fmtUsd, shortAddr, toNum } from "@/lib/format";

export function Section({
  id,
  title,
  subtitle,
  actions,
  children,
  flow,
}: {
  id: string;
  title: string;
  /** Title in the external flow color. */
  flow?: boolean;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  // Scrolled into view just below the sticky menu bar (42px) with a 10px margin that falls
  // inside the 20px gap between sections, so none of the previous section shows above it.
  return (
    <section id={id} className="scroll-mt-[52px] rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 className={`text-[15px] font-semibold ${flow ? "text-flow" : ""}`}>{title}</h2>
          {subtitle && <p className="mt-0.5 max-w-3xl text-xs text-ink-2">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div>{children}</div>
    </section>
  );
}

export function Button({
  children,
  onClick,
  variant = "ghost",
  disabled,
  type = "button",
  tip,
  tipAlign = "end",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "ghost";
  disabled?: boolean;
  type?: "button" | "submit";
  /** Short help shown as a CSS tooltip on hover and keyboard focus. */
  tip?: string;
  /** Tooltip edge aligned with the button: end (default) or start, for buttons near the left edge. */
  tipAlign?: "start" | "end";
}) {
  const tipId = useId();
  const base =
    "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer";
  const styles =
    variant === "primary"
      ? "bg-accent text-accent-text hover:bg-accent-hover"
      : "border border-line bg-surface text-ink hover:border-input hover:bg-selected";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${styles} ${tip ? "has-tip" : ""}`}
      aria-describedby={tip ? tipId : undefined}
    >
      {children}
      {tip && (
        <span className={`tooltip${tipAlign === "start" ? " tip-start" : ""}`} id={tipId} aria-hidden="true">
          {tip}
        </span>
      )}
    </button>
  );
}

export function TableWrap({ children, maxHeight }: { children: ReactNode; maxHeight?: number }) {
  return (
    <div className="overflow-x-auto" style={maxHeight ? { maxHeight, overflowY: "auto" } : undefined}>
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-5 py-6 text-sm text-ink-2">{children}</div>;
}

/** Screen-only typography: a true minus sign (U+2212) instead of a hyphen. */
export const minus = (text: string) => text.replace(/^-/, "\u2212");

/** USD amount. With `sign`: explicit + or \u2212, green or red; zero stays neutral. */
export function Usd({ v, sign, plain }: { v: string | null | undefined; sign?: boolean; plain?: boolean }) {
  if (v === null || v === undefined) return <span className="num text-ink-2">n/a</span>;
  const n = toNum(v);
  // Only a true zero is neutral: dust ("<$0.01") keeps its color like any other amount.
  const cls = plain || n === 0 ? "" : n > 0 ? "pos" : "neg";
  return <span className={`num ${sign ? cls : ""}`}>{minus(fmtUsd(v, { sign }))}</span>;
}

/** Quantity. `sign` adds an explicit + or \u2212; `color` also makes it green or red. Zero is neutral. */
export function Qty({ v, sign, muted, color }: { v: string | null | undefined; sign?: boolean; muted?: boolean; color?: boolean }) {
  const n = toNum(v);
  const zero = n === 0;
  const cls = zero ? (muted ? "text-ink-2" : "") : color ? (n > 0 ? "pos" : "neg") : "";
  return <span className={`num ${cls}`}>{minus(fmtQty(v, { sign: (sign || color) && !zero }))}</span>;
}

/** Coin logo for core assets; other tokens get a neutral circle with their first letter. */
export function AssetIcon({ asset, symbol, size = 16 }: { asset: string; symbol: string; size?: number }) {
  const src = assetIcon(asset);
  if (src) return <Image src={src} alt="" width={size} height={size} unoptimized className="asset-icon" />;
  return (
    <span className="asset-icon asset-icon-letter" style={{ width: size, height: size }} aria-hidden="true">
      {(symbol.replace(/[^A-Za-z0-9]/g, "")[0] ?? "?").toUpperCase()}
    </span>
  );
}

/** Logo plus symbol, kept on one line. */
export function AssetLabel({ asset, symbol }: { asset: string; symbol: string }) {
  return (
    <span className="asset-label">
      <AssetIcon asset={asset} symbol={symbol} />
      {symbol}
    </span>
  );
}

export function TxLink({ hash }: { hash: string }) {
  if (!hash) return <span className="text-xs text-ink-2">period</span>;
  const url = etherscanTx(hash);
  if (!url) return <span className="font-mono text-xs text-ink-2">{hash.replace("beacon-", "withdrawal #")}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="font-mono text-xs">
      {shortAddr(hash)}
    </a>
  );
}

export function AddrLink({ address, type }: { address: string; type?: string }) {
  if (!address) return <span className="text-ink-2">-</span>;
  if (!address.startsWith("0x")) return <span className="text-xs text-ink-2">{address}</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <a href={etherscanAddress(address)} target="_blank" rel="noopener noreferrer" className="font-mono text-xs">
        {shortAddr(address)}
      </a>
      {type && type !== "unknown" && <Badge>{type === "eoa" ? "EOA" : "Contract"}</Badge>}
    </span>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "warn" | "ok" | "accent" | "flow" }) {
  const tones: Record<string, string> = {
    neutral: "bg-surface-2 text-ink-2 border-line",
    warn: "bg-[var(--warn-bg)] text-[var(--warn-text)] border-[var(--warn-border)]",
    ok: "bg-[var(--ok-bg)] text-[var(--ok-text)] border-transparent",
    accent: "bg-selected text-accent border-transparent",
    flow: "bg-[var(--flow-bg)] text-flow border-transparent",
  };
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function Flags({ flags }: { flags: string[] }) {
  if (!flags.length) return null;
  return (
    <div className="mt-1 flex flex-col gap-1">
      {flags.map((f) => (
        <span key={f} className="text-[11px] leading-snug text-[var(--warn-text)]">
          ! {f}
        </span>
      ))}
    </div>
  );
}

/** Shows the first rows of a long list with a control to reveal the rest. */
export function usePaged<T>(rows: T[], pageSize = 100) {
  const [limit, setLimit] = useState(pageSize);
  const visible = rows.slice(0, limit);
  const more =
    rows.length > limit ? (
      <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs text-ink-2 sm:px-5">
        <span>
          Showing {visible.length} of {rows.length} rows (exports include all rows)
        </span>
        <div className="flex gap-2">
          <Button onClick={() => setLimit(limit + pageSize * 5)}>Show more</Button>
          <Button onClick={() => setLimit(rows.length)}>Show all</Button>
        </div>
      </div>
    ) : null;
  return { visible, more };
}
