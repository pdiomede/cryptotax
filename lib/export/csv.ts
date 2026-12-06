import { CHAIN_ID, CORE_LABEL, CORE_SYMBOLS_TEXT, assetIdOf } from "@/lib/config/tokens";
import { fmtDateIso } from "@/lib/format";
import { D } from "@/lib/decimal";
import { COST_METHOD_LABEL, DISPOSAL_KIND_LABEL, ESTIMATE_LABEL, INCOME_KIND_LABEL, PRICE_SOURCE } from "@/lib/labels";
import { basisQualityRows, cashOutRows, sumMoney, taxSections } from "@/lib/taxRows";
import { classificationStatus, coverageStatus, quantityStatus } from "@/lib/status";
import type { Report } from "@/lib/types";

type Cell = string | number | boolean | null | undefined;

export interface CsvTable {
  id: string;
  title: string;
  /** Short machine-friendly role of the file, also listed in manifest.json. */
  role: string;
  headers: string[];
  rows: Cell[][];
}

export type TableId =
  | "summary"
  | "balances"
  | "exposures"
  | "rollforward"
  | "value_bridge"
  | "swaps"
  | "transfers"
  | "review_items"
  | "gas"
  | "fees"
  | "failed_txs"
  | "other_tokens"
  | "unpriced_tokens"
  | "staking"
  | "conversions"
  | "positions"
  | "liabilities"
  | "ledger"
  | "tax_summary"
  | "disposals"
  | "income"
  | "lots"
  | "fx_rates";

const legsText = (legs: { qty: string; symbol: string }[]) => legs.map((l) => `${l.qty} ${l.symbol}`).join(" + ");
const iso = (ts: number | null) => (ts === null ? "" : fmtDateIso(ts));
const yesNo = (b: boolean) => (b ? "yes" : "no");
const neg = (v: string | null) => (v === null ? null : v === "0" ? "0" : v.startsWith("-") ? v.slice(1) : `-${v}`);
/** Distinct valuation methods of a staking row at its two boundaries (an opening estimate can meet a closing quote). */
const stakingMethods = (x: Report["staking"][number]) => [...new Set([x.opening.valuationMethod, x.closing.valuationMethod].filter((m): m is NonNullable<typeof m> => !!m))];

/** Token contract address; empty for native ETH and for position keys (morpho:..., univ3:...). */
const tokenAddress = (asset: string) => (/^0x[0-9a-f]{40}$/.test(asset) ? asset : "");

/** CAIP-19 id by asset key: positions and liabilities carry their own (vault, market or NFT), every other key is a token. */
export function assetIdsOf(r: Report): (asset: string) => string {
  const ids = new Map<string, string>([...r.positions, ...r.liabilities, ...r.lots].map((x) => [x.asset, x.assetId]));
  return (asset) => ids.get(asset) ?? assetIdOf(asset);
}
/** a - b at full precision. */
const minus = (a: string, b: string) => new D(a).sub(new D(b)).toFixed();

/**
 * Every report table, one grain per file, with full-precision values. Every file
 * except the summary starts with the report_id column, so rows from different
 * snapshots can never be mixed up. Signed columns: positive means into the wallet.
 */
export function csvTables(r: Report): Record<TableId, CsvTable> {
  const s = r.summary;
  const m = r.meta;
  const id = m.reportId;
  const withId = (rows: Cell[][]) => rows.map((row) => [id, ...row]);
  const assetId = assetIdsOf(r);
  const tax = r.tax;
  const fx = m.fx !== null;
  const realizedNet = sumMoney(tax.years.map((y) => y.realized.net));
  const incomeTotal = sumMoney(tax.years.map((y) => y.incomeTotal));
  const movementTypes = (asset: string) => [...new Set(r.ledger.filter((l) => l.asset === asset).map((l) => l.movementType))].join(" | ");
  return {
    summary: {
      id: "summary",
      title: "Summary",
      role: "totals_and_statuses",
      headers: ["field", "value"],
      rows: [
        ["report_id", id],
        ["schema_version", m.schemaVersion],
        ["app_version", m.version],
        ["generated_at", m.generatedAt],
        ["wallet", m.wallet],
        ["ens", m.ensName ?? ""],
        ["chain", m.chain],
        ["chain_id", CHAIN_ID],
        ["currency", m.currency],
        ["scope", m.scope === "core" ? `${CORE_LABEL} (${CORE_SYMBOLS_TEXT})` : "All priced tokens"],
        ["start_date_utc", m.startDate],
        ["end_date_utc", m.endDate],
        ["requested_end_utc", iso(m.requestedEndTs)],
        ["effective_cutoff_utc", iso(m.endTs)],
        ["partial_period", yesNo(m.partial)],
        ["start_block", m.startBlock],
        ["start_block_hash", m.startBlockHash ?? ""],
        ["end_block", m.endBlock],
        ["end_block_hash", m.endBlockHash ?? ""],
        ["quantities_status", quantityStatus(r)],
        ["classification_status", classificationStatus(r)],
        ["data_coverage", coverageStatus(r).level],
        ["tracked_assets_opening_usd", s.openingUsd],
        ["tracked_assets_cutoff_usd", s.closingUsd],
        ["change_usd", s.changeUsd],
        ["transfers_in_usd", s.transfersInUsd],
        ["likely_staking_rewards_usd", s.stakingRewardsUsd],
        ["returned_staking_principal_usd", s.stakingPrincipalUsd],
        ["unresolved_inflows_usd", s.unresolvedInflowsUsd],
        ["inflows_usd", s.inflowsUsd],
        ["outflows_usd", s.outflowsUsd],
        ["scope_swaps_net_usd", s.scopeSwapsUsd],
        ["net_external_flows_usd", s.netExternalUsd],
        ["period_value_change_usd", s.periodChangeUsd],
        ["swap_results_usd", s.realizedUsd],
        ["unrealized_usd", s.unrealizedUsd],
        ["gas_usd", s.gasUsd],
        ["gas_eth", s.gasEth],
        ["likely_yield_rebase_usd", s.rebaseUsd],
        ["swap_count", s.swapCount],
        ["swap_volume_usd", s.swapVolumeUsd],
        ["tx_and_event_count", s.txCount],
        ["review_item_count", s.reviewCount],
        ["tracked_liabilities_opening_usd", s.liabilitiesOpeningUsd],
        ["tracked_liabilities_cutoff_usd", s.liabilitiesClosingUsd],
        ["net_value_opening_usd", s.netOpeningUsd],
        ["net_value_cutoff_usd", s.netClosingUsd],
        ["interest_income_usd", s.interestIncomeUsd],
        ["fees_income_usd", s.feesIncomeUsd],
        ["interest_expense_usd", s.interestExpenseUsd],
        ["position_count", s.positionCount],
        ["liability_count", s.liabilityCount],
        ["core_assets_opening_usd", r.balanceTotals.openingUsd],
        ["core_assets_closing_usd", r.balanceTotals.closingUsd],
        ["conversion_count", r.conversions.length],
        ["staking_token_count", r.staking.length],
        ["cost_method", COST_METHOD_LABEL[m.costMethod]],
        ["cost_basis_from", m.basisFrom === "history" ? "full wallet history" : "start-date prices"],
        ["fx_currency", m.fx?.currency ?? ""],
        ["fx_source", m.fx?.source ?? "unavailable"],
        ["realized_net_usd", realizedNet.usd],
        ["realized_net_eur", realizedNet.eur],
        ["income_total_usd", incomeTotal.usd],
        ["income_total_eur", incomeTotal.eur],
        ["unrealized_cutoff_usd", tax.cashOut.unrealized.usd],
        ["unrealized_cutoff_eur", tax.cashOut.unrealized.eur],
        ["cash_out_result_usd", tax.cashOut.realizedPlusUnrealized.usd],
        ["cash_out_result_eur", tax.cashOut.realizedPlusUnrealized.eur],
        ["disposal_row_count", r.disposals.length],
        ["income_row_count", r.income.length],
        ["lot_row_count", r.lots.length],
        ["fx_rate_days", r.fxRates.length],
      ],
    },
    balances: {
      id: "balances",
      title: "Balance breakdown",
      role: "per_asset",
      headers: [
        "report_id",
        "group",
        "asset",
        "token_address",
        "asset_id",
        "active",
        "counted_in_totals",
        "opening_qty",
        "opening_price_usd",
        "opening_usd",
        "closing_qty",
        "closing_price_usd",
        "closing_usd",
        "change_qty",
        "change_usd",
        "price_source",
        "movement_type",
        "valuation_method",
        "conversion_rate",
        "underlying_qty",
      ],
      rows: withId([
        ...r.balances.map((b) => [
          "core",
          b.symbol,
          tokenAddress(b.asset),
          assetId(b.asset),
          yesNo(b.active),
          "yes",
          b.openingQty,
          b.openingPrice,
          b.openingUsd,
          b.closingQty,
          b.closingPrice,
          b.closingUsd,
          b.deltaQty,
          b.deltaUsd,
          b.openingPrice || b.closingPrice ? PRICE_SOURCE : "",
          movementTypes(b.asset),
          b.closingPrice ? "market_quote" : "",
          "",
          "",
        ]),
        // Staking and savings tokens: facts at the cutoff (staking.csv has both blocks).
        ...r.staking.map((x) => [
          "staking_and_savings",
          x.symbol,
          tokenAddress(x.asset),
          assetId(x.asset),
          "yes",
          yesNo(x.inScope),
          x.opening.qty,
          x.opening.priceUsd,
          x.opening.usd,
          x.closing.qty,
          x.closing.priceUsd,
          x.closing.usd,
          minus(x.closing.qty, x.opening.qty),
          x.valueChangeUsd,
          stakingMethods(x).map((m) => (m === "conversion_estimate" ? ESTIMATE_LABEL : PRICE_SOURCE)).join(" | "),
          x.movementTypes.join(" | "),
          stakingMethods(x).join(" | "),
          // Per token, so underlying_qty = closing_qty x conversion_rate (staking.csv has the stETH and eETH share rate).
          x.kind === "shares" ? (x.closing.underlyingQty === null ? null : "1") : x.closing.conversionRate,
          x.closing.underlyingQty,
        ]),
      ]),
    },
    exposures: {
      id: "exposures",
      title: "Exposures",
      role: "per_exposure_group",
      headers: ["report_id", "exposure", "opening_qty", "opening_usd", "closing_qty", "closing_usd", "change_qty", "change_usd"],
      rows: withId(r.exposures.map((e) => [e.label, e.openingQty, e.openingUsd, e.closingQty, e.closingUsd, e.deltaQty, e.deltaUsd])),
    },
    rollforward: {
      id: "rollforward",
      title: "Balance roll-forward",
      role: "per_asset_reconciliation",
      headers: ["report_id", "asset", "token_address", "asset_id", "opening", "transfers_in", "transfers_out", "contract_in", "contract_out", "swap_buys", "swap_sells", "wrap_convert", "gas", "rebase", "income", "borrow_net", "rebalance", "computed_closing", "onchain_closing", "difference", "difference_usd"],
      rows: withId(r.rollforward.map((x) => [x.symbol, tokenAddress(x.asset), assetId(x.asset), x.opening, x.transfersIn, x.transfersOut, x.contractIn, x.contractOut, x.swapIn, x.swapOut, x.wrapNet, x.gas, x.rebase, x.income, x.borrowNet, x.rebalance, x.computedClosing, x.onchainClosing, x.difference, x.differenceUsd])),
    },
    value_bridge: {
      id: "value_bridge",
      title: "Value bridge",
      role: "per_bridge_line",
      headers: ["report_id", "line_key", "line", "usd", "type", "note"],
      rows: withId(r.bridge.map((b) => [b.key, b.label, b.usd, b.kind, b.note ?? ""])),
    },
    swaps: {
      id: "swaps",
      title: "Swaps",
      role: "per_swap",
      headers: ["report_id", "date_utc", "tx_hash", "venue", "sold", "bought", "value_usd", "effective_price", "cost_basis_usd", "swap_result_usd", "result_label", "basis_source", "basis_notes", "gas_eth", "gas_usd", "event_ids", "gas_event_id", "flags"],
      rows: withId(
        r.swaps.map((x) => [fmtDateIso(x.ts), x.hash, x.venue, legsText(x.sold), legsText(x.bought), x.valueUsd, x.priceText, x.costBasisUsd, x.realizedUsd, x.resultLabel, x.basisSource, x.basisNotes.join(" | "), x.gasEth, x.gasUsd, x.eventIds.join(" | "), x.gasEventId, x.flags.join(" | ")]),
      ),
    },
    transfers: {
      id: "transfers",
      title: "External flows",
      role: "per_external_flow",
      headers: ["report_id", "event_id", "date_utc", "tx_hash", "direction", "category", "category_label", "evidence", "asset", "token_address", "asset_id", "qty", "qty_signed", "price_usd", "usd", "usd_signed", "counterparty", "counterparty_type", "cost_basis_usd", "price_change_since_cost_usd", "basis_source", "classification_status", "flags"],
      rows: withId(
        r.transfers.map((x) => [
          x.eventId,
          fmtDateIso(x.ts),
          x.hash,
          x.direction,
          x.category,
          x.categoryLabel,
          x.evidence,
          x.symbol,
          tokenAddress(x.asset),
          assetId(x.asset),
          x.qty,
          x.direction === "in" ? x.qty : neg(x.qty),
          x.priceUsd,
          x.usd,
          x.direction === "in" ? x.usd : neg(x.usd),
          x.counterparty,
          x.counterpartyType,
          x.basisUsd,
          x.holdingResultUsd,
          x.basisSource,
          x.classificationStatus,
          x.flags.join(" | "),
        ]),
      ),
    },
    review_items: {
      id: "review_items",
      title: "Open questions",
      role: "per_open_question",
      headers: ["report_id", "date_utc", "tx_hash", "category", "category_label", "details", "usd", "question", "reason", "classification_status", "event_ids"],
      rows: withId(r.review.map((x) => [fmtDateIso(x.ts), x.hash, x.category, x.categoryLabel, x.details, x.usd, x.question, x.reason, x.classificationStatus, x.eventIds.join(" | ")])),
    },
    gas: {
      id: "gas",
      title: "Gas by activity",
      role: "per_gas_activity",
      headers: ["report_id", "activity", "transactions", "gas_eth", "gas_usd"],
      rows: withId(r.gas.byCategory.map((g) => [g.label, g.txCount, g.eth, g.usd])),
    },
    fees: {
      id: "fees",
      title: "Fees per transaction",
      role: "per_fee_paying_tx",
      headers: ["report_id", "event_id", "date_utc", "tx_hash", "category", "receipt_status", "gas_used", "effective_gas_price_wei", "fee_eth", "eth_price_usd", "price_source", "price_quote_ts_utc", "fee_usd", "basis_source"],
      rows: withId(
        r.fees.map((f) => [f.eventId, fmtDateIso(f.ts), f.hash, f.category, f.receiptStatus, f.gasUsed, f.effectiveGasPriceWei, f.feeEth, f.ethPriceUsd, f.ethPriceUsd ? PRICE_SOURCE : "", iso(f.priceQuoteTs), f.feeUsd, f.basisSource]),
      ),
    },
    failed_txs: {
      id: "failed_txs",
      title: "Failed transactions",
      role: "per_failed_tx",
      headers: ["report_id", "date_utc", "tx_hash", "to", "method", "gas_eth", "gas_usd"],
      rows: withId(r.gas.failed.map((f) => [fmtDateIso(f.ts), f.hash, f.to, f.method, f.gasEth, f.gasUsd])),
    },
    other_tokens: {
      id: "other_tokens",
      title: "Other priced tokens",
      role: "per_other_token",
      headers: ["report_id", "symbol", "name", "token_address", "asset_id", "opening_qty", "opening_usd", "closing_qty", "closing_usd", "movements", "counted_in_totals", "exclusion_reason"],
      rows: withId(r.otherTokens.map((t) => [t.symbol, t.name, t.asset, assetId(t.asset), t.openingQty, t.openingUsd, t.closingQty, t.closingUsd, t.movements, yesNo(t.inScope), t.inScope ? "none" : "out_of_scope"])),
    },
    unpriced_tokens: {
      id: "unpriced_tokens",
      title: "Unpriced and unsupported tokens (excluded)",
      role: "per_excluded_token",
      headers: ["report_id", "symbol", "name", "token_address", "asset_id", "opening_qty_from_transfers", "closing_qty_from_transfers", "movements", "exclusion_reason"],
      rows: withId(r.unpricedTokens.map((t) => [t.symbol, t.name, t.asset, assetId(t.asset), t.openingQty, t.closingQty, t.movements, t.exclusionReason])),
    },
    staking: {
      id: "staking",
      title: "Staking and savings tokens",
      role: "per_staking_token",
      headers: [
        "report_id",
        "asset",
        "token_address",
        "asset_id",
        "kind",
        "underlying",
        "underlying_asset_id",
        "rate_source",
        "counted_in_totals",
        ...(["opening", "closing"] as const).flatMap((b) => [`${b}_qty`, `${b}_shares`, `${b}_conversion_rate`, `${b}_underlying_qty`, `${b}_price_usd`, `${b}_usd`, `${b}_valuation_method`]),
        "transfer_qty",
        "conversion_qty",
        "rebase_qty",
        "rebase_evidence",
        "rate_change_underlying_qty",
        "rate_change_usd",
        "value_change_usd",
        "unexplained_qty",
        "movement_types",
      ],
      rows: withId(
        r.staking.map((x) => [
          x.symbol,
          tokenAddress(x.asset),
          assetId(x.asset),
          x.kind,
          x.underlyingSymbol,
          assetId(x.underlying),
          x.rateSource,
          yesNo(x.inScope),
          ...[x.opening, x.closing].flatMap((f) => [f.qty, f.shares, f.conversionRate, f.underlyingQty, f.priceUsd, f.usd, f.valuationMethod]),
          x.transferQty,
          x.conversionQty,
          x.rebaseQty,
          x.rebaseEvidence,
          x.rateChangeUnderlying,
          x.rateChangeUsd,
          x.valueChangeUsd,
          x.unexplainedQty,
          x.movementTypes.join(" | "),
        ]),
      ),
    },
    conversions: {
      id: "conversions",
      title: "Conversions",
      role: "per_conversion",
      headers: ["report_id", "date_utc", "tx_hash", "venue", "from_asset", "from_asset_id", "from_qty", "to_asset", "to_asset_id", "to_qty", "rate", "value_usd", "basis_carried_usd", "booking", "from_event_id", "to_event_id", "flags"],
      rows: withId(
        r.conversions.map((x) => [fmtDateIso(x.ts), x.hash, x.venue, x.fromSymbol, assetId(x.fromAsset), x.fromQty, x.toSymbol, assetId(x.toAsset), x.toQty, x.rate, x.valueUsd, x.basisUsd, x.booking, x.fromEventId, x.toEventId, x.flags.join(" | ")]),
      ),
    },
    positions: {
      id: "positions",
      title: "DeFi positions",
      role: "per_position_per_block",
      headers: [
        "report_id",
        "block_label",
        "block",
        "position_id",
        "protocol",
        "kind",
        "asset",
        "token_address",
        "asset_id",
        "underlying",
        "underlying_asset_id",
        "liability",
        "counted_in_totals",
        "totals_file",
        "status",
        "qty",
        "shares",
        "conversion_rate",
        "underlying_qty",
        "price_usd",
        "usd",
        "valuation_method",
        "collectible_qty",
        "collectible_source",
        "flow_qty",
        "interest_qty",
        "interest_usd",
        "interest_evidence",
        "fees_qty",
        "fees_usd",
        "rebalance_qty",
        "unexplained_qty",
      ],
      // Period columns (flow to unexplained) are filled on the closing row only, so sums never count them twice.
      rows: withId(
        r.positions.flatMap((p) =>
          (["opening", "closing"] as const).map((b) => {
            const f = p[b];
            const period = b === "closing";
            return [
              b,
              b === "opening" ? m.startBlock : m.endBlock,
              p.positionId,
              p.protocol,
              p.kind,
              p.symbol,
              /^0x[0-9a-f]{40}$/.test(p.asset) ? p.asset : "",
              p.assetId,
              p.underlyingSymbol,
              assetId(p.underlying),
              yesNo(p.liability),
              yesNo(p.inScope && !p.liability && p.kind !== "vault"),
              p.liability ? "liabilities.csv" : p.kind === "vault" ? "balances.csv" : "positions.csv",
              f.status,
              f.qty,
              f.shares,
              f.conversionRate,
              f.underlyingQty,
              f.priceUsd,
              f.usd,
              f.valuationMethod === "conversion_estimate" ? ESTIMATE_LABEL : (f.valuationMethod ?? ""),
              f.collectible,
              f.collectibleSource,
              period ? p.flowQty : "",
              period ? p.interestQty : "",
              period ? p.interestUsd : "",
              period ? p.interestEvidence : "",
              period ? p.feesQty : "",
              period ? p.feesUsd : "",
              period ? p.rebalanceQty : "",
              period ? p.unexplainedQty : "",
            ];
          }),
        ),
      ),
    },
    liabilities: {
      id: "liabilities",
      title: "Tracked liabilities",
      role: "per_liability",
      headers: ["report_id", "asset", "asset_id", "protocol", "underlying", "underlying_asset_id", "counted_in_totals", "opening_qty", "opening_price_usd", "opening_usd", "borrowed_qty", "borrowed_usd", "repaid_qty", "repaid_usd", "interest_qty", "interest_usd", "interest_evidence", "unlinked_qty", "unlinked_usd", "unexplained_qty", "unexplained_usd", "price_change_usd", "closing_qty", "closing_price_usd", "closing_usd"],
      rows: withId(
        r.liabilities.map((x) => [
          x.symbol,
          x.assetId,
          x.protocol,
          x.underlyingSymbol,
          assetId(x.underlying),
          yesNo(x.inScope),
          x.openingQty,
          x.openingPrice,
          x.openingUsd,
          x.borrowedQty,
          x.borrowedUsd,
          x.repaidQty,
          x.repaidUsd,
          x.interestQty,
          x.interestUsd,
          x.interestEvidence,
          x.unlinkedQty,
          x.unlinkedUsd,
          x.unexplainedQty,
          x.unexplainedUsd,
          x.priceChangeUsd,
          x.closingQty,
          x.closingPrice,
          x.closingUsd,
        ]),
      ),
    },
    ledger: {
      id: "ledger",
      title: "Ledger",
      role: "per_event",
      headers: ["report_id", "event_id", "date_utc", "block", "tx_hash", "category", "category_label", "asset", "token_address", "asset_id", "qty_signed", "price_usd", "usd_signed", "price_source", "price_quote_ts_utc", "price_confidence", "basis_source", "classification_status", "exclusion_reason", "counted_in_totals", "counterparty", "counterparty_type", "venue", "flags", "movement_type", "valuation_method", "conversion_rate", "underlying_qty"],
      rows: withId(
        r.ledger.map((x) => [
          x.eventId,
          fmtDateIso(x.ts),
          x.block,
          x.hash,
          x.category,
          x.categoryLabel,
          x.symbol,
          tokenAddress(x.asset),
          assetId(x.asset),
          x.qty,
          x.priceUsd,
          x.usd,
          x.priceSource,
          iso(x.priceQuoteTs),
          x.priceConfidence,
          x.basisSource,
          x.classificationStatus,
          x.exclusionReason,
          yesNo(x.inScope),
          x.counterparty,
          x.counterpartyType,
          x.venue,
          x.flags.join(" | "),
          x.movementType,
          x.valuationMethod,
          x.conversionRate,
          x.underlyingQty,
        ]),
      ),
    },
    tax_summary: {
      id: "tax_summary",
      title: "Tax summary",
      role: "per_year_figure",
      headers: ["report_id", "section", "figure", "label", "year", "from_utc", "to_utc", "count", "usd", "eur", "share"],
      rows: withId([
        ...taxSections(tax, fx).flatMap((sec) =>
          sec.rows.flatMap((row) => tax.years.map((y, i) => [sec.key, row.key, row.label, y.year, y.from, y.to, row.values[i].count, row.values[i].money.usd, row.values[i].money.eur, null])),
        ),
        ...cashOutRows(tax).map((row) => ["cash_out", row.key, row.label, null, m.startDate, m.endDate, null, row.money.usd, row.money.eur, null]),
        ...basisQualityRows(tax).map((row) => ["basis_quality", row.key, row.label, null, m.startDate, m.endDate, null, row.money.usd, row.money.eur, row.share]),
      ]),
    },
    disposals: {
      id: "disposals",
      title: "Disposals",
      role: "per_lot_slice",
      headers: ["report_id", "event_id", "date_utc", "tx_hash", "disposal_kind", "disposal_label", "asset", "token_address", "asset_id", "qty", "acquired_utc", "holding_days", "holding_term", "basis_source", "proceeds_usd", "basis_usd", "gain_usd", "fx_usd_per_eur", "proceeds_eur", "basis_eur", "gain_eur"],
      rows: withId(
        r.disposals.map((x) => [
          x.eventId,
          fmtDateIso(x.ts),
          x.hash,
          x.kind,
          DISPOSAL_KIND_LABEL[x.kind],
          x.symbol,
          tokenAddress(x.asset),
          assetId(x.asset),
          x.qty,
          iso(x.acquiredTs),
          x.holdingDays,
          x.term,
          x.basisSource,
          x.proceedsUsd,
          x.basisUsd,
          x.gainUsd,
          x.fxRate,
          x.proceedsEur,
          x.basisEur,
          x.gainEur,
        ]),
      ),
    },
    income: {
      id: "income",
      title: "Income",
      role: "per_income_event",
      headers: ["report_id", "event_id", "date_utc", "tx_hash", "income_kind", "income_label", "asset", "token_address", "asset_id", "qty", "usd", "fx_usd_per_eur", "eur"],
      rows: withId(
        r.income.map((x) => [x.eventId, fmtDateIso(x.ts), x.hash, x.kind, INCOME_KIND_LABEL[x.kind], x.symbol, tokenAddress(x.asset), assetId(x.asset), x.qty, x.usd, x.fxRate, x.eur]),
      ),
    },
    lots: {
      id: "lots",
      title: "Lot book",
      role: "per_lot_per_boundary",
      headers: ["report_id", "boundary", "asset", "token_address", "asset_id", "qty", "acquired_utc", "holding_days", "holding_term", "basis_source", "unit_cost_usd", "cost_usd", "unit_cost_eur", "cost_eur", "price_usd", "value_usd", "unrealized_usd", "value_eur", "unrealized_eur"],
      rows: withId(
        r.lots.map((x) => [
          x.boundary,
          x.symbol,
          tokenAddress(x.asset),
          x.assetId,
          x.qty,
          iso(x.acquiredTs),
          x.holdingDays,
          x.term,
          x.source,
          x.unitCostUsd,
          x.costUsd,
          x.unitCostEur,
          x.costEur,
          x.priceUsd,
          x.valueUsd,
          x.unrealizedUsd,
          x.valueEur,
          x.unrealizedEur,
        ]),
      ),
    },
    fx_rates: {
      id: "fx_rates",
      title: "EUR/USD reference rates",
      role: "per_day",
      headers: ["report_id", "date_utc", "usd_per_eur", "ecb_fixing_date"],
      rows: withId(r.fxRates.map((x) => [x.date, x.usdPerEur, x.fixingDate])),
    },
  };
}

/** Plain decimal numbers, as the engine writes them ("-1.5", "+3"). Never neutralized. */
const NUMERIC = /^[+-]?\d+(\.\d+)?$/;

function escape(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  let s = String(cell);
  // Token names and symbols come from the chain, so anyone can airdrop a token named
  // "=HYPERLINK(...)". Spreadsheets would run it: prefix text that starts like a formula.
  if (typeof cell === "string" && /^[=+\-@\t\r]/.test(s) && !NUMERIC.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(table: Pick<CsvTable, "headers" | "rows">): string {
  return [table.headers, ...table.rows].map((row) => row.map(escape).join(",")).join("\r\n") + "\r\n";
}

/** File name stem; ends with the start of the report id so files of different snapshots never collide. */
export function fileBase(r: Report): string {
  return `wallet-report_${r.meta.wallet.slice(0, 8)}_${r.meta.startDate}_${r.meta.endDate}_${r.meta.reportId.slice(0, 8)}`;
}

/** How each headline figure is rebuilt from the rows of the CSV files. */
export function figureSources(r: Report) {
  const others = r.meta.scope === "all" ? " + sum(other_tokens.csv <col> where counted_in_totals = yes)" : "";
  const pos = (b: string) => (r.meta.scope === "all" ? ` + sum(positions.csv usd where block_label = ${b} and counted_in_totals = yes)` : "");
  return [
    { figure: "tracked_assets_opening_usd", value: r.summary.openingUsd, file: "balances.csv", column: "opening_usd", rule: `sum(balances.csv opening_usd where counted_in_totals = yes)${others.replace("<col>", "opening_usd")}${pos("opening")}` },
    { figure: "tracked_assets_cutoff_usd", value: r.summary.closingUsd, file: "balances.csv", column: "closing_usd", rule: `sum(balances.csv closing_usd where counted_in_totals = yes)${others.replace("<col>", "closing_usd")}${pos("closing")}` },
    { figure: "tracked_liabilities_opening_usd", value: r.summary.liabilitiesOpeningUsd, file: "liabilities.csv", column: "opening_usd", rule: "sum(liabilities.csv opening_usd where counted_in_totals = yes)" },
    { figure: "tracked_liabilities_cutoff_usd", value: r.summary.liabilitiesClosingUsd, file: "liabilities.csv", column: "closing_usd", rule: "sum(liabilities.csv closing_usd where counted_in_totals = yes)" },
    { figure: "net_value_opening_usd", value: r.summary.netOpeningUsd, file: "summary.csv", column: "value", rule: "tracked_assets_opening_usd - tracked_liabilities_opening_usd" },
    { figure: "net_value_cutoff_usd", value: r.summary.netClosingUsd, file: "summary.csv", column: "value", rule: "tracked_assets_cutoff_usd - tracked_liabilities_cutoff_usd" },
    { figure: "interest_expense_usd", value: r.summary.interestExpenseUsd, file: "liabilities.csv", column: "interest_usd", rule: "sum(liabilities.csv interest_usd where counted_in_totals = yes)" },
    { figure: "position_count", value: String(r.summary.positionCount), file: "positions.csv", column: "", rule: "count(positions.csv rows where block_label = closing and liability = no)" },
    { figure: "inflows_usd", value: r.summary.inflowsUsd, file: "transfers.csv", column: "usd", rule: "sum(transfers.csv usd where direction = in)" },
    { figure: "likely_staking_rewards_usd", value: r.summary.stakingRewardsUsd, file: "transfers.csv", column: "usd", rule: "sum(transfers.csv usd where evidence = likely_staking_rewards)" },
    { figure: "unresolved_inflows_usd", value: r.summary.unresolvedInflowsUsd, file: "transfers.csv", column: "usd", rule: "sum(transfers.csv usd where evidence = unresolved)" },
    { figure: "outflows_usd", value: r.summary.outflowsUsd, file: "transfers.csv", column: "usd", rule: "sum(transfers.csv usd where direction = out)" },
    { figure: "net_external_flows_usd", value: r.summary.netExternalUsd, file: "transfers.csv", column: "usd_signed", rule: "sum(transfers.csv usd_signed) + summary.csv scope_swaps_net_usd" },
    { figure: "period_value_change_usd", value: r.summary.periodChangeUsd, file: "summary.csv", column: "value", rule: "net_value_cutoff_usd - net_value_opening_usd - net_external_flows_usd" },
    { figure: "swap_results_usd", value: r.summary.realizedUsd, file: "swaps.csv", column: "swap_result_usd", rule: "sum(swaps.csv swap_result_usd)" },
    { figure: "gas_usd", value: r.summary.gasUsd, file: "fees.csv", column: "fee_usd", rule: "sum(fees.csv fee_usd)" },
    { figure: "gas_eth", value: r.summary.gasEth, file: "fees.csv", column: "fee_eth", rule: "sum(fees.csv fee_eth)" },
    { figure: "likely_yield_rebase_usd", value: r.summary.rebaseUsd, file: "ledger.csv", column: "usd_signed", rule: "sum(ledger.csv usd_signed where movement_type = rebase and counted_in_totals = yes)" },
    { figure: "conversion_count", value: String(r.conversions.length), file: "conversions.csv", column: "", rule: "count(conversions.csv rows)" },
    { figure: "unrealized_usd", value: r.summary.unrealizedUsd, file: "value_bridge.csv", column: "usd", rule: "value_bridge.csv line_key = unrealized (cost lots left at the end, valued at end prices)" },
    { figure: "realized_net_usd", value: sumMoney(r.tax.years.map((y) => y.realized.net)).usd ?? "0", file: "disposals.csv", column: "gain_usd", rule: "sum(disposals.csv gain_usd where disposal_kind in (swap_to_stable, swap_to_crypto, stable_to_crypto))" },
    { figure: "income_total_usd", value: sumMoney(r.tax.years.map((y) => y.incomeTotal)).usd ?? "0", file: "income.csv", column: "usd", rule: "sum(income.csv usd where income_kind in (staking_rewards, interest, lp_fees, rebase))" },
    { figure: "cash_out_basis_usd", value: r.tax.cashOut.basis.usd ?? "0", file: "lots.csv", column: "cost_usd", rule: "sum(lots.csv cost_usd where boundary = closing and price_usd is not empty)" },
    { figure: "unrealized_cutoff_usd", value: r.tax.cashOut.unrealized.usd ?? "0", file: "lots.csv", column: "unrealized_usd", rule: "sum(lots.csv unrealized_usd where boundary = closing)" },
    { figure: "quantities_status", value: quantityStatus(r), file: "rollforward.csv", column: "difference", rule: "count(rollforward.csv rows where difference = 0) / count(rollforward.csv rows)" },
    { figure: "classification_status", value: classificationStatus(r), file: "review_items.csv", column: "", rule: "count(review_items.csv rows)" },
  ];
}

/** Every asset key in the files with its symbol and CAIP-19 id, once each. */
function manifestAssets(r: Report): { key: string; symbol: string; assetId: string }[] {
  const id = assetIdsOf(r);
  const seen = new Map<string, string>();
  for (const x of [...r.balances, ...r.otherTokens, ...r.unpricedTokens, ...r.staking, ...r.positions, ...r.liabilities, ...r.ledger]) if (!seen.has(x.asset)) seen.set(x.asset, x.symbol);
  return [...seen].map(([key, symbol]) => ({ key, symbol, assetId: id(key) }));
}

/** Every file of the CSV bundle, by file name. */
export function zipFiles(r: Report): Record<string, string> {
  const base = fileBase(r);
  const tables = csvTables(r);
  const files: Record<string, string> = {};
  const listed: { file: string; role: string; rows: number; columns: string[] }[] = [];
  for (const [id, table] of Object.entries(tables)) {
    const name = `${base}_${id}.csv`;
    // BOM so spreadsheet apps read UTF-8 correctly.
    files[name] = "﻿" + toCsv(table);
    listed.push({ file: name, role: table.role, rows: table.rows.length, columns: table.headers });
  }
  const snapshotName = `${base}_report.json`;
  const methodName = `${base}_methodology.txt`;
  files[snapshotName] = JSON.stringify(r, null, 2) + "\n";
  files[methodName] = [...r.meta.method, "", "Sources:", ...r.meta.sources].join("\n") + "\n";
  listed.push({ file: snapshotName, role: "snapshot", rows: 1, columns: [] }, { file: methodName, role: "methodology", rows: r.meta.method.length, columns: [] });

  const m = r.meta;
  const cov = coverageStatus(r);
  const manifest = {
    reportId: m.reportId,
    schemaVersion: m.schemaVersion,
    appVersion: m.version,
    generatedAt: m.generatedAt,
    currency: m.currency,
    signConvention: "Signed columns (qty_signed, usd_signed): positive means into the wallet.",
    inputs: { wallet: m.wallet, ensName: m.ensName, chain: m.chain, chainId: CHAIN_ID, startDate: m.startDate, endDate: m.endDate, scope: m.scope, costMethod: m.costMethod },
    costBasis: { method: m.costMethod, from: m.basisFrom },
    fx: m.fx,
    period: {
      startUtc: fmtDateIso(m.startTs),
      requestedEndUtc: fmtDateIso(m.requestedEndTs),
      effectiveCutoffUtc: fmtDateIso(m.endTs),
      partial: m.partial,
      note: m.partial ? `Partial period, data to ${fmtDateIso(m.endTs)}` : null,
    },
    blocks: { start: { number: m.startBlock, hash: m.startBlockHash }, end: { number: m.endBlock, hash: m.endBlockHash } },
    assets: manifestAssets(r),
    statuses: { quantities: quantityStatus(r), classification: classificationStatus(r), dataCoverage: cov.level },
    files: listed,
    figureSources: figureSources(r).map((f) => ({ ...f, file: f.file ? `${base}_${f.file}` : "" })),
    coverage: r.coverage.map(({ key, subject, label, status, detail, count, messages }) => ({ key, subject: subject ?? null, label, status, detail, count, messages })),
  };
  files[`${base}_manifest.json`] = JSON.stringify(manifest, null, 2) + "\n";
  return files;
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(r: Report, id: TableId) {
  const table = csvTables(r)[id];
  saveBlob(new Blob(["﻿" + toCsv(table)], { type: "text/csv;charset=utf-8" }), `${fileBase(r)}_${id}.csv`);
}

export async function downloadZip(r: Report) {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const [name, content] of Object.entries(zipFiles(r))) zip.file(name, content);
  saveBlob(await zip.generateAsync({ type: "blob" }), `${fileBase(r)}_csv.zip`);
}
