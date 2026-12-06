"use client";

import Image from "next/image";
import { useRef, type KeyboardEvent } from "react";
import { CORE_ASSETS, CORE_LABEL } from "@/lib/config/tokens";
import type { Scope } from "@/lib/types";

const OPTIONS: { value: Scope; label: string }[] = [
  { value: "core", label: CORE_LABEL },
  { value: "all", label: "All priced tokens" },
];

/**
 * Pill switcher for the report scope: a sliding thumb behind two equal options.
 * Radio group semantics, arrow keys move the choice, CSS tooltips on hover and focus.
 */
export function ScopeSwitch({ value, onChange }: { value: Scope; onChange: (v: Scope) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = OPTIONS.findIndex((o) => o.value === value);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (index + step + OPTIONS.length) % OPTIONS.length;
    onChange(OPTIONS[next].value);
    refs.current[next]?.focus();
  };

  return (
    <div className="switch" role="radiogroup" aria-labelledby="scope-label" data-index={index}>
      <span className="switch-thumb" aria-hidden="true" />
      {OPTIONS.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.label}
          aria-describedby={`scope-tip-${o.value}`}
          tabIndex={value === o.value ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={onKey}
          className="switch-opt has-tip"
        >
          {o.label}
          {o.value === "core" ? (
            <span className="tooltip tooltip-card" id="scope-tip-core" aria-hidden="true">
              <span className="tooltip-card-title">{CORE_LABEL}</span>
              <span className="coin-grid">
                {CORE_ASSETS.map((a) => (
                  <span key={a.key} className="coin-row">
                    {a.icon && <Image src={a.icon} alt="" width={20} height={20} unoptimized className="asset-icon" />}
                    <span className="coin-symbol">{a.symbol}</span>
                    <span className="coin-name">{a.name}</span>
                  </span>
                ))}
              </span>
              <span className="tooltip-card-foot">Other tokens are listed but not counted in totals.</span>
            </span>
          ) : (
            <span className="tooltip" id="scope-tip-all" aria-hidden="true">
              Every token with a reliable USD price counts in totals and P&amp;L.
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
