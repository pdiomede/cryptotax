"use client";

import { useRef, type KeyboardEvent } from "react";
import { COST_METHOD_LABEL, COST_METHOD_TEXT } from "@/lib/labels";
import type { CostMethod } from "@/lib/types";

const OPTIONS: CostMethod[] = ["fifo", "lifo", "average"];

/**
 * Pill switcher for the cost basis method, same behavior as the scope switch:
 * radio group semantics, arrow keys move the choice, CSS tooltips on hover and focus.
 */
export function MethodSwitch({ value, onChange }: { value: CostMethod; onChange: (v: CostMethod) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = OPTIONS.indexOf(value);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (index + step + OPTIONS.length) % OPTIONS.length;
    onChange(OPTIONS[next]);
    refs.current[next]?.focus();
  };

  return (
    <div className="switch switch-3" role="radiogroup" aria-labelledby="method-label" data-index={index}>
      <span className="switch-thumb" aria-hidden="true" />
      {OPTIONS.map((m, i) => (
        <button
          key={m}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === m}
          aria-describedby={`method-tip-${m}`}
          tabIndex={value === m ? 0 : -1}
          onClick={() => onChange(m)}
          onKeyDown={onKey}
          className="switch-opt has-tip"
        >
          {m === "average" ? "Average" : COST_METHOD_LABEL[m]}
          <span className="tooltip" id={`method-tip-${m}`} aria-hidden="true">
            {COST_METHOD_TEXT[m]} Applies to swap results and the tax summary.
          </span>
        </button>
      ))}
    </div>
  );
}
