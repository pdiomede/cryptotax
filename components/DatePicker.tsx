"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  MONTHS,
  WEEKDAYS,
  addDays,
  addMonths,
  clampDate,
  daysInMonth,
  displayDate,
  formatYmd,
  longDate,
  monthGrid,
  parseYmd,
  todayUtc,
  weekday,
} from "@/lib/calendar";

type View = "days" | "months" | "years";

/**
 * Calendar date picker (UTC, "YYYY-MM-DD"). Opens a popover with a month grid,
 * a month picker and a year picker. Keyboard: arrows, PageUp/PageDown (with
 * Shift for a year), Home/End, Enter to pick, Esc to close.
 */
export function DatePicker({
  label,
  value,
  onChange,
  min,
  max,
  rangeStart,
  rangeEnd,
}: {
  label: string;
  value: string;
  onChange: (date: string) => void;
  min?: string;
  max?: string;
  /** The selected period, tinted in the grid (both pickers pass the same range). */
  rangeStart?: string;
  rangeEnd?: string;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("days");
  const [focusDate, setFocusDate] = useState(value || todayUtc());
  const focusPending = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const today = todayUtc();
  const f = parseYmd(focusDate) ?? parseYmd(today)!;
  const inBounds = (d: string) => (!min || d >= min) && (!max || d <= max);
  const minYear = parseYmd(min ?? "2015-01-01")!.y;
  const maxYear = parseYmd(max ?? today)!.y;

  const close = (returnFocus = true) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  const openPicker = () => {
    setFocusDate(clampDate(value || today, min, max));
    setView("days");
    focusPending.current = true;
    setOpen(true);
  };

  const pick = (d: string) => {
    if (!inBounds(d)) return;
    onChange(d);
    close();
  };

  // Close on a click outside the picker.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Move keyboard focus to the focused day after opening or keyboard navigation.
  useEffect(() => {
    if (!open || !focusPending.current) return;
    focusPending.current = false;
    const sel = view === "days" ? `[data-date="${focusDate}"]` : view === "months" ? `[data-month="${f.m}"]` : `[data-year="${f.y}"]`;
    const el = gridRef.current?.querySelector<HTMLElement>(sel);
    el?.focus();
    if (view === "years") el?.scrollIntoView({ block: "nearest" });
  }, [open, view, focusDate, f.m, f.y]);

  const moveFocus = (d: string) => {
    focusPending.current = true;
    setFocusDate(clampDate(d, min, max));
  };

  const onDayKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDays(focusDate, -1),
      ArrowRight: () => addDays(focusDate, 1),
      ArrowUp: () => addDays(focusDate, -7),
      ArrowDown: () => addDays(focusDate, 7),
      PageUp: () => addMonths(focusDate, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focusDate, e.shiftKey ? 12 : 1),
      Home: () => addDays(focusDate, -weekday(focusDate)),
      End: () => addDays(focusDate, 6 - weekday(focusDate)),
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      moveFocus(move());
    }
  };

  const showMonth = (deltaMonths: number) => setFocusDate(clampDate(addMonths(focusDate, deltaMonths), min, max));

  const chooseMonth = (m: number) => {
    const d = formatYmd({ y: f.y, m, d: Math.min(f.d, daysInMonth(f.y, m)) });
    focusPending.current = true;
    setFocusDate(clampDate(d, min, max));
    setView("days");
  };

  const chooseYear = (y: number) => {
    const d = formatYmd({ y, m: f.m, d: Math.min(f.d, daysInMonth(y, f.m)) });
    focusPending.current = true;
    setFocusDate(clampDate(d, min, max));
    setView("months");
  };

  const monthDisabled = (y: number, m: number) => {
    const first = formatYmd({ y, m, d: 1 });
    const last = formatYmd({ y, m, d: daysInMonth(y, m) });
    return (!!min && last < min) || (!!max && first > max);
  };

  const prevDisabled = view === "days" ? monthDisabled(...prevYm(f.y, f.m)) : f.y - 1 < minYear;
  const nextDisabled = view === "days" ? monthDisabled(...nextYm(f.y, f.m)) : f.y + 1 > maxYear;

  const weeks = monthGrid(f.y, f.m);
  const years = Array.from({ length: maxYear - minYear + 1 }, (_, i) => minYear + i);

  return (
    <div ref={rootRef} className="relative flex flex-col gap-1.5" onKeyDown={(e) => e.key === "Escape" && open && (e.stopPropagation(), close())}>
      <span id={`${uid}-label`} className="text-xs text-ink-2">
        {label}
      </span>
      <button
        ref={triggerRef}
        type="button"
        className="field cal-trigger px-3 text-sm"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${uid}-label ${uid}-value`}
        onClick={() => (open ? close(false) : openPicker())}
      >
        <span className="cal-glyph" aria-hidden="true" />
        <span id={`${uid}-value`} className="num">
          {value ? displayDate(value) : "Pick a date"}
        </span>
      </button>

      {open && (
        <div className="cal-pop" role="dialog" aria-label={`Choose ${label.toLowerCase()}`}>
          <div className="cal-head">
            <button
              type="button"
              className="cal-nav cal-prev"
              aria-label={view === "days" ? "Previous month" : "Previous year"}
              disabled={prevDisabled}
              onClick={() => (view === "days" ? showMonth(-1) : setFocusDate(clampDate(addMonths(focusDate, -12), min, max)))}
            />
            <button
              type="button"
              className="cal-title"
              aria-label={view === "days" ? "Choose month and year" : "Choose year"}
              onClick={() => {
                focusPending.current = true;
                setView(view === "days" ? "months" : "years");
              }}
            >
              {view === "days" ? `${MONTHS[f.m]} ${f.y}` : view === "months" ? f.y : `${minYear} to ${maxYear}`}
            </button>
            <button
              type="button"
              className="cal-nav cal-next"
              aria-label={view === "days" ? "Next month" : "Next year"}
              disabled={nextDisabled}
              onClick={() => (view === "days" ? showMonth(1) : setFocusDate(clampDate(addMonths(focusDate, 12), min, max)))}
            />
          </div>

          <div ref={gridRef}>
            {view === "days" && (
              <div role="grid" aria-label={`${MONTHS[f.m]} ${f.y}`}>
                <div role="row" className="cal-week">
                  {WEEKDAYS.map((w) => (
                    <span key={w} role="columnheader">
                      {w}
                    </span>
                  ))}
                </div>
                {Array.from({ length: 6 }, (_, r) => (
                  <div role="row" key={r} className="cal-row">
                    {weeks.slice(r * 7, r * 7 + 7).map(({ date, inMonth }) => {
                      const selected = date === value;
                      const inRange = !!rangeStart && !!rangeEnd && date > rangeStart && date < rangeEnd;
                      const edge = !selected && (date === rangeStart || date === rangeEnd);
                      const cls = [
                        "cal-day",
                        inMonth ? "" : "is-outside",
                        date === today ? "is-today" : "",
                        inRange ? "is-range" : "",
                        edge ? "is-edge" : "",
                        selected ? "is-selected" : "",
                      ].join(" ");
                      return (
                        <div role="gridcell" key={date} aria-selected={selected}>
                          <button
                            type="button"
                            className={cls}
                            data-date={date}
                            tabIndex={date === focusDate ? 0 : -1}
                            disabled={!inBounds(date)}
                            aria-label={longDate(date)}
                            aria-current={date === today ? "date" : undefined}
                            onClick={() => pick(date)}
                            onKeyDown={onDayKey}
                          >
                            {parseYmd(date)!.d}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {view === "months" && (
              <div className="cal-cells cal-cells-3">
                {MONTHS.map((name, m) => (
                  <button
                    key={name}
                    type="button"
                    data-month={m}
                    className={`cal-cell ${m === f.m ? "is-selected" : ""}`}
                    disabled={monthDisabled(f.y, m)}
                    aria-label={`${name} ${f.y}`}
                    onClick={() => chooseMonth(m)}
                  >
                    {name.slice(0, 3)}
                  </button>
                ))}
              </div>
            )}

            {view === "years" && (
              <div className="cal-cells cal-cells-4 cal-years">
                {years.map((y) => (
                  <button key={y} type="button" data-year={y} className={`cal-cell ${y === f.y ? "is-selected" : ""}`} onClick={() => chooseYear(y)}>
                    {y}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="cal-foot">
            <button type="button" className="cal-link" disabled={!inBounds(today)} onClick={() => pick(today)}>
              Today
            </button>
            <button type="button" className="cal-link" onClick={() => close()}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function prevYm(y: number, m: number): [number, number] {
  return m === 0 ? [y - 1, 11] : [y, m - 1];
}

function nextYm(y: number, m: number): [number, number] {
  return m === 11 ? [y + 1, 0] : [y, m + 1];
}
