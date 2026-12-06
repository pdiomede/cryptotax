"use client";

import { useEffect, useRef, useState } from "react";
import { CORE_LABEL } from "@/lib/config/tokens";
import { downloadAiZip } from "@/lib/export/ai";
import { downloadCsv, downloadZip, type TableId } from "@/lib/export/csv";
import { etherscanAddress, etherscanBlock, fmtDate, fmtQty, fmtUsd, shortAddr, toNum } from "@/lib/format";
import { BOOKING_LABEL, CLOSING_VALUE_LABEL, EXCLUSION_LABEL, EXTERNAL_CATEGORIES, INTEREST_LABEL, LIABILITIES_LABEL, NET_CLOSING_LABEL, PERIOD_CHANGE_LABEL, POSITION_STATUS_LABEL, VALUATION_LABEL } from "@/lib/labels";
import { classificationStatus, coverageStatus, dataNotes, excludedTokensShown, openQuestions, quantityStatus, statusLine } from "@/lib/status";
import { D } from "@/lib/decimal";
import type { Report, RollRow } from "@/lib/types";
import { useScrollSpy } from "@/lib/useScrollSpy";
import { AddrLink, AssetLabel, Badge, Button, Empty, Flags, Qty, Section, TableWrap, TxLink, Usd, minus, usePaged } from "./ui";
import { TaxSummary } from "./TaxSummary";
import { ValueBridge } from "./ValueBridge";

const NAV = [
  ["tax", "Tax summary"],
  ["questions", "Open questions"],
  ["balances", "Balances"],
  ["rollforward", "Roll-forward"],
  ["staking", "Staking"],
  ["positions", "Positions"],
  ["bridge", "Value bridge"],
  ["swaps", "Swaps"],
  ["flows", "External flows"],
  ["gas", "Gas"],
  ["tokens", "Other tokens"],
  ["ledger", "Ledger"],
  ["method", "Method"],
] as const;

const NAV_IDS = NAV.map(([id]) => id);

/** Sticky menu bar for the report sections; the section being read is highlighted. */
function SectionMenu() {
  const { active, lock } = useScrollSpy(NAV_IDS, 60);
  const navRef = useRef<HTMLElement>(null);

  // On narrow screens the bar scrolls sideways: keep the active item in view
  // by moving the bar itself, never the page.
  useEffect(() => {
    const nav = navRef.current;
    const link = nav?.querySelector<HTMLElement>(`[data-section="${active}"]`);
    if (!nav || !link) return;
    const left = link.offsetLeft - nav.clientWidth / 2 + link.offsetWidth / 2;
    if (link.offsetLeft < nav.scrollLeft || link.offsetLeft + link.offsetWidth > nav.scrollLeft + nav.clientWidth) {
      nav.scrollTo({ left, behavior: "smooth" });
    }
  }, [active]);

  return (
    <nav ref={navRef} aria-label="Report sections" className="menubar sticky top-0 z-20 -mx-1 overflow-x-auto px-1.5 py-1.5">
      <div className="flex gap-1 text-xs whitespace-nowrap">
        {NAV.map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            data-section={id}
            aria-current={active === id ? "location" : undefined}
            onClick={() => lock(id)}
            className="menubar-link"
          >
            {label}
          </a>
        ))}
      </div>
    </nav>
  );
}

export function ReportView({ report }: { report: Report }) {
  const [busy, setBusy] = useState<"ai" | "zip" | "pdf" | null>(null);
  const csv = (id: TableId, label = "CSV", tip = "Download this table as CSV") => (
    <Button onClick={() => downloadCsv(report, id)} tip={tip}>
      {label}
    </Button>
  );

  const exportPdf = async () => {
    setBusy("pdf");
    try {
      const { downloadPdf } = await import("@/lib/export/pdf");
      await downloadPdf(report);
    } catch (err) {
      alert(`PDF export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };
  const exportZip = async () => {
    setBusy("zip");
    try {
      await downloadZip(report);
    } finally {
      setBusy(null);
    }
  };
  const exportAi = async () => {
    setBusy("ai");
    try {
      await downloadAiZip(report);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <Header report={report} onPdf={exportPdf} onZip={exportZip} onAi={exportAi} busy={busy} />
      <Statuses report={report} />
      {dataNotes(report).length > 0 && <Warnings warnings={dataNotes(report)} />}
      <Kpis report={report} />

      <SectionMenu />

      <TaxSummary
        report={report}
        actions={
          <>
            {csv("tax_summary", "CSV", "Download the tax summary as CSV, one row per figure and year")}
            {csv("disposals", "Disposals CSV", "One row per lot slice disposed: dates, holding period, proceeds, cost and gain in USD and EUR")}
            {csv("income", "Income CSV", "One row per income event, valued when received, in USD and EUR")}
          </>
        }
      />
      <OpenQuestions report={report} csv={csv("review_items")} />
      <Balances report={report} csv={csv("balances")} csvExposures={csv("exposures", "Exposures CSV", "Download the exposure lines as CSV")} />
      <RollForward report={report} csv={csv("rollforward")} />
      <Staking report={report} csv={csv("staking")} csvConversions={csv("conversions", "Conversions CSV", "Download the linked conversions as CSV")} />
      <Positions report={report} csv={csv("positions")} csvLiabilities={csv("liabilities", "Liabilities CSV", "Download the tracked liabilities as CSV")} />
      <Section
        id="bridge"
        title="Value bridge (USD)"
        subtitle="How the USD value moved from start to end. External flows are separated first, so the period value change excludes money that simply came in or went out."
        actions={csv("value_bridge")}
      >
        <ValueBridge lines={report.bridge} />
      </Section>
      <Swaps report={report} csv={csv("swaps")} />
      <Flows report={report} csv={csv("transfers")} />
      <Gas report={report} csv={csv("gas")} csvFees={csv("fees", "Fees CSV", "One row per transaction: receipt status, gas used, effective gas price")} csvFailed={csv("failed_txs", "Failed CSV", "Download the failed transactions as CSV")} />
      <Tokens report={report} csv={csv("other_tokens")} csvUnpriced={csv("unpriced_tokens", "Unpriced CSV", "Download the excluded unpriced tokens as CSV")} />
      <Ledger report={report} csv={csv("ledger")} />
      <Method report={report} />
      <EndSpacer />
    </div>
  );
}

/**
 * Method is short and last, so without extra room the page runs out of scroll
 * before its title reaches the menu bar. This adds just enough space for it.
 */
function EndSpacer() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fit = () => {
      const spacer = ref.current;
      const method = document.getElementById("method");
      if (!spacer || !method) return;
      const offset = parseFloat(getComputedStyle(method).scrollMarginTop) || 0;
      const root = document.documentElement;
      const methodTop = method.getBoundingClientRect().top + window.scrollY;
      // Everything from the Method title to the end of the page, not counting the spacer itself.
      const tail = root.scrollHeight - methodTop - spacer.offsetHeight;
      spacer.style.height = `${Math.max(0, window.innerHeight - offset - tail)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return <div ref={ref} aria-hidden="true" className="-mt-5" />;
}

function BlockLink({ n, hash }: { n: number; hash: string | null }) {
  return (
    <>
      <a href={etherscanBlock(n)} target="_blank" rel="noopener noreferrer" className="num">
        {n.toLocaleString("en-US")}
      </a>
      {hash && <span className="font-mono text-[11px]"> ({shortAddr(hash)})</span>}
    </>
  );
}

function Header({ report, onPdf, onZip, onAi, busy }: { report: Report; onPdf: () => void; onZip: () => void; onAi: () => void; busy: string | null }) {
  const m = report.meta;
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-line bg-surface px-4 py-4 sm:px-5">
      <div className="min-w-0">
        <div className="text-xs text-ink-2">Report for</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-2">
          <a href={etherscanAddress(m.wallet)} target="_blank" rel="noopener noreferrer" className="font-mono text-sm break-all">
            {m.wallet}
          </a>
          {m.ensName && <Badge tone="accent">{m.ensName}</Badge>}
          <Badge>{m.scope === "core" ? `Scope: ${CORE_LABEL.toLowerCase()}` : "Scope: all priced tokens"}</Badge>
          {m.partial && <Badge tone="warn">Partial period, data to {fmtDate(m.endTs)} UTC</Badge>}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-2">
          <span>
            Period <span className="text-ink">{m.startDate}</span> to <span className="text-ink">{m.endDate}</span> (UTC)
          </span>
          <span>
            Effective cutoff <span className="num text-ink">{fmtDate(m.endTs)}</span> UTC
          </span>
          <span>
            Blocks <BlockLink n={m.startBlock} hash={m.startBlockHash} /> to <BlockLink n={m.endBlock} hash={m.endBlockHash} />
          </span>
          <span>{m.chain}</span>
          <span>{m.currency}</span>
        </div>
        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-2">
          <span>
            Report ID <span className="font-mono text-ink">{m.reportId}</span>
          </span>
          <span>Generated {fmtDate(Date.parse(m.generatedAt) / 1000)} UTC</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onAi} disabled={!!busy} tipAlign="start" tip="Report JSON plus a guide that explains its structure to an AI assistant">
          <span className="btn-icon icon-ai" aria-hidden="true" />
          {busy === "ai" ? "Preparing..." : "AI ZIP Export"}
        </Button>
        <Button onClick={onZip} disabled={!!busy}>
          <span className="btn-icon icon-zip" aria-hidden="true" />
          {busy === "zip" ? "Preparing..." : "Export CSV (ZIP)"}
        </Button>
        <Button variant="primary" onClick={onPdf} disabled={!!busy}>
          <span className="btn-icon icon-pdf" aria-hidden="true" />
          {busy === "pdf" ? "Building PDF..." : "Export PDF"}
        </Button>
      </div>
    </div>
  );
}

/** Page-one statuses: quantities, classification and data coverage, each on its own. */
function Statuses({ report }: { report: Report }) {
  const s = report.summary;
  const cov = coverageStatus(report);
  const tiles: { label: string; value: string; sub: string; ok: boolean }[] = [
    { label: "Quantities", value: quantityStatus(report), sub: s.reconciled ? "Opening + flows = on-chain closing for every tracked asset" : "See roll-forward and data notes", ok: s.reconciled },
    { label: "Classification", value: classificationStatus(report), sub: s.reviewCount === 0 ? "Every movement has a confirmed category" : "Answer the open questions below", ok: s.reviewCount === 0 },
    { label: "Data coverage", value: cov.level, sub: cov.gaps.length === 0 ? "Every data check is complete" : cov.gaps.map((g) => `${g.label}: ${g.status}`).join("; "), ok: cov.level === "Complete" },
  ];
  return (
    <section aria-label="Report status" className="flex flex-col gap-2">
      <p className="text-sm font-semibold">{statusLine(report)}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {tiles.map((t) => (
          <div key={t.label} className={`rounded-xl border bg-surface px-4 py-3 ${t.ok ? "border-line" : "border-[var(--warn-border)]"}`}>
            <div className="text-xs text-ink-2">{t.label}</div>
            <div className="mt-1">
              <Badge tone={t.ok ? "ok" : "warn"}>{t.value}</Badge>
            </div>
            <div className="mt-1 text-[11px] leading-snug text-ink-2">{t.sub}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Warnings({ warnings }: { warnings: string[] }) {
  return (
    <div className="rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)] sm:px-5">
      <div className="font-semibold">Data notes ({warnings.length})</div>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
  flow,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "pos" | "neg";
  /** Label in the external flow color. */
  flow?: boolean;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className={`text-xs ${flow ? "font-medium text-flow" : "text-ink-2"}`}>{label}</div>
      <div className={`num mt-1 text-xl font-semibold ${tone ?? ""}`}>{value}</div>
      {sub && <div className="mt-1 text-[11px] leading-snug text-ink-2">{sub}</div>}
    </div>
  );
}

function Kpis({ report }: { report: Report }) {
  const s = report.summary;
  const result = toNum(s.periodChangeUsd);
  const inflowParts = [
    ["transfers", s.transfersInUsd],
    ["likely staking rewards", s.stakingRewardsUsd],
    ["returned principal", s.stakingPrincipalUsd],
    ["unresolved", s.unresolvedInflowsUsd],
    ["likely yield (rebase)", s.rebaseUsd],
  ].filter(([, v]) => toNum(v) !== 0);
  const incomeParts = [
    ["interest earned", s.interestIncomeUsd, false],
    ["fees collected", s.feesIncomeUsd, false],
    ["interest paid", s.interestExpenseUsd, true],
  ].filter(([, v]) => toNum(v as string) !== 0) as [string, string, boolean][];
  const netChange = toNum(s.netClosingUsd) - toNum(s.netOpeningUsd);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
      <Kpi label={CLOSING_VALUE_LABEL} value={fmtUsd(s.closingUsd)} sub={`opening ${fmtUsd(s.openingUsd)} at ${report.meta.startDate} prices`} />
      <Kpi
        label={`${LIABILITIES_LABEL} at cutoff`}
        value={fmtUsd(s.liabilitiesClosingUsd)}
        sub={s.liabilityCount === 0 ? "no debt tokens or borrow positions" : `opening ${fmtUsd(s.liabilitiesOpeningUsd)}, ${s.liabilityCount} ${s.liabilityCount === 1 ? "liability" : "liabilities"}`}
      />
      <Kpi label={NET_CLOSING_LABEL} value={fmtUsd(s.netClosingUsd)} sub={`tracked assets minus liabilities, change ${minus(fmtUsd(String(netChange), { sign: true }))}`} />
      <Kpi
        label="Net external flows"
        flow
        value={minus(fmtUsd(s.netExternalUsd, { sign: true }))}
        sub={`in ${fmtUsd(s.inflowsUsd)}, out ${fmtUsd(s.outflowsUsd)}${toNum(s.scopeSwapsUsd) !== 0 ? `, swaps with other tokens ${minus(fmtUsd(s.scopeSwapsUsd, { sign: true }))}` : ""}`}
      />
      <Kpi
        label={PERIOD_CHANGE_LABEL}
        value={minus(fmtUsd(s.periodChangeUsd, { sign: true }))}
        tone={result === 0 ? undefined : result > 0 ? "pos" : "neg"}
        sub={`swap results ${minus(fmtUsd(s.realizedUsd, { sign: true }))}, unrealized ${minus(fmtUsd(s.unrealizedUsd, { sign: true }))}${incomeParts.map(([k, v, neg]) => `, ${k} ${minus(fmtUsd(neg ? `-${v}` : v, { sign: true }))}`).join("")}`}
      />
      <Kpi
        label="Inflows by evidence"
        flow
        value={fmtUsd(s.inflowsUsd)}
        sub={inflowParts.length === 0 ? "no inflows" : inflowParts.map(([k, v]) => `${k} ${fmtUsd(v)}`).join(", ")}
      />
      <Kpi label="Swaps" value={s.swapCount.toLocaleString("en-US")} sub={`volume ${fmtUsd(s.swapVolumeUsd)}`} />
      <Kpi label="Gas fees" value={fmtUsd(s.gasUsd)} sub={`${fmtQty(s.gasEth)} ETH`} />
      <Kpi label="Transactions and events" value={s.txCount.toLocaleString("en-US")} sub={`${s.reviewCount} open ${s.reviewCount === 1 ? "question" : "questions"}`} />
    </div>
  );
}

function Balances({ report, csv, csvExposures }: { report: Report; csv: React.ReactNode; csvExposures: React.ReactNode }) {
  const t = report.balanceTotals;
  const [showInactive, setShowInactive] = useState(false);
  const inactive = report.balances.filter((b) => !b.active).length;
  const rows = showInactive ? report.balances : report.balances.filter((b) => b.active);
  return (
    <Section
      id="balances"
      title="Balance breakdown"
      subtitle="Exact on-chain balances at the last block before each boundary, valued at that time. Assets with no balance and no activity are hidden unless you show them."
      actions={
        <>
          {inactive > 0 && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
              <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
              Show inactive assets ({inactive})
            </label>
          )}
          {csv}
          {csvExposures}
        </>
      }
    >
      <TableWrap>
        <table className="data">
          <thead>
            <tr>
              <th>Asset</th>
              <th className="r">Start qty</th>
              <th className="r">Start price</th>
              <th className="r">Start value</th>
              <th className="r">End qty</th>
              <th className="r">End price</th>
              <th className="r">End value</th>
              <th className="r">Change qty</th>
              <th className="r">Change value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.asset} className={b.active ? "" : "opacity-60"}>
                <td className="font-medium"><AssetLabel asset={b.asset} symbol={b.symbol} /></td>
                <td className="r"><Qty v={b.openingQty} muted /></td>
                <td className="r"><span className="num text-ink-2">{b.openingPrice ? fmtUsd(b.openingPrice) : "n/a"}</span></td>
                <td className="r"><Usd v={b.openingUsd} /></td>
                <td className="r"><Qty v={b.closingQty} muted /></td>
                <td className="r"><span className="num text-ink-2">{b.closingPrice ? fmtUsd(b.closingPrice) : "n/a"}</span></td>
                <td className="r"><Usd v={b.closingUsd} /></td>
                <td className="r"><Qty v={b.deltaQty} sign muted /></td>
                <td className="r"><Usd v={b.deltaUsd} sign /></td>
              </tr>
            ))}
            <tr className="total">
              <td>Total</td>
              <td colSpan={2} />
              <td className="r"><Usd v={t.openingUsd} /></td>
              <td colSpan={2} />
              <td className="r"><Usd v={t.closingUsd} /></td>
              <td />
              <td className="r"><Usd v={t.deltaUsd} sign /></td>
            </tr>
          </tbody>
        </table>
      </TableWrap>
      <div className="border-t border-line">
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Exposure</th>
                <th className="r">Start qty</th>
                <th className="r">Start value</th>
                <th className="r">End qty</th>
                <th className="r">End value</th>
                <th className="r">Change qty</th>
                <th className="r">Change value</th>
              </tr>
            </thead>
            <tbody>
              {report.exposures.map((e) => (
                <tr key={e.label}>
                  <td>{e.label}</td>
                  <td className="r"><Qty v={e.openingQty} muted /></td>
                  <td className="r"><Usd v={e.openingUsd} /></td>
                  <td className="r"><Qty v={e.closingQty} muted /></td>
                  <td className="r"><Usd v={e.closingUsd} /></td>
                  <td className="r"><Qty v={e.deltaQty} sign muted /></td>
                  <td className="r"><Usd v={e.deltaUsd} sign /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>
    </Section>
  );
}

/** Interest and fees, borrows net of repays, and LP rebalances: one column on screen and in the PDF, split in the CSV. */
const positionNet = (r: RollRow) => new D(r.income).add(r.borrowNet).add(r.rebalance).toFixed();

function RollForward({ report, csv }: { report: Report; csv: React.ReactNode }) {
  const showRebase = report.rollforward.some((r) => toNum(r.rebase) !== 0);
  const showPos = report.rollforward.some((r) => positionNet(r) !== "0");
  return (
    <Section
      id="rollforward"
      title="Balance roll-forward (quantities)"
      subtitle="Opening + every classified flow = computed closing, checked against the on-chain closing balance. A non-zero difference means a flow was not captured."
      actions={csv}
    >
      <TableWrap>
        <table className="data">
          <thead>
            <tr>
              <th>Asset</th>
              <th className="r">Opening</th>
              <th className="r flow">Transfers in</th>
              <th className="r flow">Transfers out</th>
              <th className="r flow">Contract in</th>
              <th className="r flow">Contract out</th>
              <th className="r">Swap buys</th>
              <th className="r">Swap sells</th>
              <th className="r">Wrap/convert</th>
              <th className="r">Gas</th>
              {showRebase && <th className="r">Rebase</th>}
              {showPos && (
                <th className="r">
                  <span className="has-tip">
                    Lending / LP
                    <span className="tooltip">Interest and fees earned, borrowed minus repaid, and Uniswap v3 rebalances. Split by column in the CSV.</span>
                  </span>
                </th>
              )}
              <th className="r">Computed closing</th>
              <th className="r">On-chain closing</th>
              <th className="r">Difference</th>
            </tr>
          </thead>
          <tbody>
            {report.rollforward.map((r) => {
              const ok = toNum(r.difference) === 0;
              return (
                <tr key={r.asset}>
                  <td className="font-medium">
                    <AssetLabel asset={r.asset} symbol={r.symbol} />
                    {!r.core && <span className="ml-1.5 text-[11px] text-ink-2">other</span>}
                  </td>
                  <td className="r"><Qty v={r.opening} muted /></td>
                  <td className="r"><Qty v={r.transfersIn} sign muted /></td>
                  <td className="r"><Qty v={r.transfersOut} sign muted /></td>
                  <td className="r"><Qty v={r.contractIn} sign muted /></td>
                  <td className="r"><Qty v={r.contractOut} sign muted /></td>
                  <td className="r"><Qty v={r.swapIn} sign muted /></td>
                  <td className="r"><Qty v={r.swapOut} sign muted /></td>
                  <td className="r"><Qty v={r.wrapNet} sign muted /></td>
                  <td className="r"><Qty v={r.gas} sign muted /></td>
                  {showRebase && <td className="r"><Qty v={r.rebase} sign muted /></td>}
                  {showPos && <td className="r"><Qty v={positionNet(r)} sign muted /></td>}
                  <td className="r font-medium"><Qty v={r.computedClosing} /></td>
                  <td className="r font-medium"><Qty v={r.onchainClosing} /></td>
                  <td className="r">
                    {ok ? (
                      <Badge tone="ok">0</Badge>
                    ) : (
                      <>
                        <Badge tone="warn">{minus(fmtQty(r.difference, { sign: true }))}</Badge>
                        <div className="mt-0.5 text-[11px] whitespace-nowrap text-ink-2">{minus(fmtUsd(r.differenceUsd))} at end price</div>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </Section>
  );
}

function Swaps({ report, csv }: { report: Report; csv: React.ReactNode }) {
  const { visible, more } = usePaged(report.swaps);
  return (
    <Section
      id="swaps"
      title={`Swaps (${report.swaps.length})`}
      subtitle="Trades: the wallet gave one or more priced assets and received others in the same transaction. Swap result = value received minus the cost of what was sold, by the chosen cost basis method; period basis means the opening balance at the start-date price."
      actions={csv}
    >
      {report.swaps.length === 0 ? (
        <Empty>No swaps in this period.</Empty>
      ) : (
        <>
          <TableWrap>
            <table className="data">
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Tx</th>
                  <th>Venue</th>
                  <th>Sold</th>
                  <th>Bought</th>
                  <th className="r">Value</th>
                  <th>Effective price</th>
                  <th className="r">Cost basis</th>
                  <th>Swap result</th>
                  <th className="r">Gas</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => (
                  <tr key={s.hash}>
                    <td className="num text-ink-2">{fmtDate(s.ts)}</td>
                    <td><TxLink hash={s.hash} /></td>
                    <td className="text-xs">{s.venue}</td>
                    <td>
                      {s.sold.map((l) => (
                        <div key={l.asset} className="num flex items-center gap-1.5"><Qty v={`-${l.qty}`} color /> <AssetLabel asset={l.asset} symbol={l.symbol} /></div>
                      ))}
                    </td>
                    <td>
                      {s.bought.map((l) => (
                        <div key={l.asset} className="num flex items-center gap-1.5"><Qty v={l.qty} color /> <AssetLabel asset={l.asset} symbol={l.symbol} /></div>
                      ))}
                      <Flags flags={s.flags} />
                    </td>
                    <td className="r"><Usd v={s.valueUsd} /></td>
                    <td className="num text-xs text-ink-2">{s.priceText}</td>
                    <td className="r">{s.costBasisUsd ? <Usd v={s.costBasisUsd} /> : <span className="text-ink-2">-</span>}</td>
                    <td>
                      {s.realizedUsd ? (
                        <>
                          <div className="text-xs whitespace-nowrap">
                            <span className="text-ink-2">{s.resultLabel}:</span> <Usd v={s.realizedUsd} sign />
                          </div>
                          {s.basisNotes.map((n) => (
                            <div key={n} className="text-[11px] leading-snug text-ink-2">{n}</div>
                          ))}
                        </>
                      ) : (
                        <span className="text-ink-2">-</span>
                      )}
                    </td>
                    <td className="r"><Usd v={s.gasUsd} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {more}
        </>
      )}
    </Section>
  );
}

function Flows({ report, csv }: { report: Report; csv: React.ReactNode }) {
  const { visible, more } = usePaged(report.transfers);
  return (
    <Section
      id="flows"
      flow
      title={`External flows (${report.transfers.length})`}
      subtitle="Money that entered or left the wallet without a trade. These are kept out of the period value change. Inflows are labeled by evidence; outflows show their cost basis and the price change since it."
      actions={csv}
    >
      {report.transfers.length === 0 ? (
        <Empty>No external flows in this period.</Empty>
      ) : (
        <>
          <TableWrap>
            <table className="data">
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Tx</th>
                  <th>Type</th>
                  <th>Asset</th>
                  <th className="r">Qty</th>
                  <th className="r">Value</th>
                  <th>Counterparty</th>
                  <th className="r">Cost basis</th>
                  <th className="r">Price change</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((t, i) => (
                  <tr key={`${t.hash}-${t.asset}-${i}`}>
                    <td className="num text-ink-2">{fmtDate(t.ts)}</td>
                    <td><TxLink hash={t.hash} /></td>
                    <td>
                      <Badge tone={t.category === "TRANSFER_IN" || t.category === "TRANSFER_OUT" ? "flow" : "warn"}>{t.categoryLabel}</Badge>
                      <Flags flags={t.flags} />
                    </td>
                    <td className="font-medium"><AssetLabel asset={t.asset} symbol={t.symbol} /></td>
                    <td className="r">
                      <Qty v={t.direction === "in" ? t.qty : `-${t.qty}`} color />
                    </td>
                    <td className="r"><Usd v={t.usd} /></td>
                    <td><AddrLink address={t.counterparty} type={t.counterpartyType} /></td>
                    <td className="r">{t.basisUsd ? <Usd v={t.basisUsd} /> : <span className="text-ink-2">-</span>}</td>
                    <td className="r">{t.holdingResultUsd ? <Usd v={t.holdingResultUsd} sign /> : <span className="text-ink-2">-</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {more}
        </>
      )}
    </Section>
  );
}

function OpenQuestions({ report, csv }: { report: Report; csv: React.ReactNode }) {
  const questions = openQuestions(report);
  return (
    <Section
      id="questions"
      title={`Open questions (${questions.length})`}
      subtitle="Movements whose treatment depends on facts the chain cannot show, largest first. They keep their effect on the totals (provisional) until someone answers the question."
      actions={csv}
    >
      {questions.length === 0 ? (
        <Empty>No open questions: every movement has a confirmed category.</Empty>
      ) : (
        <TableWrap maxHeight={520}>
          <table className="data">
            <thead>
              <tr>
                <th>Date (UTC)</th>
                <th>Tx</th>
                <th>Category</th>
                <th>Amount</th>
                <th className="r">Value</th>
                <th>Question</th>
              </tr>
            </thead>
            <tbody>
              {questions.map((r, i) => (
                <tr key={`${r.hash}-${i}`}>
                  <td className="num text-ink-2">{fmtDate(r.ts)}</td>
                  <td><TxLink hash={r.hash} /></td>
                  <td>
                    <Badge tone="warn">{r.categoryLabel}</Badge>
                    <div className="mt-1 text-[11px] text-ink-2">{r.classificationStatus === "provisional" ? "Provisional" : "Needs review"}</div>
                  </td>
                  <td className="num text-xs">{r.details}</td>
                  <td className="r"><Usd v={r.usd} /></td>
                  <td className="max-w-md text-xs">
                    <div>{r.question}</div>
                    <div className="mt-0.5 text-ink-2">{r.reason}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Section>
  );
}

function Gas({ report, csv, csvFees, csvFailed }: { report: Report; csv: React.ReactNode; csvFees: React.ReactNode; csvFailed: React.ReactNode }) {
  const g = report.gas;
  return (
    <Section
      id="gas"
      title="Gas and fees"
      subtitle="Network fees the wallet paid, valued when paid. Failed transactions still cost gas. The fees CSV has one row per transaction with gas used and effective gas price."
      actions={<>{csv}{report.fees.length > 0 && csvFees}{g.failed.length > 0 && csvFailed}</>}
    >
      {g.byCategory.length === 0 ? (
        <Empty>The wallet sent no transactions in this period.</Empty>
      ) : (
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Activity</th>
                <th className="r">Transactions</th>
                <th className="r">ETH</th>
                <th className="r">USD</th>
              </tr>
            </thead>
            <tbody>
              {g.byCategory.map((c) => (
                <tr key={c.label}>
                  <td>{c.label}</td>
                  <td className="r num">{c.txCount}</td>
                  <td className="r"><Qty v={c.eth} /></td>
                  <td className="r"><Usd v={c.usd} /></td>
                </tr>
              ))}
              <tr className="total">
                <td>Total</td>
                <td className="r num">{g.byCategory.reduce((a, c) => a + c.txCount, 0)}</td>
                <td className="r"><Qty v={g.totalEth} /></td>
                <td className="r"><Usd v={g.totalUsd} /></td>
              </tr>
            </tbody>
          </table>
        </TableWrap>
      )}
      {g.failed.length > 0 && (
        <div className="border-t border-line">
          <div className="px-4 pt-3 text-xs font-medium text-ink-2 sm:px-5">Failed transactions ({g.failed.length})</div>
          <TableWrap>
            <table className="data">
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Tx</th>
                  <th>To</th>
                  <th>Method</th>
                  <th className="r">Gas ETH</th>
                  <th className="r">Gas USD</th>
                </tr>
              </thead>
              <tbody>
                {g.failed.map((f) => (
                  <tr key={f.hash}>
                    <td className="num text-ink-2">{fmtDate(f.ts)}</td>
                    <td><TxLink hash={f.hash} /></td>
                    <td><AddrLink address={f.to} /></td>
                    <td className="font-mono text-xs">{f.method}</td>
                    <td className="r"><Qty v={f.gasEth} /></td>
                    <td className="r"><Usd v={f.gasUsd} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </Section>
  );
}

function Staking({ report, csv, csvConversions }: { report: Report; csv: React.ReactNode; csvConversions: React.ReactNode }) {
  const rows = report.staking;
  const conv = report.conversions;
  return (
    <Section
      id="staking"
      title="Staking and savings tokens"
      subtitle={`stETH, wstETH, rETH, eETH, weETH, sUSDS and sUSDe, read at both blocks with their conversion rate. Quantity changes are split into transfers, conversions and rebases (with share evidence); for the other tokens the quantity stays fixed and the underlying per token moves (rate change).${report.meta.scope === "core" ? " With the core scope they are listed here but not counted in totals." : ""}`}
      actions={<>{rows.length > 0 && csv}{conv.length > 0 && csvConversions}</>}
    >
      {rows.length === 0 ? (
        <Empty>No staking or savings tokens held or moved in this period.</Empty>
      ) : (
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Token</th>
                <th className="r">Start qty</th>
                <th className="r">Transfers</th>
                <th className="r">Conversions</th>
                <th className="r">Rebase</th>
                <th className="r">End qty</th>
                <th className="r">Rate start / end</th>
                <th className="r">Rate change</th>
                <th className="r">End value</th>
                <th>Valuation</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.asset}>
                  <td className="font-medium">
                    <AssetLabel asset={x.asset} symbol={x.symbol} />
                    <div className="text-[11px] font-normal text-ink-2">{x.rateSource}</div>
                  </td>
                  <td className="r"><Qty v={x.opening.qty} muted /></td>
                  <td className="r"><Qty v={x.transferQty} sign muted /></td>
                  <td className="r"><Qty v={x.conversionQty} sign muted /></td>
                  <td className="r">
                    <Qty v={x.rebaseQty} sign muted />
                    {x.rebaseEvidence && <div className="text-[11px] text-ink-2">{x.rebaseEvidence === "shares_unchanged" ? "Shares unchanged" : "Share rate"}</div>}
                    {toNum(x.unexplainedQty) !== 0 && (
                      <div className="text-[11px] text-neg">
                        Unreconciled <Qty v={x.unexplainedQty} sign />
                      </div>
                    )}
                  </td>
                  <td className="r"><Qty v={x.closing.qty} muted /></td>
                  <td className="r num text-xs">
                    {x.opening.conversionRate === null && x.closing.conversionRate === null ? (
                      "n/a"
                    ) : (
                      <>
                        {x.opening.conversionRate ? fmtQty(x.opening.conversionRate) : "n/a"} / {x.closing.conversionRate ? fmtQty(x.closing.conversionRate) : "n/a"}
                        <div className="text-[11px] text-ink-2">
                          {x.underlyingSymbol} per {x.kind === "shares" ? "share" : x.symbol}
                        </div>
                      </>
                    )}
                  </td>
                  <td className="r">
                    {x.kind === "shares" ? (
                      <span className="text-ink-2">-</span>
                    ) : x.rateChangeUnderlying === null ? (
                      <span className="text-ink-2">n/a</span>
                    ) : (
                      <>
                        <Qty v={x.rateChangeUnderlying} sign muted /> <span className="text-xs text-ink-2">{x.underlyingSymbol}</span>
                        <div className="text-[11px]"><Usd v={x.rateChangeUsd} sign /></div>
                      </>
                    )}
                  </td>
                  <td className="r"><Usd v={x.closing.usd} /></td>
                  <td>
                    {x.closing.valuationMethod ? (
                      <Badge tone={x.closing.valuationMethod === "conversion_estimate" ? "warn" : "neutral"}>{VALUATION_LABEL[x.closing.valuationMethod]}</Badge>
                    ) : (
                      <span className="text-ink-2">n/a</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {conv.length > 0 && (
        <div className="border-t border-line">
          <p className="px-4 pt-3 pb-3 text-xs text-ink-2 sm:px-5">
            <span className="font-medium">Conversions ({conv.length}).</span> Stake, wrap, deposit and redeem transactions matched against the verified token contracts. The cost lots move to the new token with their dates; no swap result is posted.
          </p>
          <TableWrap>
            <table className="data">
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Tx</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="r">Rate</th>
                  <th className="r">Value</th>
                  <th className="r">Basis carried</th>
                  <th>Booking</th>
                </tr>
              </thead>
              <tbody>
                {conv.map((x) => (
                  <tr key={x.fromEventId}>
                    <td className="num text-ink-2">{fmtDate(x.ts)}</td>
                    <td><TxLink hash={x.hash} /></td>
                    <td className="num"><Qty v={`-${x.fromQty}`} sign /> <AssetLabel asset={x.fromAsset} symbol={x.fromSymbol} /></td>
                    <td className="num"><Qty v={x.toQty} sign /> <AssetLabel asset={x.toAsset} symbol={x.toSymbol} /></td>
                    <td className="r num text-xs">{fmtQty(x.rate)}</td>
                    <td className="r"><Usd v={x.valueUsd} /></td>
                    <td className="r"><Usd v={x.basisUsd} /></td>
                    <td className="text-xs text-ink-2">{BOOKING_LABEL[x.booking]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </Section>
  );
}

const shortId = (id: string) => (id.length > 24 ? `${id.slice(0, 18)}...${id.slice(-4)}` : id);

function Positions({ report, csv, csvLiabilities }: { report: Report; csv: React.ReactNode; csvLiabilities: React.ReactNode }) {
  const rows = report.positions.filter((p) => !p.liability);
  const liab = report.liabilities;
  const checked = report.coverage.filter((c) => c.key === "positions_checked");
  return (
    <Section
      id="positions"
      title="DeFi positions and liabilities"
      subtitle={`Aave V3, ERC-4626 vaults (incl. MetaMorpho and Morpho Vault V2), Morpho Blue markets and Uniswap v3 liquidity, read on-chain at both blocks. The receipt is the position: its underlying is not counted again. Debt is a liability, never an asset; the value bridge closes on net value.${report.meta.scope === "core" ? " With the core scope they are listed here but not counted in totals." : ""}`}
      actions={<>{report.positions.length > 0 && csv}{liab.length > 0 && csvLiabilities}</>}
    >
      {checked.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 pb-3 text-xs text-ink-2 sm:px-5">
          {checked.map((c) => (
            <span key={c.subject ?? c.label} className="has-tip inline-flex items-center gap-1.5">
              {c.label}
              <Badge tone={c.status === "complete" ? "ok" : c.status === "skipped" ? "neutral" : "warn"}>{c.status}</Badge>
              <span className="tooltip">{c.detail}</span>
            </span>
          ))}
        </div>
      )}
      {rows.length === 0 ? (
        <Empty>No DeFi positions held or moved in this period.</Empty>
      ) : (
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Position</th>
                <th>Status</th>
                <th className="r">Start qty</th>
                <th className="r">Moved in/out</th>
                <th className="r">Interest / fees</th>
                <th className="r">Rebalance</th>
                <th className="r">End qty</th>
                <th className="r">End value</th>
                <th>Valuation</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const income = toNum(p.interestQty) !== 0 ? p.interestQty : p.feesQty;
                const incomeUsd = toNum(p.interestQty) !== 0 ? p.interestUsd : p.feesUsd;
                const label = toNum(p.interestQty) !== 0 ? INTEREST_LABEL[p.kind as keyof typeof INTEREST_LABEL] : toNum(p.feesQty) !== 0 ? INTEREST_LABEL.fees : null;
                return (
                  <tr key={p.asset}>
                    <td className="font-medium">
                      <AssetLabel asset={p.underlying} symbol={p.symbol} />
                      <div className="text-[11px] font-normal text-ink-2">
                        {p.protocol}
                        {p.positionId !== p.asset && <> · <span className="num">{shortId(p.positionId)}</span></>}
                      </div>
                    </td>
                    <td>
                      <Badge tone={p.closing.status === "unsupported_custody" || p.closing.status === "read_failed" ? "warn" : "neutral"}>{POSITION_STATUS_LABEL[p.closing.status]}</Badge>
                    </td>
                    <td className="r"><Qty v={p.opening.qty} muted /></td>
                    <td className="r"><Qty v={p.flowQty} sign muted /></td>
                    <td className="r">
                      <Qty v={income} sign muted />
                      {label && <div className="text-[11px] text-ink-2">{label}</div>}
                      {label && <div className="text-[11px]"><Usd v={incomeUsd} sign /></div>}
                      {p.closing.collectible !== null && toNum(p.closing.collectible) !== 0 && (
                        <div className="text-[11px] text-ink-2">Uncollected at cutoff <Qty v={p.closing.collectible} /> (not counted)</div>
                      )}
                    </td>
                    <td className="r"><Qty v={p.rebalanceQty} sign muted /></td>
                    <td className="r">
                      <Qty v={p.closing.qty} muted />
                      {p.closing.underlyingQty !== null && p.closing.underlyingQty !== p.closing.qty && (
                        <div className="text-[11px] text-ink-2"><Qty v={p.closing.underlyingQty} /> {p.underlyingSymbol}</div>
                      )}
                      {toNum(p.unexplainedQty) !== 0 && (
                        <div className="text-[11px] text-neg">Unreconciled <Qty v={p.unexplainedQty} sign /></div>
                      )}
                    </td>
                    <td className="r"><Usd v={p.closing.usd} /></td>
                    <td>
                      {p.closing.valuationMethod ? (
                        <Badge tone={p.closing.valuationMethod === "conversion_estimate" ? "warn" : "neutral"}>{VALUATION_LABEL[p.closing.valuationMethod]}</Badge>
                      ) : (
                        <span className="text-ink-2">n/a</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {liab.length > 0 && (
        <div className="border-t border-line">
          <p className="px-4 pt-3 pb-3 text-xs text-ink-2 sm:px-5">
            <span className="font-medium">{LIABILITIES_LABEL} ({liab.length}).</span> Debt in underlying units, valued at the underlying quote. Borrowed funds are not inflows and repayments are not outflows: they change the liability.
            {report.meta.scope === "core" && " With the core scope they are listed but not counted."}
          </p>
          <TableWrap>
            <table className="data">
              <thead>
                <tr>
                  <th>Liability</th>
                  <th className="r">Start</th>
                  <th className="r">Borrowed</th>
                  <th className="r">Repaid</th>
                  <th className="r">Interest</th>
                  <th className="r">End</th>
                  <th className="r">Start value</th>
                  <th className="r">End value</th>
                  <th className="r">
                    <span className="has-tip">
                      Price effect
                      <span className="tooltip">Effect of the underlying price on the net value: a debt that loses value raises it. Same sign as the value bridge.</span>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {liab.map((x) => (
                  <tr key={x.asset}>
                    <td className="font-medium">
                      <AssetLabel asset={x.underlying} symbol={x.symbol} />
                      <div className="text-[11px] font-normal text-ink-2">{x.protocol}</div>
                    </td>
                    <td className="r"><Qty v={x.openingQty} muted /></td>
                    <td className="r"><Qty v={x.borrowedQty} muted /></td>
                    <td className="r"><Qty v={x.repaidQty} muted /></td>
                    <td className="r">
                      <Qty v={x.interestQty} muted />
                      {x.interestEvidence && <div className="text-[11px] text-ink-2">{x.interestEvidence}</div>}
                    </td>
                    <td className="r">
                      <Qty v={x.closingQty} muted />
                      {(toNum(x.unlinkedQty) !== 0 || toNum(x.unexplainedQty) !== 0) && (
                        <div className="text-[11px] text-neg">Open question <Qty v={String(toNum(x.unlinkedQty) + toNum(x.unexplainedQty))} sign /></div>
                      )}
                    </td>
                    <td className="r"><Usd v={x.openingUsd} /></td>
                    <td className="r"><Usd v={x.closingUsd} /></td>
                    <td className="r"><Usd v={new D(x.priceChangeUsd).neg().toFixed()} sign /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </Section>
  );
}

function Tokens({ report, csv, csvUnpriced }: { report: Report; csv: React.ReactNode; csvUnpriced: React.ReactNode }) {
  const excluded = excludedTokensShown(report);
  return (
    <Section
      id="tokens"
      title="Other tokens"
      subtitle={
        report.meta.scope === "core"
          ? "Priced tokens outside the core assets. With the core scope they are listed here but not counted in totals. Unpriced tokens (often spam) are always excluded."
          : "Priced tokens outside the core assets. With the all-tokens scope they count in totals and P&L. Unpriced tokens (often spam) are always excluded."
      }
      actions={<>{report.otherTokens.length > 0 && csv}{report.unpricedTokens.length > 0 && csvUnpriced}</>}
    >
      {report.otherTokens.length === 0 ? (
        <Empty>No other priced tokens held or moved in this period.</Empty>
      ) : (
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Token</th>
                <th>Address</th>
                <th className="r">Start qty</th>
                <th className="r">Start value</th>
                <th className="r">End qty</th>
                <th className="r">End value</th>
                <th className="r">Movements</th>
              </tr>
            </thead>
            <tbody>
              {report.otherTokens.map((t) => (
                <tr key={t.asset}>
                  <td className="font-medium"><AssetLabel asset={t.asset} symbol={t.symbol} /> <span className="text-xs font-normal text-ink-2">{t.name}</span></td>
                  <td><AddrLink address={t.asset} /></td>
                  <td className="r"><Qty v={t.openingQty} muted /></td>
                  <td className="r"><Usd v={t.openingUsd} /></td>
                  <td className="r"><Qty v={t.closingQty} muted /></td>
                  <td className="r"><Usd v={t.closingUsd} /></td>
                  <td className="r num">{t.movements}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {report.unpricedTokens.length > 0 && (
        <div className="border-t border-line">
          <p className="px-4 pt-3 pb-3 text-xs text-ink-2 sm:px-5">
            <span className="font-medium">Excluded from totals ({report.unpricedTokens.length}).</span> Quantities are summed from transfers, not read on-chain; n/a when the full history was not loaded or the transfers are spoofed.
            {excluded.idleSpam > 0 && ` ${excluded.idleSpam} spam or unlisted token(s) with no activity in the period are only in the CSV.`}
          </p>
          {excluded.shown.length > 0 && (
            <TableWrap>
              <table className="data">
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Reason</th>
                    <th className="r">Start qty</th>
                    <th className="r">End qty</th>
                    <th className="r">Movements</th>
                  </tr>
                </thead>
                <tbody>
                  {excluded.shown.slice(0, 40).map((t) => (
                    <tr key={t.asset}>
                      <td>
                        <a href={etherscanAddress(t.asset)} target="_blank" rel="noopener noreferrer">{t.symbol}</a>{" "}
                        <span className="text-xs text-ink-2">{t.name}</span>
                      </td>
                      <td className="text-ink-2">{EXCLUSION_LABEL[t.exclusionReason]}</td>
                      <td className="r"><Qty v={t.openingQty} muted /></td>
                      <td className="r"><Qty v={t.closingQty} muted /></td>
                      <td className="r num">{t.movements}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          {excluded.shown.length > 40 && <p className="px-4 pb-3 text-xs text-ink-2 sm:px-5">And {excluded.shown.length - 40} more (see the CSV).</p>}
        </div>
      )}
    </Section>
  );
}

function Ledger({ report, csv }: { report: Report; csv: React.ReactNode }) {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? report.ledger : report.ledger.filter((l) => l.inScope);
  const { visible, more } = usePaged(rows, 50);
  return (
    <Section
      id="ledger"
      title={`Ledger (${rows.length})`}
      subtitle="Every balance movement with its category, including gas. This is the row-level file to import into accounting tools."
      actions={
        <>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            Include tokens outside scope
          </label>
          {csv}
        </>
      }
    >
      {rows.length === 0 ? (
        <Empty>No movements in this period.</Empty>
      ) : (
        <>
          <TableWrap>
            <table className="data">
              <thead>
                <tr>
                  <th>Date (UTC)</th>
                  <th>Tx</th>
                  <th>Category</th>
                  <th>Asset</th>
                  <th className="r">Qty</th>
                  <th className="r">Price</th>
                  <th className="r">Value</th>
                  <th>Counterparty</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((l, i) => (
                  <tr key={`${l.hash}-${l.asset}-${l.categoryLabel}-${i}`} className={l.inScope ? "" : "opacity-60"}>
                    <td className="num text-ink-2">{fmtDate(l.ts)}</td>
                    <td><TxLink hash={l.hash} /></td>
                    <td className={`text-xs ${EXTERNAL_CATEGORIES.has(l.category) ? "text-flow" : ""}`}>{l.categoryLabel}</td>
                    <td className="font-medium"><AssetLabel asset={l.asset} symbol={l.symbol} /></td>
                    <td className="r"><Qty v={l.qty} color /></td>
                    <td className="r"><span className="num text-ink-2">{l.priceUsd ? fmtUsd(l.priceUsd) : "n/a"}</span></td>
                    <td className="r"><Usd v={l.usd} /></td>
                    <td><AddrLink address={l.counterparty} type={l.counterpartyType} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {more}
        </>
      )}
    </Section>
  );
}

function Method({ report }: { report: Report }) {
  return (
    <Section id="method" title="Methodology and sources">
      <div className="grid gap-6 px-4 py-4 text-[13px] text-ink-2 sm:px-5 md:grid-cols-[2fr_1fr]">
        <ul className="list-disc space-y-1.5 pl-5">
          {report.meta.method.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
        <div>
          <div className="mb-1.5 font-medium text-ink">Data sources</div>
          <ul className="list-disc space-y-1.5 pl-5">
            {report.meta.sources.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <div className="mt-4 mb-1.5 font-medium text-ink">Data coverage checks</div>
          <ul className="space-y-1.5">
            {report.coverage.map((c) => (
              <li key={`${c.key}:${c.label}`} className="text-xs">
                <Badge tone={c.status === "complete" ? "ok" : "warn"}>{c.status}</Badge> <span className="text-ink">{c.label}</span>
                <div className="mt-0.5">{c.detail}</div>
              </li>
            ))}
          </ul>
          <div className="mt-3 text-xs text-ink-2">
            Report ID <span className="font-mono">{report.meta.reportId}</span>, schema v{report.meta.schemaVersion}, app v{report.meta.version}
          </div>
        </div>
      </div>
    </Section>
  );
}
