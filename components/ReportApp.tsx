"use client";

import { useEffect, useState } from "react";
import type { CostMethod, Report, Scope } from "@/lib/types";
import { addDays, todayUtc } from "@/lib/calendar";
import { DatePicker } from "./DatePicker";
import { MethodSwitch } from "./MethodSwitch";
import { ScopeSwitch } from "./ScopeSwitch";
import { ReportView } from "./report/ReportView";
import { Button } from "./report/ui";

const LAST_INPUT_KEY = "last-report-input";
const MIN_DATE = "2015-07-30"; // Ethereum mainnet launch

/** Quick ranges. "Last N days" counts today, so it spans exactly N calendar days. */
function presets(): { label: string; start: string; end: string }[] {
  const today = todayUtc();
  const y = Number(today.slice(0, 4));
  return [
    { label: `Year ${y - 1}`, start: `${y - 1}-01-01`, end: `${y - 1}-12-31` },
    { label: `${y} to date`, start: `${y}-01-01`, end: today },
    { label: "Last 30 days", start: addDays(today, -29), end: today },
    { label: "Last 7 days", start: addDays(today, -6), end: today },
  ];
}

export function ReportApp() {
  const [address, setAddress] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [scope, setScope] = useState<Scope>("core");
  const [costMethod, setCostMethod] = useState<CostMethod>("fifo");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  /** The form values the report on screen was built from. */
  const [builtFor, setBuiltFor] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const inputKey = JSON.stringify([address.trim().toLowerCase(), startDate, endDate, scope, costMethod]);

  useEffect(() => {
    const p = presets()[0];
    let saved: { address?: string; startDate?: string; endDate?: string; scope?: Scope; costMethod?: CostMethod } = {};
    try {
      saved = JSON.parse(localStorage.getItem(LAST_INPUT_KEY) || "{}");
    } catch {
      // ignore
    }
    setAddress(saved.address ?? "");
    setStartDate(saved.startDate ?? p.start);
    setEndDate(saved.endDate ?? p.end);
    if (saved.scope === "all" || saved.scope === "core") setScope(saved.scope);
    if (saved.costMethod === "fifo" || saved.costMethod === "lifo" || saved.costMethod === "average") setCostMethod(saved.costMethod);
  }, []);

  useEffect(() => {
    if (!loading) return;
    const started = Date.now();
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [loading]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startDate || !endDate) {
      setError("Pick a start and an end date.");
      return;
    }
    setError(null);
    const requested = inputKey;
    setLoading(true);
    setElapsed(0);
    try {
      localStorage.setItem(LAST_INPUT_KEY, JSON.stringify({ address, startDate, endDate, scope, costMethod }));
    } catch {
      // ignore
    }
    try {
      const res = await fetch("/api/report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: address.trim(), startDate, endDate, scope, costMethod }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setReport(json as Report);
      setBuiltFor(requested);
    } catch (err) {
      // Never leave the previous report (and its exports) under an error for other inputs.
      setReport(null);
      setBuiltFor(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const today = todayUtc();

  return (
    <div className="flex flex-col gap-5">
      <form id="report-form" onSubmit={submit} className="rounded-xl border border-line bg-surface px-4 py-4 sm:px-5">
        <div className="grid gap-3 md:grid-cols-[1fr_180px_180px_auto] md:items-end">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-ink-2">Wallet address or ENS name</span>
            <input
              className="field px-3 py-2 font-mono text-sm"
              placeholder="0x... or name.eth"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              required
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <DatePicker
            label="Start date (UTC)"
            value={startDate}
            onChange={setStartDate}
            min={MIN_DATE}
            max={endDate || today}
            rangeStart={startDate}
            rangeEnd={endDate}
          />
          <DatePicker
            label="End date (UTC)"
            value={endDate}
            onChange={setEndDate}
            min={startDate || MIN_DATE}
            max={today}
            rangeStart={startDate}
            rangeEnd={endDate}
          />
          <button
            type="submit"
            disabled={loading}
            className="h-[38px] cursor-pointer rounded-lg bg-accent px-5 text-sm font-medium text-accent-text transition-colors hover:bg-accent-hover disabled:cursor-wait disabled:opacity-60"
          >
            {loading ? "Building..." : "Build report"}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink-2">
          <span>Quick range:</span>
          {presets().map((p) => (
            <Button
              key={p.label}
              onClick={() => {
                setStartDate(p.start);
                setEndDate(p.end);
              }}
            >
              {p.label}
            </Button>
          ))}
          <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-2">
              <span id="method-label">Cost basis:</span>
              <MethodSwitch value={costMethod} onChange={setCostMethod} />
            </div>
            <div className="flex items-center gap-2">
              <span id="scope-label">Totals include:</span>
              <ScopeSwitch value={scope} onChange={setScope} />
            </div>
          </div>
        </div>
      </form>

      {loading && (
        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-5 py-4 text-sm text-ink-2">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
          <span>
            Fetching transactions, balances, prices and the earlier wallet history for the cost basis ({elapsed}s). The first run on an active wallet can take a few minutes; later runs use the cache.
          </span>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-5 py-3 text-sm text-[var(--warn-text)]">
          {error}
        </div>
      )}

      {report && !loading && builtFor !== inputKey && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-5 py-3 text-sm text-[var(--warn-text)]">
          <span>The wallet, dates, scope or cost basis method changed since this report was built. The report and its exports below still show the previous inputs.</span>
          <button type="submit" form="report-form" className="cursor-pointer rounded-lg bg-accent px-4 py-1.5 text-sm font-medium text-accent-text hover:bg-accent-hover">
            Update report
          </button>
        </div>
      )}

      {report && !loading && <ReportView report={report} />}

    </div>
  );
}
