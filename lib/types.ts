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

export interface EsNftTx {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  from: string;
  to: string;
  contractAddress: string;
  tokenID: string;
  transactionIndex: string;
}

/** Etherscan getLogs row. Numbers are hex strings. */
export interface EsLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  timeStamp: string;
  logIndex: string;
  transactionHash: string;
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

export type MovementSource = "tx" | "internal" | "erc20" | "weth" | "beacon" | "position";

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

/**
 * A CoW Swap ETH order: the wallet sends ETH to the EthFlow contract (place), a solver later
 * fills it (fill, a swap with the ETH from the placement) or the order expires (refund).
 */
export interface IntentLink {
  kind: "place" | "fill" | "refund";
  protocol: string;
  /** CoW order uid (digest, owner, validTo), hex. */
  uid: string;
  /** ETH of the order this transaction uses (raw wei): placed, filled (sell plus fee) or refunded. */
  ethRaw: bigint;
  placeHash: string;
  placeTs: number;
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
  /** Borrow from a verified lending market: the asset comes in, the liability rises. */
  | "BORROW"
  /** Repayment to a verified lending market: the asset goes out, the liability falls. */
  | "REPAY"
  /** Several linked position changes in one transaction (e.g. supply collateral and borrow), or fees collected. */
  | "POSITION"
  /** Uniswap v3: the pool price moved the position between its two tokens. */
  | "REBALANCE"
  /** An intent order that holds the wallet's ETH until a solver fills it (CoW Swap ETH order): placement or refund. */
  | "ORDER"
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

/**
 * A leg pair matched against a verified protocol. convert: asset into a position (in) or back
 * (out); borrow and repay: an asset against a liability; fees: income collected from a position.
 * `interest` is income (supply) or expense (debt) realized inside the transaction, in raw units
 * of the position, so the legs always add up exactly.
 */
export interface PositionLink {
  kind: "convert" | "borrow" | "repay" | "fees";
  direction: "in" | "out";
  asset: string;
  assetQty: bigint;
  position: string;
  positionQty: bigint;
  interest: bigint;
  protocol: string;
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
  /** Net legs of debt tokens and borrow positions (liabilities, never assets). */
  liabilityLegs?: Leg[];
  /** Aave V3 interest minted to the wallet on an aToken transfer (from 0x0), kept apart from the transfer. */
  interestLegs?: Leg[];
  /** Verified protocol links that explain every leg (set for CONVERT, BORROW, REPAY, POSITION, REBALANCE). */
  links?: PositionLink[];
  gasWei: bigint;
  venue: string | null;
  counterparty: string | null;
  counterpartyType: CounterpartyType;
  flags: string[];
  meta: TxMeta | null;
  /** Beacon withdrawals only. */
  validatorIndex?: number;
  /** Intent order linked across transactions (CoW Swap ETH order): placement, fill or refund. */
  intent?: IntentLink;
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
  /** Cost basis method used for every disposal. */
  costMethod: CostMethod;
  /** history: opening lots replayed from the wallet's first transaction; period: start-date price. */
  basisFrom: "history" | "period";
  /** Second currency of the tax figures: EUR at the ECB daily reference rate, or null when unavailable. */
  fx: { currency: "EUR"; source: string } | null;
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
  | "positions_checked"
  | "intent_orders"
  | "basis_history"
  | "fx_rates"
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
  /** positions_checked: which position type (aave_v3, erc4626_vaults, morpho_blue, uniswap_v3). */
  subject?: string;
}

/** Where the cost basis of a disposal came from. */
/** period: start-date price; history: lots from before the start (full wallet history); in-period: acquired in the period. */
export type BasisSource = "period" | "history" | "in-period" | "mixed" | "shortfall";

/** How a disposal picks its lots: oldest first, newest first, or the pooled average cost. */
export type CostMethod = "fifo" | "lifo" | "average";

/**
 * Where a lot's cost comes from. acquired: bought in a swap or conversion, or borrowed (cost paid);
 * received: transferred in from outside the wallet (value at receipt); income: rewards, interest,
 * fees and unresolved inflows (value at receipt); period: the opening balance at the start-date
 * price (no earlier history); unknown: disposed beyond the tracked lots (basis 0).
 */
export type LotSource = "acquired" | "received" | "income" | "period" | "unknown";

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
export type ValuationMethod = "market_quote" | "conversion_estimate" | "underlying_quote";

/** What moved a quantity: transfers (incl. swaps and gas), a rebase, a linked conversion, or a change in what a share is worth. */
export type MovementType = "transfer" | "rebase" | "conversion" | "rate_change" | "interest" | "fees" | "borrow" | "repay" | "rebalance";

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
  /** Debt tokens and borrow positions in scope, valued at the underlying quote. */
  liabilitiesOpeningUsd: Num;
  liabilitiesClosingUsd: Num;
  /** Value of tracked assets minus tracked liabilities. */
  netOpeningUsd: Num;
  netClosingUsd: Num;
  /** Interest earned on supplied positions (Aave, Morpho) and fees collected (Uniswap v3). */
  interestIncomeUsd: Num;
  feesIncomeUsd: Num;
  /** Interest accrued on borrowed positions. */
  interestExpenseUsd: Num;
  positionCount: number;
  liabilityCount: number;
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
  /** Null when a position in the group has no underlying quantity (failed rate read). */
  openingQty: Num | null;
  /** Null when a holding in the group has no price (never a silent 0). */
  openingUsd: Num | null;
  closingQty: Num | null;
  closingUsd: Num | null;
  deltaQty: Num | null;
  deltaUsd: Num | null;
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
  /** Interest realized inside transactions and fees collected (added at market value). */
  income: Num;
  /** Borrowed in minus repaid out (assets only). */
  borrowNet: Num;
  /** Uniswap v3: movement between the two tokens of a position. */
  rebalance: Num;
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
  /** Cost basis carried to the new token (carried_basis) or taken off the lots (scope_flow). */
  basisUsd: Num | null;
  /** carried_basis: both legs tracked. scope_flow: one leg outside the scope. out_of_scope: listed only. */
  booking: "carried_basis" | "scope_flow" | "out_of_scope";
  fromEventId: string;
  toEventId: string;
  flags: string[];
}

export type PositionStatus = "held" | "not_held" | "unsupported_custody" | "read_failed";

/** One block's facts for a position (vault share, aToken, Morpho market side, Uniswap side). */
export interface PositionFacts {
  qty: Num;
  /** Quantity in underlying units (vaults: qty x rate; the others are already in underlying units). */
  underlyingQty: Num | null;
  shares: Num | null;
  conversionRate: Num | null;
  priceUsd: Num | null;
  usd: Num | null;
  valuationMethod: ValuationMethod | null;
  status: PositionStatus;
  /** Uniswap v3: fees and owed tokens collectible at the block, verified by a static collect (or tokensOwed). */
  collectible: Num | null;
  collectibleSource: "static_collect" | "tokens_owed" | null;
}

export interface PositionRow {
  asset: string;
  assetId: string;
  symbol: string;
  name: string;
  protocol: string;
  kind: string;
  positionId: string;
  underlying: string;
  underlyingSymbol: string;
  liability: boolean;
  inScope: boolean;
  opening: PositionFacts;
  closing: PositionFacts;
  /** Quantity moved by transfers and linked conversions, borrows or repays. */
  flowQty: Num;
  /** Interest (income on supply, expense on debt) over the period, with its USD value. */
  interestQty: Num;
  interestUsd: Num | null;
  interestEvidence: string | null;
  /** Uniswap v3: fees collected in the period and the rebalance between the two tokens. */
  feesQty: Num;
  feesUsd: Num | null;
  rebalanceQty: Num;
  unexplainedQty: Num;
}

/** One liability (debt token or borrow position) over the period, in underlying units. */
export interface LiabilityRow {
  asset: string;
  assetId: string;
  symbol: string;
  protocol: string;
  underlying: string;
  underlyingSymbol: string;
  inScope: boolean;
  openingQty: Num;
  openingPrice: Num | null;
  openingUsd: Num | null;
  closingQty: Num;
  closingPrice: Num | null;
  closingUsd: Num | null;
  borrowedQty: Num;
  borrowedUsd: Num;
  repaidQty: Num;
  repaidUsd: Num;
  interestQty: Num;
  interestUsd: Num;
  interestEvidence: string | null;
  /** Debt changes with no matching asset leg (e.g. a liquidation): open questions. */
  unlinkedQty: Num;
  unlinkedUsd: Num;
  unexplainedQty: Num;
  unexplainedUsd: Num;
  /** Closing minus opening minus borrows plus repays minus interest and other changes: the price effect. */
  priceChangeUsd: Num;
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
  /** DeFi positions (vaults, Aave, Morpho, Uniswap v3), liabilities included. */
  positions: PositionRow[];
  liabilities: LiabilityRow[];
  /** One row per lot slice that left the lots (a capital gains schedule). */
  disposals: DisposalRow[];
  /** Income received (and interest paid), valued when it happened. */
  income: IncomeRow[];
  /** Tax summary in a nutshell, per calendar year, in USD and EUR. */
  tax: TaxSummary;
  /** Lot book at the opening and at the cutoff: what is held, its cost basis and acquisition date. */
  lots: LotRow[];
  /** Daily ECB reference rate (USD per EUR) for each UTC day of the period; empty when unavailable. */
  fxRates: FxRateRow[];
  coverage: CoverageCheck[];
}

/** One open lot at a boundary of the period (assets in scope). */
export interface LotRow {
  boundary: "opening" | "closing";
  asset: string;
  assetId: string;
  symbol: string;
  qty: Num;
  /** Null when the lot has no real acquisition date (start-date price or missing lots). */
  acquiredTs: number | null;
  /** Days held at the boundary; null when the acquisition date is unknown. */
  holdingDays: number | null;
  term: HoldingTerm;
  source: LotSource;
  unitCostUsd: Num;
  costUsd: Num;
  /** EUR cost at the acquisition day's ECB rate (pooled under average cost); null without a rate. */
  unitCostEur: Num | null;
  costEur: Num | null;
  /** Price at the boundary; null when missing (the lot is then left out of value totals). */
  priceUsd: Num | null;
  valueUsd: Num | null;
  unrealizedUsd: Num | null;
  valueEur: Num | null;
  unrealizedEur: Num | null;
}

/** ECB EUR/USD reference rate used for one UTC day. */
export interface FxRateRow {
  date: string;
  usdPerEur: Num | null;
  /** Day of the ECB fixing used: earlier than `date` on weekends, holidays and before publication. */
  fixingDate: string | null;
}

// ---------- Tax view (legislation-neutral) ----------

/** What a disposal was, so a consultant can include or exclude each kind under local rules. */
export type DisposalKind =
  | "swap_to_stable"
  | "swap_to_crypto"
  | "stable_to_crypto"
  | "conversion_out_of_scope"
  | "repay"
  | "gas"
  | "transfer_out"
  | "contract_outflow";

/** Holding period of a lot slice: up to 365 days, more, or unknown (start-date or missing lots). */
export type HoldingTerm = "short" | "long" | "unknown";

export interface DisposalRow {
  eventId: string;
  ts: number;
  hash: string;
  kind: DisposalKind;
  asset: string;
  symbol: string;
  qty: Num;
  /** Null when the lot has no real acquisition date (start-date price or missing lots). */
  acquiredTs: number | null;
  holdingDays: number | null;
  term: HoldingTerm;
  basisSource: LotSource;
  proceedsUsd: Num | null;
  basisUsd: Num;
  gainUsd: Num | null;
  /** ECB rate of the disposal day (USD per EUR). */
  fxRate: Num | null;
  proceedsEur: Num | null;
  basisEur: Num | null;
  gainEur: Num | null;
}

export type IncomeKind = "staking_rewards" | "interest" | "lp_fees" | "rebase" | "unresolved_inflow" | "interest_expense";

export interface IncomeRow {
  eventId: string;
  ts: number;
  hash: string;
  kind: IncomeKind;
  asset: string;
  symbol: string;
  qty: Num;
  usd: Num | null;
  fxRate: Num | null;
  eur: Num | null;
}

/** An amount in USD and in EUR; null where a price or rate is missing (never a fake 0). */
export interface Money {
  usd: Num | null;
  eur: Num | null;
}

export interface TaxYear {
  year: number;
  /** First and last day of the year inside the report period (UTC). */
  from: string;
  to: string;
  /** Swaps only (to stablecoins, to crypto, from stablecoins). */
  realized: { gains: Money; losses: Money; net: Money };
  byKind: { kind: DisposalKind; proceeds: Money; basis: Money; gain: Money; count: number }[];
  byTerm: { term: HoldingTerm; gain: Money }[];
  income: { kind: IncomeKind; amount: Money; count: number }[];
  /** Staking rewards, interest, LP fees and rebases. */
  incomeTotal: Money;
  /** Unresolved inflows from contracts: possible airdrops or claims, to classify. */
  toClassify: Money;
  costs: { gas: Money; interestExpense: Money };
  /** Transfers out and contract outflows: not sales the app can see. */
  outflowsUnknown: { value: Money; gainIfSale: Money; count: number };
}

export interface TaxSummary {
  method: CostMethod;
  basisFrom: "history" | "period";
  years: TaxYear[];
  /** If everything in scope were sold at cutoff prices. */
  cashOut: {
    asOfTs: number;
    netValue: Money;
    basis: Money;
    unrealized: Money;
    byTerm: { term: HoldingTerm; gain: Money }[];
    realizedPlusUnrealized: Money;
  };
  /** Share of disposed value by where its cost basis came from. */
  basisQuality: { source: LotSource; proceeds: Money; share: Num }[];
  /** Value accrued in wrapped tokens (wstETH, sUSDS...) without new units: not received. */
  rateChanges: Money;
  notes: string[];
}
