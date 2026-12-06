import { Document, Image, Link, Page, StyleSheet, Text, View, pdf } from "@react-pdf/renderer";
import { CORE_ASSETS, CORE_LABEL, CORE_SYMBOLS_TEXT } from "@/lib/config/tokens";
import { APP_NAME } from "@/lib/brand";
import { fmtDate, fmtQty, fmtUsd, shortAddr, toNum } from "@/lib/format";
import { BOOKING_LABEL, CLOSING_VALUE_LABEL, EXCLUSION_LABEL, EXTERNAL_BRIDGE_KEYS, INTEREST_LABEL, LIABILITIES_LABEL, NET_CLOSING_LABEL, PERIOD_CHANGE_LABEL, POSITION_STATUS_LABEL, VALUATION_LABEL } from "@/lib/labels";
import { classificationStatus, coverageStatus, dataNotes, excludedTokensShown, openQuestions, quantityStatus, statusLine } from "@/lib/status";
import { D } from "@/lib/decimal";
import type { Report } from "@/lib/types";
import { fileBase, saveBlob } from "./csv";

// Built-in Helvetica only covers WinAnsi, so strings stay ASCII plus the middle dot.
const ascii = (s: string) => s.replace(/[^\x20-\x7E\u00B7]/g, (c) => (c === "\u2212" ? "-" : ""));

const MAX_LEDGER_ROWS = 400;

// Light theme tokens from app/globals.css (PDF has no CSS variables).
const C = {
  ink: "#0D1736",
  ink2: "#4D5874",
  line: "#DCE2F2",
  head: "#F5F7FE",
  pos: "#096641",
  neg: "#AD2435",
  accent: "#5236CA",
  flow: "#2454A4",
  barPos: "#096641",
  barNeg: "#AD2435",
  barFlow: "#2454A4",
  barTotal: "#7986A6",
  warnBg: "#fff7e0",
  warnText: "#6b4e00",
};

const s = StyleSheet.create({
  page: { paddingTop: 32, paddingBottom: 44, paddingHorizontal: 32, fontSize: 8, color: C.ink, fontFamily: "Helvetica" },
  h1: { fontSize: 16, fontFamily: "Helvetica-Bold", marginBottom: 4 },
  h2: { fontSize: 11, fontFamily: "Helvetica-Bold", marginTop: 14, marginBottom: 3 },
  sub: { fontSize: 7.5, color: C.ink2, marginBottom: 6 },
  meta: { fontSize: 8, color: C.ink2, marginBottom: 2 },
  kpiRow: { flexDirection: "row", flexWrap: "wrap", marginTop: 10, marginHorizontal: -3 },
  kpi: { width: "33.33%", padding: 3 },
  kpiBox: { borderWidth: 1, borderColor: C.line, borderRadius: 4, padding: 6 },
  kpiLabel: { fontSize: 7, color: C.ink2 },
  kpiValue: { fontSize: 11, fontFamily: "Helvetica-Bold", marginTop: 2 },
  kpiSub: { fontSize: 6.5, color: C.ink2, marginTop: 2 },
  table: { borderWidth: 1, borderColor: C.line, borderRadius: 3 },
  tr: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.line },
  th: { padding: 4, fontFamily: "Helvetica-Bold", color: C.ink2, backgroundColor: C.head, fontSize: 7 },
  td: { padding: 4, fontSize: 7.5 },
  r: { textAlign: "right" },
  total: { fontFamily: "Helvetica-Bold", backgroundColor: C.head },
  warn: { backgroundColor: C.warnBg, color: C.warnText, padding: 6, borderRadius: 3, marginTop: 8, fontSize: 7.5 },
  iconLetter: { width: 8, height: 8, marginRight: 3, borderRadius: 4, backgroundColor: C.head, borderWidth: 0.5, borderColor: C.line, alignItems: "center", justifyContent: "center" },
  footer: { position: "absolute", bottom: 18, left: 32, right: 32, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: C.ink2 },
  link: { color: C.accent, textDecoration: "none" },
});

interface Col {
  h: string;
  w: number;
  r?: boolean;
}

/** A table cell: plain text, or text with a color, a link or a coin logo (PNG data URI). */
type Cell = string | { t: string; color?: string; href?: string; icon?: string /* "" keeps an empty slot */ };

/** Coin logos by asset key, as PNG data URIs (react-pdf cannot draw SVG files). */
export type PdfIcons = Record<string, string>;

function Table({ cols, rows, totalLast }: { cols: Col[]; rows: Cell[][]; totalLast?: boolean }) {
  return (
    <View style={s.table}>
      <View style={s.tr} fixed>
        {cols.map((c) => (
          <Text key={c.h} style={[s.th, { width: `${c.w}%` }, c.r ? s.r : {}]}>
            {c.h}
          </Text>
        ))}
      </View>
      {rows.map((row, i) => (
        <View key={i} style={[s.tr, i === rows.length - 1 ? { borderBottomWidth: 0 } : {}]} wrap={false}>
          {row.map((cell, j) => {
            const c = typeof cell === "string" ? { t: cell } : cell;
            const style = [s.td, { width: `${cols[j].w}%` }, cols[j].r ? s.r : {}, totalLast && i === rows.length - 1 ? s.total : {}, c.color ? { color: c.color } : {}];
            if (c.icon !== undefined) {
              return (
                <View key={j} style={[...style, { flexDirection: "row", alignItems: "center" }]}>
                  {c.icon ? (
                    // eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt; the symbol follows
                    <Image src={c.icon} style={{ width: 8, height: 8, marginRight: 3 }} />
                  ) : (
                    // No artwork: a neutral circle with the first letter, like the screen.
                    <View style={s.iconLetter}>
                      <Text style={{ fontSize: 4.5, fontFamily: "Helvetica-Bold", color: C.ink2 }}>{ascii((c.t.replace(/[^A-Za-z0-9]/g, "")[0] ?? "?").toUpperCase())}</Text>
                    </View>
                  )}
                  <Text>{ascii(c.t)}</Text>
                </View>
              );
            }
            return c.href ? (
              <Link key={j} src={c.href} style={[...style, s.link]}>
                {ascii(c.t)}
              </Link>
            ) : (
              <Text key={j} style={style}>
                {ascii(c.t)}
              </Text>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/**
 * Quantity for narrow PDF columns: wei-sized dust (for example stETH share rounding) shows as "<1e-9",
 * other amounts under 0.0001 in exponent form so they fit. The CSV keeps full precision.
 */
const qty = (v: string, o: { sign?: boolean } = {}) => {
  const n = toNum(v);
  const sign = n < 0 ? "-" : o.sign ? "+" : "";
  if (n !== 0 && Math.abs(n) < 1e-9) return `${sign}<1e-9`;
  if (n !== 0 && Math.abs(n) < 1e-4) return `${sign}${Math.abs(n).toExponential(3)}`;
  return fmtQty(v, o);
};

const signed = (v: string | null) => {
  if (v === null) return { t: "n/a" };
  const n = toNum(v);
  return { t: fmtUsd(v, { sign: true }), color: n === 0 ? undefined : n > 0 ? C.pos : C.neg };
};
const tx = (hash: string) =>
  !hash ? { t: "period" } : hash.startsWith("beacon-") ? { t: hash } : { t: shortAddr(hash), href: `https://etherscan.io/tx/${hash}` };

function Footer({ r }: { r: Report }) {
  return (
    <View style={s.footer} fixed>
      <Text>
        {ascii(`${r.meta.wallet}  |  ${r.meta.startDate} to ${r.meta.endDate} (UTC)${r.meta.partial ? " partial" : ""}  |  Report ID ${r.meta.reportId}  |  v${r.meta.version}  |  Built by Paolo Diomede (pdiomede.com)`)}
      </Text>
      <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
    </View>
  );
}

function Bridge({ r }: { r: Report }) {
  let running = 0;
  const bars = r.bridge.map((b) => {
    const v = toNum(b.usd);
    if (b.kind === "delta") {
      const from = running;
      running += v;
      return { b, from, to: running };
    }
    running = v;
    return { b, from: 0, to: v };
  });
  const ends = bars.flatMap((x) => [x.from, x.to]);
  const min = Math.min(0, ...ends);
  const max = Math.max(0, ...ends);
  const span = max - min || 1;
  const pct = (x: number) => ((x - min) / span) * 100;
  return (
    <View style={s.table}>
      {bars.map(({ b, from, to }, i) => {
        const total = b.kind !== "delta";
        const flow = EXTERNAL_BRIDGE_KEYS.has(b.key);
        const v = toNum(b.usd);
        const color = total ? C.barTotal : flow ? C.barFlow : v >= 0 ? C.barPos : C.barNeg;
        return (
          <View key={b.key} style={[s.tr, { alignItems: "center" }, i === bars.length - 1 ? { borderBottomWidth: 0 } : {}]} wrap={false}>
            <Text style={[s.td, { width: "38%" }, total ? { fontFamily: "Helvetica-Bold" } : flow ? { color: C.flow } : {}]}>{ascii(b.label)}</Text>
            <View style={{ width: "44%", height: 10, position: "relative" }}>
              <View
                style={{
                  position: "absolute",
                  left: `${pct(Math.min(from, to))}%`,
                  width: `${Math.max(Math.abs(pct(to) - pct(from)), v === 0 ? 0 : 0.4)}%`,
                  height: 10,
                  backgroundColor: color,
                  borderRadius: 2,
                }}
              />
            </View>
            <Text style={[s.td, s.r, { width: "18%" }, total ? { fontFamily: "Helvetica-Bold" } : {}]}>
              {total ? fmtUsd(b.usd) : fmtUsd(b.usd, { sign: true })}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const hashText = (h: string | null) => (h ? shortAddr(h) : "hash n/a");

export function ReportPdf({ r, icons }: { r: Report; icons?: PdfIcons }) {
  const m = r.meta;
  // With logos on, a token without one gets an empty icon slot so the symbols stay aligned.
  const asset = (key: string, symbol: string): Cell => ({ t: symbol, icon: icons ? (icons[key] ?? "") : undefined });
  const sm = r.summary;
  const cov = coverageStatus(r);
  const notes = dataNotes(r);
  const questions = openQuestions(r);
  const incomeText = [
    ["interest earned", sm.interestIncomeUsd, false],
    ["fees collected", sm.feesIncomeUsd, false],
    ["interest paid", sm.interestExpenseUsd, true],
  ]
    .filter(([, v]) => toNum(v as string) !== 0)
    .map(([k, v, neg]) => `, ${k} ${fmtUsd(neg ? `-${v}` : (v as string), { sign: true })}`)
    .join("");
  const netChange = toNum(sm.netClosingUsd) - toNum(sm.netOpeningUsd);
  // Same nine headlines, in the same order, as the screen.
  const kpis: [string, string, string][] = [
    [CLOSING_VALUE_LABEL, fmtUsd(sm.closingUsd), `opening ${fmtUsd(sm.openingUsd)} at ${m.startDate} prices`],
    [`${LIABILITIES_LABEL} at cutoff`, fmtUsd(sm.liabilitiesClosingUsd), sm.liabilityCount === 0 ? "no debt tokens or borrow positions" : `opening ${fmtUsd(sm.liabilitiesOpeningUsd)}, ${sm.liabilityCount} ${sm.liabilityCount === 1 ? "liability" : "liabilities"}`],
    [NET_CLOSING_LABEL, fmtUsd(sm.netClosingUsd), `tracked assets minus liabilities, change ${fmtUsd(String(netChange), { sign: true })}`],
    ["Net external flows", fmtUsd(sm.netExternalUsd, { sign: true }), `in ${fmtUsd(sm.inflowsUsd)}, out ${fmtUsd(sm.outflowsUsd)}${toNum(sm.scopeSwapsUsd) !== 0 ? `, swaps with other tokens ${fmtUsd(sm.scopeSwapsUsd, { sign: true })}` : ""}`],
    [PERIOD_CHANGE_LABEL, fmtUsd(sm.periodChangeUsd, { sign: true }), `swap results ${fmtUsd(sm.realizedUsd, { sign: true })}, unrealized ${fmtUsd(sm.unrealizedUsd, { sign: true })}${incomeText}`],
    ["Inflows by evidence", fmtUsd(sm.inflowsUsd), inflowBreakdown(r)],
    ["Swaps", String(sm.swapCount), `volume ${fmtUsd(sm.swapVolumeUsd)}`],
    ["Gas fees", fmtUsd(sm.gasUsd), `${fmtQty(sm.gasEth)} ETH`],
    ["Transactions and events", String(sm.txCount), `${sm.reviewCount} open ${sm.reviewCount === 1 ? "question" : "questions"}`],
  ];
  const posRows = r.positions.filter((p) => !p.liability);
  const checked = r.coverage.filter((c) => c.key === "positions_checked");
  const statuses: [string, string, string, boolean][] = [
    ["Quantities", quantityStatus(r), sm.reconciled ? "Opening + flows = on-chain closing for every tracked asset" : "See roll-forward and data notes", sm.reconciled],
    ["Classification", classificationStatus(r), sm.reviewCount === 0 ? "Every movement has a confirmed category" : "Answer the open questions below", sm.reviewCount === 0],
    ["Data coverage", cov.level, cov.gaps.length === 0 ? "Every data check is complete" : cov.gaps.map((g) => `${g.label}: ${g.status}`).join("; "), cov.level === "Complete"],
  ];
  const active = r.balances.filter((b) => b.active);
  const inactive = r.balances.filter((b) => !b.active);
  const excluded = excludedTokensShown(r);
  const activeKeys = new Set(active.map((b) => b.asset));
  const roll = r.rollforward.filter((x) => !x.core || activeKeys.has(x.asset));
  const ledger = r.ledger.filter((l) => l.inScope);
  const period = `${m.startDate} 00:00:00 to ${m.endDate} 23:59:59 UTC`;

  return (
    <Document title={`${APP_NAME} report ${m.wallet} ${m.startDate} to ${m.endDate} (${m.reportId})`} author={APP_NAME} creator={`${APP_NAME} v${m.version}`}>
      <Page size="A4" orientation="landscape" style={s.page}>
        <Text style={s.h1}>{`${APP_NAME} wallet report`}</Text>
        <Text style={s.meta}>{ascii(`Wallet: ${m.wallet}${m.ensName ? ` (${m.ensName})` : ""}  |  ${m.chain}  |  Currency ${m.currency}`)}</Text>
        <Text style={s.meta}>{ascii(`Requested period: ${period}  |  Effective cutoff: ${fmtDate(m.endTs)} UTC`)}</Text>
        {m.partial && <Text style={[s.meta, { color: C.warnText, fontFamily: "Helvetica-Bold" }]}>{ascii(`Partial period, data to ${fmtDate(m.endTs)} UTC`)}</Text>}
        <Text style={s.meta}>
          {ascii(`Blocks ${m.startBlock} (${hashText(m.startBlockHash)}) to ${m.endBlock} (${hashText(m.endBlockHash)})  |  ${m.scope === "core" ? `Scope: ${CORE_LABEL.toLowerCase()} (${CORE_SYMBOLS_TEXT})` : "Scope: all priced tokens"}`)}
        </Text>
        <Text style={s.meta}>{ascii(`Report ID ${m.reportId}  |  Schema v${m.schemaVersion}  |  Generated ${fmtDate(Date.parse(m.generatedAt) / 1000)} UTC`)}</Text>

        <Text style={[s.h2, { marginTop: 10 }]}>{ascii(statusLine(r))}</Text>
        <View style={[s.kpiRow, { marginTop: 4 }]}>
          {statuses.map(([label, value, sub, ok]) => (
            <View key={label} style={{ width: "33.33%", padding: 3 }}>
              <View style={[s.kpiBox, { borderColor: ok ? C.line : C.warnText }]}>
                <Text style={s.kpiLabel}>{label}</Text>
                <Text style={[s.kpiValue, { fontSize: 10, color: ok ? C.pos : C.warnText }]}>{ascii(value)}</Text>
                <Text style={s.kpiSub}>{ascii(sub)}</Text>
              </View>
            </View>
          ))}
        </View>

        <View style={s.kpiRow}>
          {kpis.map(([label, value, sub]) => (
            <View key={label} style={s.kpi}>
              <View style={s.kpiBox}>
                <Text style={s.kpiLabel}>{ascii(label)}</Text>
                <Text style={s.kpiValue}>{ascii(value)}</Text>
                <Text style={s.kpiSub}>{ascii(sub)}</Text>
              </View>
            </View>
          ))}
        </View>

        {notes.length > 0 && (
          <View style={s.warn}>
            <Text style={{ fontFamily: "Helvetica-Bold", marginBottom: 2 }}>Data notes</Text>
            {notes.map((w) => (
              <Text key={w}>{ascii(`- ${w}`)}</Text>
            ))}
          </View>
        )}

        <Text style={s.h2} minPresenceAhead={60}>{`Open questions (${questions.length})`}</Text>
        <Text style={s.sub}>Items whose treatment depends on facts the chain cannot show, largest first. They keep their effect on the bridge until answered.</Text>
        {questions.length === 0 ? (
          <Text>No open questions.</Text>
        ) : (
          <Table
            cols={[{ h: "Date (UTC)", w: 10 }, { h: "Tx", w: 9 }, { h: "Category", w: 14 }, { h: "Amount", w: 19 }, { h: "Value", w: 8, r: true }, { h: "Question", w: 40 }]}
            rows={questions.map((x) => [fmtDate(x.ts), tx(x.hash), x.categoryLabel, x.details, fmtUsd(x.usd), x.question])}
          />
        )}

        <View wrap={false}>
          <Text style={s.h2}>Value bridge (USD)</Text>
          <Text style={s.sub}>External flows are separated first, so the period value change excludes money that simply came in or went out.</Text>
          <Bridge r={r} />
        </View>

        <Text style={s.h2} minPresenceAhead={60}>Assets held or moved in the period</Text>
        <Text style={s.sub}>
          {ascii(`Exact on-chain balances at the last block before each boundary. ${inactive.length > 0 ? `${inactive.length} core ${inactive.length === 1 ? "asset" : "assets"} with no balance and no activity ${inactive.length === 1 ? "is" : "are"} listed in the appendix.` : ""}`)}
        </Text>
        {active.length === 0 ? (
          <Text>No core asset was held or moved in this period.</Text>
        ) : (
          <Table
            cols={[{ h: "Asset", w: 12 }, { h: "Start qty", w: 11, r: true }, { h: "Start price", w: 10, r: true }, { h: "Start value", w: 12, r: true }, { h: "End qty", w: 11, r: true }, { h: "End price", w: 10, r: true }, { h: "End value", w: 12, r: true }, { h: "Change qty", w: 10, r: true }, { h: "Change value", w: 12, r: true }]}
            rows={[
              ...active.map((b) => [asset(b.asset, b.symbol), fmtQty(b.openingQty), b.openingPrice ? fmtUsd(b.openingPrice) : "n/a", fmtUsd(b.openingUsd), fmtQty(b.closingQty), b.closingPrice ? fmtUsd(b.closingPrice) : "n/a", fmtUsd(b.closingUsd), fmtQty(b.deltaQty, { sign: true }), signed(b.deltaUsd)]),
              ["Total", "", "", fmtUsd(r.balanceTotals.openingUsd), "", "", fmtUsd(r.balanceTotals.closingUsd), "", signed(r.balanceTotals.deltaUsd)],
            ]}
            totalLast
          />
        )}

        <Text style={s.h2} minPresenceAhead={60}>Balance roll-forward (quantities)</Text>
        <Text style={s.sub}>{ascii(`Opening + classified flows = computed closing, checked against the on-chain closing balance. ${quantityStatus(r)}.`)}</Text>
        <Table
          cols={[{ h: "Asset", w: 7 }, { h: "Opening", w: 7.5, r: true }, { h: "Transf. in", w: 6.5, r: true }, { h: "Transf. out", w: 6.5, r: true }, { h: "Contract in", w: 6.5, r: true }, { h: "Contract out", w: 7, r: true }, { h: "Swap buys", w: 7, r: true }, { h: "Swap sells", w: 7, r: true }, { h: "Wrap/convert", w: 7.5, r: true }, { h: "Gas", w: 5.5, r: true }, { h: "Rebase", w: 5.5, r: true }, { h: "Lending/LP", w: 6, r: true }, { h: "Computed", w: 7, r: true }, { h: "On-chain", w: 7, r: true }, { h: "Diff", w: 5, r: true }]}
          rows={roll.map((x) => [asset(x.asset, x.symbol), qty(x.opening), qty(x.transfersIn, { sign: true }), qty(x.transfersOut, { sign: true }), qty(x.contractIn, { sign: true }), qty(x.contractOut, { sign: true }), qty(x.swapIn, { sign: true }), qty(x.swapOut, { sign: true }), qty(x.wrapNet, { sign: true }), qty(x.gas, { sign: true }), qty(x.rebase, { sign: true }), qty(new D(x.income).add(x.borrowNet).add(x.rebalance).toFixed(), { sign: true }), qty(x.computedClosing), qty(x.onchainClosing), { t: qty(x.difference, { sign: true }), color: toNum(x.difference) === 0 ? C.pos : C.neg }])}
        />

        {r.staking.length > 0 && (
          <>
            <Text style={s.h2} minPresenceAhead={60}>{`Staking and savings tokens (${r.staking.length})`}</Text>
            <Text style={s.sub}>
              {ascii(
                `Read at both blocks with the conversion rate. Rebase only with share evidence (stETH, eETH); for the other tokens the quantity stays fixed and the underlying per token moves (rate change).${m.scope === "core" ? " Not counted in totals with the core scope." : ""}`,
              )}
            </Text>
            <Table
              cols={[{ h: "Token", w: 9 }, { h: "Start qty", w: 9, r: true }, { h: "Transfers", w: 8, r: true }, { h: "Conversions", w: 8, r: true }, { h: "Rebase", w: 10, r: true }, { h: "End qty", w: 9, r: true }, { h: "Rate start / end", w: 15, r: true }, { h: "Rate change", w: 12, r: true }, { h: "End value", w: 8, r: true }, { h: "Valuation", w: 12 }]}
              rows={r.staking.map((x) => [
                asset(x.asset, x.symbol),
                qty(x.opening.qty),
                qty(x.transferQty, { sign: true }),
                qty(x.conversionQty, { sign: true }),
                toNum(x.unexplainedQty) !== 0
                  ? { t: `Unreconciled ${qty(x.unexplainedQty, { sign: true })}`, color: C.neg }
                  : `${qty(x.rebaseQty, { sign: true })}${x.rebaseEvidence === "shares_unchanged" ? " (shares unchanged)" : x.rebaseEvidence === "share_rate" ? " (share rate)" : ""}`,
                qty(x.closing.qty),
                `${x.opening.conversionRate ? qty(x.opening.conversionRate) : "n/a"} / ${x.closing.conversionRate ? qty(x.closing.conversionRate) : "n/a"} ${x.underlyingSymbol}`,
                x.kind === "shares" ? "-" : x.rateChangeUnderlying === null ? "n/a" : `${qty(x.rateChangeUnderlying, { sign: true })} ${x.underlyingSymbol}`,
                fmtUsd(x.closing.usd),
                x.closing.valuationMethod ? { t: VALUATION_LABEL[x.closing.valuationMethod], color: x.closing.valuationMethod === "conversion_estimate" ? C.warnText : C.ink } : "n/a",
              ])}
            />
          </>
        )}
        {r.conversions.length > 0 && (
          <>
            <Text style={s.h2} minPresenceAhead={60}>{`Conversions (${r.conversions.length})`}</Text>
            <Text style={s.sub}>Matched against the verified token contracts. The FIFO lots move to the new token with their dates; no swap result is posted.</Text>
            <Table
              cols={[{ h: "Date (UTC)", w: 11 }, { h: "Tx", w: 10 }, { h: "From", w: 17 }, { h: "To", w: 17 }, { h: "Rate", w: 9, r: true }, { h: "Value", w: 10, r: true }, { h: "Basis carried", w: 10, r: true }, { h: "Booking", w: 16 }]}
              rows={r.conversions.map((x) => [fmtDate(x.ts), tx(x.hash), `-${fmtQty(x.fromQty)} ${x.fromSymbol}`, `+${fmtQty(x.toQty)} ${x.toSymbol}`, fmtQty(x.rate), fmtUsd(x.valueUsd), x.basisUsd ? fmtUsd(x.basisUsd) : "-", BOOKING_LABEL[x.booking]])}
            />
          </>
        )}

        {(posRows.length > 0 || r.liabilities.length > 0 || checked.some((c) => c.status !== "skipped")) && (
          <>
            <Text style={s.h2} minPresenceAhead={60}>{`DeFi positions (${posRows.length})`}</Text>
            <Text style={s.sub}>
              {ascii(
                `Aave V3, ERC-4626 vaults (incl. MetaMorpho and Morpho Vault V2), Morpho Blue and Uniswap v3, read on-chain at both blocks. The receipt is the position; its underlying is not counted again.${m.scope === "core" ? " Not counted in totals with the core scope." : ""} Checked: ${checked.map((c) => `${c.label} ${c.status}`).join(", ")}.`,
              )}
            </Text>
            {posRows.length > 0 && (
              <Table
                cols={[{ h: "Position", w: 15 }, { h: "Protocol", w: 13 }, { h: "Status", w: 9 }, { h: "Start qty", w: 9, r: true }, { h: "Moved", w: 9, r: true }, { h: "Interest / fees", w: 15, r: true }, { h: "Rebalance", w: 8, r: true }, { h: "End qty", w: 9, r: true }, { h: "End value", w: 8, r: true }, { h: "Valuation", w: 9 }]}
                rows={posRows.map((p) => {
                  const isInterest = toNum(p.interestQty) !== 0;
                  const inc = isInterest ? p.interestQty : p.feesQty;
                  const incUsd = isInterest ? p.interestUsd : p.feesUsd;
                  const lab = isInterest ? "interest" : toNum(p.feesQty) !== 0 ? "fees" : "";
                  return [
                    asset(p.underlying, p.symbol),
                    p.protocol,
                    { t: POSITION_STATUS_LABEL[p.closing.status], color: p.closing.status === "unsupported_custody" || p.closing.status === "read_failed" ? C.warnText : C.ink },
                    qty(p.opening.qty),
                    qty(p.flowQty, { sign: true }),
                    lab ? `${qty(inc, { sign: true })} ${lab} (${fmtUsd(incUsd, { sign: true })})` : qty(inc, { sign: true }),
                    qty(p.rebalanceQty, { sign: true }),
                    toNum(p.unexplainedQty) !== 0 ? { t: `${qty(p.closing.qty)} (unreconciled ${qty(p.unexplainedQty, { sign: true })})`, color: C.neg } : qty(p.closing.qty),
                    fmtUsd(p.closing.usd),
                    p.closing.valuationMethod ? { t: VALUATION_LABEL[p.closing.valuationMethod], color: p.closing.valuationMethod === "conversion_estimate" ? C.warnText : C.ink } : "n/a",
                  ];
                })}
              />
            )}
            {posRows.some((p) => toNum(p.interestQty) !== 0 || toNum(p.feesQty) !== 0) && (
              <Text style={[s.sub, { marginTop: 4 }]}>{ascii(`Interest: ${INTEREST_LABEL.aave_supply}; ${INTEREST_LABEL.morpho_supply}. Fees: ${INTEREST_LABEL.fees}. Uncollected fees are shown in positions.csv and not counted.`)}</Text>
            )}
          </>
        )}
        {r.liabilities.length > 0 && (
          <>
            <Text style={s.h2} minPresenceAhead={60}>{`${LIABILITIES_LABEL} (${r.liabilities.length})`}</Text>
            <Text style={s.sub}>{ascii(`Debt in underlying units, valued at the underlying quote. Borrowed funds are not inflows and repayments are not outflows: they change the liability.${m.scope === "core" ? " Not counted with the core scope." : ""}`)}</Text>
            <Table
              cols={[{ h: "Liability", w: 14 }, { h: "Protocol", w: 11 }, { h: "Start", w: 9, r: true }, { h: "Borrowed", w: 9, r: true }, { h: "Repaid", w: 9, r: true }, { h: "Interest", w: 9, r: true }, { h: "End", w: 9, r: true }, { h: "Start value", w: 10, r: true }, { h: "End value", w: 10, r: true }, { h: "Effect on net value", w: 10, r: true }]}
              rows={r.liabilities.map((x) => [
                asset(x.underlying, x.symbol),
                x.protocol,
                qty(x.openingQty),
                qty(x.borrowedQty),
                qty(x.repaidQty),
                qty(x.interestQty),
                toNum(x.unlinkedQty) !== 0 || toNum(x.unexplainedQty) !== 0 ? { t: `${qty(x.closingQty)} (open question)`, color: C.neg } : qty(x.closingQty),
                fmtUsd(x.openingUsd),
                fmtUsd(x.closingUsd),
                // A debt that loses value raises the net value: same sign as the bridge line.
                signed(new D(x.priceChangeUsd).neg().toFixed()),
              ])}
            />
          </>
        )}

        <Text style={s.h2} minPresenceAhead={60}>{`Swaps (${r.swaps.length})`}</Text>
        <Text style={s.sub}>Swap result = value received minus the FIFO cost of what was sold. Period basis means the opening balance at the start-date price.</Text>
        {r.swaps.length === 0 ? (
          <Text>No swaps in this period.</Text>
        ) : (
          <Table
            cols={[{ h: "Date (UTC)", w: 10 }, { h: "Tx", w: 9 }, { h: "Venue", w: 11 }, { h: "Sold", w: 12 }, { h: "Bought", w: 12 }, { h: "Value", w: 8, r: true }, { h: "Cost basis", w: 8, r: true }, { h: "Result", w: 16 }, { h: "Basis", w: 14 }]}
            rows={r.swaps.map((x) => [
              fmtDate(x.ts),
              tx(x.hash),
              x.venue,
              x.sold.map((l) => `${fmtQty(l.qty)} ${l.symbol}`).join(" + "),
              x.bought.map((l) => `${fmtQty(l.qty)} ${l.symbol}`).join(" + "),
              fmtUsd(x.valueUsd),
              x.costBasisUsd ? fmtUsd(x.costBasisUsd) : "-",
              x.realizedUsd ? { ...signed(x.realizedUsd), t: `${x.resultLabel}: ${fmtUsd(x.realizedUsd, { sign: true })}` } : "-",
              x.basisNotes.join(". ") || "-",
            ])}
          />
        )}

        <Text style={s.h2} minPresenceAhead={60}>{`External flows (${r.transfers.length})`}</Text>
        <Text style={s.sub}>Kept out of the period value change. Inflows are labeled by evidence; outflows show FIFO cost and the price change since.</Text>
        {r.transfers.length === 0 ? (
          <Text>No external flows in this period.</Text>
        ) : (
          <Table
            cols={[{ h: "Date (UTC)", w: 10 }, { h: "Tx", w: 9 }, { h: "Type", w: 17 }, { h: "Asset", w: 7 }, { h: "Qty", w: 10, r: true }, { h: "Value", w: 10, r: true }, { h: "Counterparty", w: 15 }, { h: "FIFO cost", w: 11, r: true }, { h: "Price change", w: 11, r: true }]}
            rows={r.transfers.map((t) => [fmtDate(t.ts), tx(t.hash), { t: t.categoryLabel, color: C.flow }, asset(t.asset, t.symbol), `${t.direction === "in" ? "+" : "-"}${fmtQty(t.qty)}`, fmtUsd(t.usd), `${shortAddr(t.counterparty)}${t.counterpartyType === "eoa" ? " (EOA)" : t.counterpartyType === "contract" ? " (contract)" : ""}`, t.basisUsd ? fmtUsd(t.basisUsd) : "-", t.holdingResultUsd ? signed(t.holdingResultUsd) : "-"])}
          />
        )}

        <View wrap={false}>
          <Text style={s.h2}>Gas and fees</Text>
          <Text style={s.sub}>Per-transaction fees with gas used and effective gas price are in fees.csv.</Text>
          <Table
            cols={[{ h: "Activity", w: 40 }, { h: "Transactions", w: 20, r: true }, { h: "ETH", w: 20, r: true }, { h: "USD", w: 20, r: true }]}
            rows={[...r.gas.byCategory.map((g) => [g.label, String(g.txCount), fmtQty(g.eth), fmtUsd(g.usd)]), ["Total", String(r.gas.byCategory.reduce((a, g) => a + g.txCount, 0)), fmtQty(r.gas.totalEth), fmtUsd(r.gas.totalUsd)]]}
            totalLast
          />
        </View>
        <Footer r={r} />
      </Page>

      <Page size="A4" orientation="landscape" style={s.page}>
        <Text style={s.h1}>Appendix</Text>
        <Text style={s.h2}>Inactive core assets</Text>
        <Text style={s.sub}>{inactive.length === 0 ? "None: every core asset was held or moved." : ascii(`No balance at either boundary and no movement: ${inactive.map((b) => b.symbol).join(", ")}.`)}</Text>

        <Text style={s.h2}>Exposures</Text>
        <Table
          cols={[{ h: "Exposure", w: 28 }, { h: "Start qty", w: 12, r: true }, { h: "Start value", w: 12, r: true }, { h: "End qty", w: 12, r: true }, { h: "End value", w: 12, r: true }, { h: "Change qty", w: 12, r: true }, { h: "Change value", w: 12, r: true }]}
          rows={r.exposures.map((e) => [e.label, fmtQty(e.openingQty), fmtUsd(e.openingUsd), fmtQty(e.closingQty), fmtUsd(e.closingUsd), fmtQty(e.deltaQty, { sign: true }), signed(e.deltaUsd)])}
        />

        {r.otherTokens.length > 0 && (
          <>
            <Text style={s.h2}>Other priced tokens</Text>
            <Table
              cols={[{ h: "Token", w: 20 }, { h: "Start qty", w: 14, r: true }, { h: "Start value", w: 14, r: true }, { h: "End qty", w: 14, r: true }, { h: "End value", w: 14, r: true }, { h: "Movements", w: 10, r: true }, { h: "In totals", w: 14 }]}
              rows={r.otherTokens.map((t) => [t.symbol, fmtQty(t.openingQty), fmtUsd(t.openingUsd), fmtQty(t.closingQty), fmtUsd(t.closingUsd), String(t.movements), t.inScope ? "yes" : "no (out of scope)"])}
            />
          </>
        )}
        {r.unpricedTokens.length > 0 && (
          <>
            <Text style={s.h2} minPresenceAhead={60}>{`Excluded tokens (${r.unpricedTokens.length})`}</Text>
            <Text style={s.sub}>
              {ascii(
                `Not counted in totals. Quantities are summed from transfers, not read on-chain; n/a when the full history was not loaded or the transfers are spoofed.${excluded.idleSpam > 0 ? ` ${excluded.idleSpam} spam or unlisted token(s) with no activity in the period are only in unpriced_tokens.csv.` : ""}`,
              )}
            </Text>
            {excluded.shown.length > 0 && (
              <Table
                cols={[{ h: "Token", w: 22 }, { h: "Reason", w: 34 }, { h: "Start qty", w: 16, r: true }, { h: "End qty", w: 16, r: true }, { h: "Movements", w: 12, r: true }]}
                rows={excluded.shown.slice(0, 40).map((t) => [t.symbol, EXCLUSION_LABEL[t.exclusionReason], fmtQty(t.openingQty), fmtQty(t.closingQty), String(t.movements)])}
              />
            )}
            {excluded.shown.length > 40 && <Text style={s.sub}>{`And ${excluded.shown.length - 40} more (see unpriced_tokens.csv).`}</Text>}
          </>
        )}

        <Text style={s.h2} minPresenceAhead={60}>Data coverage checks</Text>
        <Table
          cols={[{ h: "Check", w: 30 }, { h: "Status", w: 14 }, { h: "Detail", w: 56 }]}
          rows={r.coverage.map((c) => [c.label, { t: c.status, color: c.status === "complete" ? C.pos : C.warnText }, c.detail])}
        />

        <Text style={s.h2} minPresenceAhead={60}>{`Ledger (${ledger.length} movements)`}</Text>
        <Text style={s.sub}>
          {ledger.length > MAX_LEDGER_ROWS ? `First ${MAX_LEDGER_ROWS} rows shown. ledger.csv contains every row with its event id.` : "Every balance movement in scope, including gas. ledger.csv adds event ids and price times."}
        </Text>
        <Table
          cols={[{ h: "Date (UTC)", w: 11 }, { h: "Tx", w: 10 }, { h: "Category", w: 18 }, { h: "Asset", w: 8 }, { h: "Qty", w: 13, r: true }, { h: "Price", w: 11, r: true }, { h: "Value", w: 12, r: true }, { h: "Counterparty", w: 17 }]}
          rows={ledger.slice(0, MAX_LEDGER_ROWS).map((l) => [fmtDate(l.ts), tx(l.hash), l.categoryLabel, asset(l.asset, l.symbol), fmtQty(l.qty, { sign: true }), l.priceUsd ? fmtUsd(l.priceUsd) : "n/a", fmtUsd(l.usd), shortAddr(l.counterparty)])}
        />

        <Text style={s.h2} minPresenceAhead={60}>Methodology</Text>
        {m.method.map((line) => (
          <Text key={line} style={{ marginBottom: 2 }}>
            {ascii(`- ${line}`)}
          </Text>
        ))}
        <Text style={s.h2}>Data sources</Text>
        {m.sources.map((line) => (
          <Text key={line} style={{ marginBottom: 2 }}>
            {ascii(`- ${line}`)}
          </Text>
        ))}
        <Footer r={r} />
      </Page>
    </Document>
  );
}

/** "staking rewards $1.00, unresolved $2.00" (only the parts that are not zero). */
function inflowBreakdown(r: Report): string {
  const sm = r.summary;
  const parts = [
    ["transfers", sm.transfersInUsd],
    ["likely staking rewards", sm.stakingRewardsUsd],
    ["returned principal", sm.stakingPrincipalUsd],
    ["unresolved", sm.unresolvedInflowsUsd],
    ["likely yield (rebase)", sm.rebaseUsd],
  ].filter(([, v]) => toNum(v) !== 0);
  return parts.length === 0 ? "no inflows" : parts.map(([k, v]) => `${k} ${fmtUsd(v)}`).join(", ");
}

/** Browser only: draws each core logo (PNG or SVG) onto a canvas and returns PNG data URIs. */
async function loadIcons(size = 64): Promise<PdfIcons> {
  const entries = await Promise.all(
    CORE_ASSETS.filter((a) => a.icon).map(async (a): Promise<[string, string] | null> => {
      try {
        let src = a.icon!;
        if (src.endsWith(".svg")) {
          // SVGs without width/height have no intrinsic size in some browsers: set one.
          const text = (await (await fetch(src)).text()).replace("<svg ", `<svg width="${size}" height="${size}" `);
          src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
        }
        const img = new window.Image();
        img.src = src;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        canvas.getContext("2d")!.drawImage(img, 0, 0, size, size);
        return [a.key, canvas.toDataURL("image/png")];
      } catch {
        return null; // a missing logo only drops the logo, never the PDF
      }
    }),
  );
  return Object.fromEntries(entries.filter((e) => e !== null));
}

export async function downloadPdf(r: Report) {
  const blob = await pdf(<ReportPdf r={r} icons={await loadIcons()} />).toBlob();
  saveBlob(blob, `${fileBase(r)}.pdf`);
}
