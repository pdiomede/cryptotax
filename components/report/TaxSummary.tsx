"use client";

import { Fragment, type ReactNode } from "react";
import { fmtEur, fmtPct, fmtUsd, toNum } from "@/lib/format";
import { COST_METHOD_LABEL } from "@/lib/labels";
import { basisQualityRows, cashOutRows, sumMoney, taxSections, type TaxRowStyle } from "@/lib/taxRows";
import type { Money, Report } from "@/lib/types";
import { Section, TableWrap, minus } from "./ui";

/**
 * A scroll container clips the CSS tooltips (overflow-x forces overflow-y), so the tax
 * tables only scroll sideways when many year columns need it.
 */
function Wide({ scroll, children }: { scroll: boolean; children: ReactNode }) {
  return scroll ? <TableWrap>{children}</TableWrap> : <div>{children}</div>;
}

/** An amount in USD or EUR; with `sign`, explicit + or minus in green or red, zero neutral. */
function Amt({ v, cur, sign }: { v: string | null; cur: "usd" | "eur"; sign?: boolean }) {
  if (v === null) return <span className="num text-ink-2">n/a</span>;
  const n = toNum(v);
  const cls = sign && n !== 0 ? (n > 0 ? "pos" : "neg") : "";
  const text = cur === "usd" ? fmtUsd(v, { sign }) : fmtEur(v, { sign });
  return <span className={`num ${cls}`}>{minus(text)}</span>;
}

/** Label with a CSS tooltip, reachable by keyboard. */
function Tip({ children, tip, start = true }: { children: ReactNode; tip: string; start?: boolean }) {
  if (!tip) return <>{children}</>;
  return (
    <span className="has-tip" tabIndex={0}>
      {children}
      <span className={`tooltip ${start ? "tip-start" : ""}`}>{tip}</span>
    </span>
  );
}

function Tile({ label, tip, money, sign, sub }: { label: string; tip: string; money: Money; sign?: boolean; sub?: ReactNode }) {
  const n = toNum(money.usd);
  return (
    <div className="rounded-lg border border-line bg-surface-2 px-4 py-3">
      <div className="text-xs text-ink-2">
        <Tip tip={tip}>{label}</Tip>
      </div>
      <div className={`num mt-1 text-xl font-semibold ${sign && n !== 0 ? (n > 0 ? "pos" : "neg") : ""}`}>{minus(fmtUsd(money.usd, { sign }))}</div>
      <div className="mt-0.5 text-[11px] leading-snug text-ink-2">
        {money.eur !== null && <span className="num">{minus(fmtEur(money.eur, { sign }))}</span>}
        {sub && (
          <>
            {money.eur !== null ? ", " : ""}
            {sub}
          </>
        )}
      </div>
    </div>
  );
}

const rowClass = (style: TaxRowStyle) => (style === "total" ? "total" : "");
const labelClass = (style: TaxRowStyle) => (style === "sub" ? "pl-7 text-ink-2" : "");

export function TaxSummary({ report, actions }: { report: Report; actions: ReactNode }) {
  const t = report.tax;
  const fx = report.meta.fx !== null;
  const sections = taxSections(t, fx);
  const multi = t.years.length > 1;
  const cols = t.years.length * (fx ? 2 : 1) + 1;
  const cutoff = report.meta.endDate;

  const realized = sumMoney(t.years.map((y) => y.realized.net));
  const income = sumMoney(t.years.map((y) => y.incomeTotal));
  const toClassify = sumMoney(t.years.map((y) => y.toClassify));

  return (
    <Section
      id="tax"
      title="Tax summary"
      subtitle={
        <>
          Figures for a tax consultant, per calendar year (UTC), in USD and in EUR at the ECB reference rate of each day. Not tax advice: no country rule is applied, so each line can be included or excluded. Cost basis: {COST_METHOD_LABEL[t.method]},{" "}
          {t.basisFrom === "history" ? "from the full wallet history" : "start-date prices for coins held at the start"}.
        </>
      }
      actions={actions}
    >
      <div className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-2 sm:px-5 lg:grid-cols-4">
        <Tile label="Realized result on swaps" tip="Swap results in the period: value received minus the cost of the coins sold." money={realized} sign />
        <Tile
          label="Income received"
          tip="Staking rewards, interest, liquidity pool fees and rebases, valued when received."
          money={income}
          sub={toNum(toClassify.usd) !== 0 ? `plus ${fmtUsd(toClassify.usd)} to classify` : undefined}
        />
        <Tile label="Unrealized at cutoff" tip={`Value of the coins still held at the ${cutoff} prices minus their cost basis.`} money={t.cashOut.unrealized} sign sub={`at ${cutoff} prices`} />
        <Tile
          label="If you cash out at cutoff"
          tip="Capital result if everything were sold at the cutoff prices: realized in the period plus unrealized. Income is on top."
          money={t.cashOut.realizedPlusUnrealized}
          sign
          sub="capital result, income on top"
        />
      </div>

      {multi && (
        <p className="px-4 pb-2 text-xs text-ink-2 sm:px-5">
          {t.years.map((y) => `${y.year}: ${y.from} to ${y.to}`).join(", ")}
        </p>
      )}
      <Wide scroll={t.years.length > 2}>
        <table className="data">
          <thead>
            <tr>
              <th>Figure</th>
              {t.years.map((y) => (
                <Fragment key={y.year}>
                  <th className="r">{multi ? `${y.year} USD` : "USD"}</th>
                  {fx && <th className="r">{multi ? `${y.year} EUR` : "EUR"}</th>}
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {sections.map((s) => (
              <Fragment key={s.key}>
                <tr className="group">
                  <td colSpan={cols}>
                    <Tip tip={s.tip}>{s.title}</Tip>
                  </td>
                </tr>
                {s.rows.map((r) => {
                  const count = r.values.reduce((a, v) => a + (v.count ?? 0), 0);
                  return (
                    <tr key={r.key} className={rowClass(r.style)}>
                      <td className={labelClass(r.style)}>
                        <Tip tip={r.tip}>{r.label}</Tip>
                        {count > 0 && <span className="ml-1.5 text-[11px] text-ink-2">({count})</span>}
                      </td>
                      {r.values.map((v, i) => (
                        <Fragment key={i}>
                          <td className="r">
                            <Amt v={v.money.usd} cur="usd" sign={r.signed} />
                          </td>
                          {fx && (
                            <td className="r">
                              <Amt v={v.money.eur} cur="eur" sign={r.signed} />
                            </td>
                          )}
                        </Fragment>
                      ))}
                    </tr>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </Wide>

      <div className="grid gap-0 border-t border-line lg:grid-cols-2">
        <div className="lg:border-r lg:border-line">
          <h3 className="px-4 pt-3 pb-2 text-[13px] font-semibold sm:px-5">
            <Tip tip="What a full sale of everything in scope at the cutoff prices would realize, before fees.">If everything were sold at the {cutoff} prices</Tip>
          </h3>
          <table className="data">
              <tbody>
                {cashOutRows(t).map((r) => (
                  <tr key={r.key} className={rowClass(r.style)}>
                    <td className={labelClass(r.style)}>
                      <Tip tip={r.tip}>{r.label}</Tip>
                    </td>
                    <td className="r">
                      <Amt v={r.money.usd} cur="usd" sign={r.signed} />
                    </td>
                    {fx && (
                      <td className="r">
                        <Amt v={r.money.eur} cur="eur" sign={r.signed} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
        </div>
        <div className="border-t border-line lg:border-t-0">
          <h3 className="px-4 pt-3 pb-2 text-[13px] font-semibold sm:px-5">
            <Tip tip="Share of the value disposed in the period (swaps, transfers out, gas, repays) by where the cost basis of the coins came from. The more from the wallet history, the more reliable the gains.">Where the cost basis came from</Tip>
          </h3>
          {t.basisQuality.length === 0 ? (
            <p className="px-4 pb-3 text-xs text-ink-2 sm:px-5">Nothing was disposed in the period.</p>
          ) : (
            <table className="data">
                <tbody>
                  {basisQualityRows(t).map((b) => (
                    <tr key={b.key}>
                      <td>
                        <Tip tip={b.tip}>{b.label}</Tip>
                      </td>
                      <td className="r num">{fmtPct(b.share)}</td>
                      <td className="r">
                        <Amt v={b.money.usd} cur="usd" />
                      </td>
                      {fx && (
                        <td className="r">
                          <Amt v={b.money.eur} cur="eur" />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
          )}
        </div>
      </div>

      <ul className="flex list-disc flex-col gap-1 border-t border-line py-3 pr-4 pl-8 text-xs text-ink-2 sm:pr-5 sm:pl-9">
        {t.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
        {t.rateChanges.usd === null && (
          <li>The value change of wrapped staking and savings tokens through their conversion rate is n/a: a conversion rate or a price is missing.</li>
        )}
        {toNum(t.rateChanges.usd) !== 0 && (
          <li>
            Wrapped staking and savings tokens (wstETH, sUSDS and similar) changed in value by {minus(fmtUsd(t.rateChanges.usd, { sign: true }))}
            {t.rateChanges.eur !== null && <> ({minus(fmtEur(t.rateChanges.eur, { sign: true }))})</>} through their conversion rate, without new units: this is part of the unrealized result, not income received.
          </li>
        )}
      </ul>
    </Section>
  );
}
