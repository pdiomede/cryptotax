"use client";

import { fmtUsd, toNum } from "@/lib/format";
import type { BridgeLine } from "@/lib/types";
import { EXTERNAL_BRIDGE_KEYS } from "@/lib/labels";
import { minus } from "./ui";

interface Bar {
  line: BridgeLine;
  from: number;
  to: number;
  running: number;
}

function layout(lines: BridgeLine[]): Bar[] {
  let running = 0;
  return lines.map((line) => {
    const v = toNum(line.usd);
    if (line.kind === "delta") {
      const from = running;
      running += v;
      return { line, from, to: running, running };
    }
    running = v;
    return { line, from: 0, to: v, running };
  });
}

/**
 * Horizontal waterfall: totals in neutral gray, external flows in blue,
 * increases in green and decreases in red. Each row also prints its signed
 * value, so the chart is its own table and nothing relies on color alone.
 */
export function ValueBridge({ lines }: { lines: BridgeLine[] }) {
  const bars = layout(lines);
  const ends = bars.flatMap((b) => [b.from, b.to]);
  const min = Math.min(0, ...ends);
  const max = Math.max(0, ...ends);
  const span = max - min || 1;
  const pct = (x: number) => ((x - min) / span) * 100;
  const zero = pct(0);

  return (
    <div className="px-4 py-4 sm:px-5">
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs text-ink-2">
        <LegendSwatch color="var(--bar-total)" label="Balance" />
        <LegendSwatch color="var(--bar-flow)" label="External flow" />
        <LegendSwatch color="var(--bar-pos)" label="Increase" />
        <LegendSwatch color="var(--bar-neg)" label="Decrease" hatch />
      </div>
      <div className="flex flex-col">
        {bars.map((b) => {
          const isTotal = b.line.kind !== "delta";
          const isFlow = EXTERNAL_BRIDGE_KEYS.has(b.line.key);
          const v = toNum(b.line.usd);
          const left = pct(Math.min(b.from, b.to));
          const width = Math.max(Math.abs(pct(b.to) - pct(b.from)), v === 0 ? 0 : 0.4);
          const color = isTotal ? "var(--bar-total)" : isFlow ? "var(--bar-flow)" : v >= 0 ? "var(--bar-pos)" : "var(--bar-neg)";
          return (
            <div
              key={b.line.key}
              className={`bridge-row grid grid-cols-[minmax(150px,38%)_1fr_auto] items-center gap-3 py-1.5 ${isTotal ? "border-t border-line first:border-t-0" : ""}`}
            >
              <div className="min-w-0">
                <div className={`text-[13px] leading-snug ${isTotal ? "font-semibold" : isFlow ? "text-flow" : "text-ink"}`}>{b.line.label}</div>
                {b.line.note && <div className="text-[11px] leading-snug text-ink-2">{b.line.note}</div>}
              </div>
              <div className="relative h-7 rounded-md bg-[var(--track)]">
                {min < 0 && <div className="absolute top-0 bottom-0 w-px bg-[var(--input-border)]" style={{ left: `${zero}%` }} />}
                {width > 0 && (
                  <div
                    className={`bridge-bar ${!isTotal && !isFlow && v < 0 ? "bar-hatch" : ""}`}
                    style={{ left: `${left}%`, width: `${width}%`, backgroundColor: color }}
                  />
                )}
                <div className="bridge-tip absolute -top-8 z-10 rounded-md bg-[var(--text)] px-2 py-1 text-[11px] whitespace-nowrap text-[var(--bg)]" style={{ left: `${Math.min(left, 70)}%` }}>
                  {isTotal ? minus(fmtUsd(b.line.usd)) : `${minus(fmtUsd(b.line.usd, { sign: true }))}, running total ${minus(fmtUsd(b.running))}`}
                </div>
              </div>
              <div className={`num w-32 text-right text-[13px] ${isTotal ? "font-semibold" : signClass(v, isFlow)}`}>
                {isTotal ? minus(fmtUsd(b.line.usd)) : minus(fmtUsd(b.line.usd, { sign: true }))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Result lines: green or red by sign. External flows and zero stay neutral (not a gain or loss). */
function signClass(v: number, isFlow: boolean): string {
  if (isFlow || Math.abs(v) < 0.005) return "";
  return v > 0 ? "pos" : "neg";
}

function LegendSwatch({ color, label, hatch }: { color: string; label: string; hatch?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`inline-block h-3 w-3 rounded-sm ${hatch ? "bar-hatch" : ""}`} style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}
