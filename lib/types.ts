// Shared types for the data pipeline and the report.
// Engine-internal values use bigint (raw units) and decimal.js; the Report sent
// to the browser carries every number as a decimal string so nothing loses
// precision in JSON.

export interface AssetInfo {
  /** "ETH" for native ether, otherwise the lowercase token address. */
  key: string;
  symbol: string;
  name: string;
  decimals: number;
  address: string | null;
  core: boolean;
  /** DefiLlama coin id, e.g. "coingecko:ethereum" or "ethereum:0x...". */
  priceId: string;
  /** Balance grows or shrinks without Transfer events (stETH, aTokens...). */
  rebasing?: boolean;
  /** Logo in public/ (core assets only). */
  icon?: string;
  /** EIP-155 chain id (1 = Ethereum mainnet). */
  chainId: number;
  /** CAIP-19 id: "eip155:1/slip44:60" for ETH, "eip155:1/erc20:<address>" for tokens. */
  assetId: string;
}

/** core: only the core assets (CORE_ASSETS) count in totals. all: every priced token. */
export type Scope = "core" | "all";

// ---------- Raw Etherscan rows (only the fields we use) ----------

export interface EsNormalTx {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  transactionIndex: string;
  from: string;
  to: string;
  value: string;
  gasPrice: string;
  gasUsed: string;
  isError: string;
  txreceipt_status?: string;
  input: string;
  methodId?: string;
  functionName?: string;
  contractAddress?: string;
}

export interface EsInternalTx {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  from: string;
  to: string;
  value: string;
  contractAddress?: string;
  isError: string;
}

export interface EsTokenTx {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  from: string;
  to: string;
  value: string;
  contractAddress: string;
  tokenName: string;
  tokenSymbol: string;
  tokenDecimal: string;
  transactionIndex: string;
}

export interface EsBeaconWithdrawal {
  withdrawalIndex: string;
  validatorIndex: string;
  address: string;
  amount: string; // gwei
  blockNumber: string;
  timestamp?: string;
  timeStamp?: string;
}

export interface RawWalletData {
  txs: EsNormalTx[];
  internals: EsInternalTx[];
  tokenTransfers: EsTokenTx[];
  beacon: EsBeaconWithdrawal[];
}

// ---------- Normalized ----------

export type MovementSource = "tx" | "internal" | "erc20" | "weth" | "beacon";

/** One change to the wallet's balance of one asset, signed from the wallet's view. */
export interface Movement {
  hash: string;
  block: number;
  ts: number;
  txIndex: number;
  asset: string;
  delta: bigint;
  counterparty: string;
  source: MovementSource;
  /** Beacon withdrawals only. */
  validatorIndex?: number;
}

export interface TxMeta {
  hash: string;
  block: number;
  ts: number;
  txIndex: number;
  from: string;
  to: string;
  /** Gas paid by the wallet (0 when someone else sent the tx). */
  gasWei: bigint;
  isError: boolean;
  methodId: string;
  functionName: string;
  /** Receipt gas used and the effective gas price paid (wei), from the Etherscan txlist. */
  gasUsed: bigint;
  gasPrice: bigint;
}

export interface TokenMeta {
  symbol: string;
  name: string;
  decimals: number;
}

export interface Normalized {
  movements: Movement[];
  txMeta: Map<string, TxMeta>;
  tokens: Map<string, TokenMeta>;
}

// ---------- Classification ----------

export type Category =
  | "SWAP"
  | "WRAP"
  | "UNWRAP"
  /** Mint or burn against a verified staking or savings contract (same underlying). */
  | "CONVERT"
  | "TRANSFER_IN"
  | "TRANSFER_OUT"
  | "INFLOW_CONTRACT"
  | "OUTFLOW_CONTRACT"
  | "STAKING_WITHDRAWAL"
  | "CONTRACT_CALL"
  | "FAILED"
  | "SELF"
  | "UNPRICED_ONLY";

export type CounterpartyType = "eoa" | "contract" | "unknown";

export interface Leg {
  asset: string;
  delta: bigint;
  /** Main counterparty for this asset in the tx (largest movement). */
  counterparty: string;
}

export interface TxGroup {
  hash: string;
  block: number;
  ts: number;
  txIndex: number;
  category: Category;
  /** Net legs per asset inside the report universe (priced assets). */
  legs: Leg[];
  /** Net legs for tokens outside the universe (unpriced / spam). */
  unpricedLegs: Leg[];
  gasWei: bigint;
  venue: string | null;
  counterparty: string | null;
  counterpartyType: CounterpartyType;
  flags: string[];
  meta: TxMeta | null;
  /** Beacon withdrawals only. */
  validatorIndex?: number;
}

// ---------- Report (JSON-safe, all numbers as strings) ----------

export type Num = string;

export interface ReportMeta {
  /** Short content hash of the snapshot (everything except reportId and generatedAt). */
  reportId: string;
  /** Version of the Report JSON and CSV layout. Bumped on breaking changes. */
  schemaVersion: number;
  version: string;
  generatedAt: string;
  wallet: string;
  ensName: string | null;
  chain: string;
  startDate: string;
  endDate: string;
  startTs: number;
  /** Effective cutoff: the real end time used (capped at now - 120 s for a period ending today). */
  endTs: number;
  /** End of the requested end date (23:59:59 UTC). */
  requestedEndTs: number;
  /** True when the effective cutoff is earlier than the requested end. */
  partial: boolean;
  startBlock: number;
  endBlock: number;
  startBlockHash: string | null;
  endBlockHash: string | null;
  scope: Scope;
  currency: "USD";
  sources: string[];
  method: string[];
}

// ---------- Coverage (structured data-quality checks) ----------

export type CoverageStatus = "complete" | "partial" | "unavailable" | "skipped";

export type CoverageKey =
  | "period"
  | "etherscan_lists"
  | "beacon_withdrawals"
  | "counterparty_check"
  | "token_discovery"
  | "balances"
  | "prices"
  | "unpriced_tokens"
  | "conversion_rates"
  | "reconciliation";

export interface CoverageCheck {
  key: CoverageKey;
  label: string;
  status: CoverageStatus;
  /** Short machine-friendly detail, e.g. "3 rows, fully paginated". */
  detail: string;
  /** What was counted (rows, lookups, misses). Null when the check could not run, never a fake 0. */
  count: number | null;
  /** Human-readable data notes shown on screen and in the PDF. */
  messages: string[];
}

/** Where the cost basis of a disposal came from. */
export type BasisSource = "period" | "in-period" | "mixed" | "shortfall";

export type ClassificationStatus = "confirmed" | "provisional" | "needs_review";

/**
 * Why an asset is not valued: none (valued), out_of_scope (priced, outside the scope),
 * unpriced (quotes exist, none reliable), unsupported (non-standard token or a balance
 * that cannot be read), spam_or_unlisted (no quote at all).
 */
export type ExclusionReason = "none" | "out_of_scope" | "unpriced" | "unsupported" | "spam_or_unlisted";

/** Evidence behind an inflow that did not come from a trade. */
export type InflowEvidence = "transfer" | "likely_staking_rewards" | "returned_principal" | "unresolved";

/** How a staking or savings token was valued: its own market quote, or underlying x conversion rate. */
export type ValuationMethod = "market_quote" | "conversion_estimate";

/** What moved a quantity: transfers (incl. swaps and gas), a rebase, a linked conversion, or a change in what a share is worth. */
export type MovementType = "transfer" | "rebase" | "conversion" | "rate_change";

export interface Summary {
  openingUsd: Num;
  closingUsd: Num;
  changeUsd: Num;
  inflowsUsd: Num;
  outflowsUsd: Num;
  netExternalUsd: Num;
  /** Core scope only: net value that entered the core assets via swaps with other tokens. */
  scopeSwapsUsd: Num;
  /** Inflows split by evidence (all counted in inflowsUsd). */
  stakingRewardsUsd: Num;
  stakingPrincipalUsd: Num;
  unresolvedInflowsUsd: Num;
  transfersInUsd: Num;
  /** Rebasing balance change, likely yield. */
  rebaseUsd: Num;
  /** Closing - opening - net external flows (formerly "investment result"). */
  periodChangeUsd: Num;
  realizedUsd: Num;
  unrealizedUsd: Num;
  gasUsd: Num;
  gasEth: Num;
  swapCount: number;
  swapVolumeUsd: Num;
  txCount: number;
  reviewCount: number;
  reconciled: boolean;
  /** Tracked assets (roll-forward rows) whose computed and on-chain closing match. */
  assetsReconciled: number;
  assetsTracked: number;
}

export interface BalanceRow {
  asset: string;
  symbol: string;
  openingQty: Num;
  openingPrice: Num | null;
  /** Null when the price is missing (never a silent 0). */
  openingUsd: Num | null;
  closingQty: Num;
  closingPrice: Num | null;
  closingUsd: Num | null;
  deltaQty: Num;
  deltaUsd: Num | null;
  /** Held at either boundary or moved in the period. */
  active: boolean;
}

export interface ExposureRow {
  label: string;
  openingQty: Num;
  openingUsd: Num;
  closingQty: Num;
  closingUsd: Num;
  deltaQty: Num;
  deltaUsd: Num;
}

export interface RollRow {
  asset: string;
  symbol: string;
  core: boolean;
  opening: Num;
  transfersIn: Num;
  transfersOut: Num;
  contractIn: Num;
  contractOut: Num;
  swapIn: Num;
  swapOut: Num;
  wrapNet: Num;
  gas: Num;
  rebase: Num;
  computedClosing: Num;
  onchainClosing: Num;
  difference: Num;
  differenceUsd: Num;
}

export type BridgeKind = "start" | "delta" | "subtotal" | "end";

export interface BridgeLine {
  key: string;
  label: string;
  usd: Num;
  kind: BridgeKind;
  note?: string;
}

export interface SwapLeg {
  asset: string;
  symbol: string;
  qty: Num;
  usd: Num | null;
}

export interface SwapRow {
  ts: number;
  hash: string;
  venue: string;
  sold: SwapLeg[];
  bought: SwapLeg[];
  valueUsd: Num;
  priceText: string;
  gasEth: Num;
  gasUsd: Num;
  /** Null when no sold leg is inside the report scope. */
  costBasisUsd: Num | null;
  realizedUsd: Num | null;
  /** Basis of the sold legs in scope; null when nothing in scope was sold. */
  basisSource: BasisSource | null;
  /** "Swap result vs. period basis", "Swap result (in-period basis)" or "Swap result (mixed basis)". */
  resultLabel: string;
  /** Extra notes on the basis, e.g. "Historical acquisition basis unavailable". */
  basisNotes: string[];
  /** Ledger event ids of the asset legs, and of the gas row. */
  eventIds: string[];
  gasEventId: string | null;
  flags: string[];
}

export interface TransferRow {
  ts: number;
  hash: string;
  direction: "in" | "out";
  category: Category;
  categoryLabel: string;
  asset: string;
  symbol: string;
  qty: Num;
  priceUsd: Num | null;
  /** Null when the price is missing. */
  usd: Num | null;
  counterparty: string;
  counterpartyType: CounterpartyType;
  basisUsd: Num | null;
  holdingResultUsd: Num | null;
  basisSource: BasisSource | null;
  /** Inflows only. */
  evidence: InflowEvidence | null;
  eventId: string;
  classificationStatus: ClassificationStatus;
  flags: string[];
}

export interface ReviewRow {
  ts: number;
  hash: string;
  category: Category;
  categoryLabel: string;
  reason: string;
  /** The question a person has to answer to classify the item. */
  question: string;
  details: string;
  usd: Num;
  eventIds: string[];
  classificationStatus: ClassificationStatus;
}

export interface GasCategoryRow {
  label: string;
  txCount: number;
  eth: Num;
  usd: Num;
}

export interface FailedTxRow {
  ts: number;
  hash: string;
  to: string;
  method: string;
  gasEth: Num;
  gasUsd: Num;
}

/** One transaction the wallet paid gas for. */
export interface FeeRow {
  eventId: string;
  ts: number;
  hash: string;
  category: Category;
  receiptStatus: "success" | "failed";
  gasUsed: string;
  effectiveGasPriceWei: string;
  feeEth: Num;
  ethPriceUsd: Num | null;
  priceQuoteTs: number | null;
  feeUsd: Num | null;
  basisSource: BasisSource;
}

export interface GasSection {
  totalEth: Num;
  totalUsd: Num;
  byCategory: GasCategoryRow[];
  failed: FailedTxRow[];
}

export interface OtherTokenRow {
  asset: string;
  symbol: string;
  name: string;
  openingQty: Num;
  closingQty: Num;
  /** Null when the price is missing (never a silent 0). */
  openingUsd: Num | null;
  closingUsd: Num | null;
  movements: number;
  inScope: boolean;
}

export interface UnpricedTokenRow {
  asset: string;
  symbol: string;
  name: string;
  movements: number;
  exclusionReason: ExclusionReason;
  /** Summed from Transfer events (not read on-chain). Null when the history was not loaded. */
  openingQty: Num | null;
  closingQty: Num | null;
}

export interface LedgerRow {
  /** Stable id: <tx hash>:<asset key>:<role>. Role is in, out, gas, rebase or rate. */
  eventId: string;
  ts: number;
  hash: string;
  block: number;
  category: Category;
  categoryLabel: string;
  asset: string;
  symbol: string;
  /** Signed: positive means into the wallet. */
  qty: Num;
  priceUsd: Num | null;
  /** Signed like qty. Null when the price is missing. */
  usd: Num | null;
  priceSource: string | null;
  /** Time of the price point actually used (not the 5 minute bucket). */
  priceQuoteTs: number | null;
  priceConfidence: number | null;
  basisSource: BasisSource | null;
  classificationStatus: ClassificationStatus;
  exclusionReason: ExclusionReason;
  counterparty: string;
  counterpartyType: CounterpartyType;
  venue: string;
  /** Has a reliable USD price. */
  inUniverse: boolean;
  /** Counts in the report totals (depends on the scope). */
  inScope: boolean;
  flags: string[];
  movementType: MovementType;
  /** Null when there is no price. */
  valuationMethod: ValuationMethod | null;
  /** Staking and savings tokens: underlying per token (nearest boundary rate). Null otherwise. */
  conversionRate: Num | null;
  /** Staking and savings tokens: qty x conversion rate, in underlying units. */
  underlyingQty: Num | null;
}

/** One block's facts for a staking or savings token. */
export interface StakingFacts {
  qty: Num;
  /** stETH and eETH: share count read on-chain. Null for rate tokens or when the read failed. */
  shares: Num | null;
  /** Underlying per token (rate tokens) or per share (stETH, eETH). Null when the read failed. */
  conversionRate: Num | null;
  underlyingQty: Num | null;
  priceUsd: Num | null;
  usd: Num | null;
  valuationMethod: ValuationMethod | null;
}

export interface StakingRow {
  asset: string;
  symbol: string;
  underlying: string;
  underlyingSymbol: string;
  /** shares: balance = shares x rate (stETH, eETH). rate: fixed share count, the rate moves. */
  kind: "shares" | "rate";
  rateSource: string;
  inScope: boolean;
  opening: StakingFacts;
  closing: StakingFacts;
  /** Quantity change explained by transfers, swaps and gas. */
  transferQty: Num;
  /** Quantity change from linked conversions. */
  conversionQty: Num;
  /** Balance change backed by share evidence (stETH, eETH). */
  rebaseQty: Num;
  rebaseEvidence: "shares_unchanged" | "share_rate" | null;
  /** Rate tokens: closing qty x (closing rate - opening rate), in underlying units. Null when a rate is missing. */
  rateChangeUnderlying: Num | null;
  rateChangeUsd: Num | null;
  /** Closing USD minus opening USD (null when either is n/a). */
  valueChangeUsd: Num | null;
  unexplainedQty: Num;
  movementTypes: MovementType[];
}

/** A linked conversion between two representations of the same underlying. */
export interface ConversionRow {
  ts: number;
  hash: string;
  venue: string;
  fromAsset: string;
  fromSymbol: string;
  fromQty: Num;
  toAsset: string;
  toSymbol: string;
  toQty: Num;
  /** toQty / fromQty */
  rate: Num;
  valueUsd: Num | null;
  /** FIFO cost carried to the new token (carried_basis) or taken off the lots (scope_flow). */
  basisUsd: Num | null;
  /** carried_basis: both legs tracked. scope_flow: one leg outside the scope. out_of_scope: listed only. */
  booking: "carried_basis" | "scope_flow" | "out_of_scope";
  fromEventId: string;
  toEventId: string;
  flags: string[];
}

export interface Report {
  meta: ReportMeta;
  summary: Summary;
  balances: BalanceRow[];
  /** Core assets only. */
  balanceTotals: { openingUsd: Num; closingUsd: Num; deltaUsd: Num };
  exposures: ExposureRow[];
  rollforward: RollRow[];
  bridge: BridgeLine[];
  swaps: SwapRow[];
  transfers: TransferRow[];
  review: ReviewRow[];
  gas: GasSection;
  fees: FeeRow[];
  otherTokens: OtherTokenRow[];
  unpricedTokens: UnpricedTokenRow[];
  ledger: LedgerRow[];
  /** Staking and savings tokens held or moved, both in and out of scope. */
  staking: StakingRow[];
  conversions: ConversionRow[];
  coverage: CoverageCheck[];
}
