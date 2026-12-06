import type { Category } from "@/lib/types";

export const CATEGORY_LABEL: Record<Category, string> = {
  SWAP: "Swap",
  WRAP: "Wrap ETH",
  UNWRAP: "Unwrap WETH",
  CONVERT: "Conversion (same underlying)",
  BORROW: "Borrow",
  REPAY: "Repay",
  POSITION: "Position change",
  REBALANCE: "Range rebalancing",
  TRANSFER_IN: "Transfer in",
  TRANSFER_OUT: "Transfer out",
  INFLOW_CONTRACT: "Inflow from contract",
  OUTFLOW_CONTRACT: "Outflow to contract",
  STAKING_WITHDRAWAL: "Staking withdrawal",
  CONTRACT_CALL: "Approval / other call",
  FAILED: "Failed transaction",
  SELF: "Self transfer",
  UNPRICED_ONLY: "Unpriced tokens only",
};

export const GAS_GROUP_LABEL: Record<Category, string> = {
  SWAP: "Swaps",
  WRAP: "Wrap and unwrap",
  UNWRAP: "Wrap and unwrap",
  CONVERT: "Wrap and unwrap",
  BORROW: "Lending and positions",
  REPAY: "Lending and positions",
  POSITION: "Lending and positions",
  REBALANCE: "Lending and positions",
  TRANSFER_IN: "Transfers",
  TRANSFER_OUT: "Transfers",
  INFLOW_CONTRACT: "Contract inflows and outflows",
  OUTFLOW_CONTRACT: "Contract inflows and outflows",
  STAKING_WITHDRAWAL: "Contract inflows and outflows",
  CONTRACT_CALL: "Approvals and other calls",
  FAILED: "Failed transactions",
  SELF: "Other",
  UNPRICED_ONLY: "Unpriced token activity",
};

export const REVIEW_REASON: Partial<Record<Category, string>> = {
  INFLOW_CONTRACT:
    "Inflow from a contract with nothing sent back. Could be a claim, reward, airdrop, protocol withdrawal or bridge. Counted as an external inflow.",
  OUTFLOW_CONTRACT:
    "Outflow to a contract with nothing priced received back. Could be a protocol deposit, LP position or bridge. Counted as an external outflow.",
  STAKING_WITHDRAWAL:
    "Beacon chain withdrawal. Partial withdrawals are usually staking rewards; a full withdrawal returns principal. Counted as an external inflow.",
};

/** The question a person answers to classify a review item. */
export const REVIEW_QUESTION = {
  OUTFLOW_CONTRACT:
    "Provisional outflow from tracked assets. What did the wallet get for it: a receipt token, a protocol position or a bridge destination?",
  INFLOW_CONTRACT: "Unresolved inflow. Is it a reward, an airdrop, a protocol withdrawal or a bridge return?",
  stakingRewards: "Partial withdrawal (under 32 ETH): likely staking rewards. Confirm the treatment of the rewards.",
  stakingPrincipal: "Full withdrawal (32 ETH or more): returned principal plus any final rewards. Confirm the split.",
  SWAP: "Check the cost basis and prices of this swap before relying on its result.",
  rebase: "Likely yield from a rebasing token. Confirm whether it is income.",
  conversion: "Conversion between representations of the same underlying: confirm how your jurisdiction treats it",
  rateMissing: "The conversion rate could not be read, so this movement is not explained. Check the token's balance and rate at both blocks.",
  interest: "Interest on a supplied position, measured on-chain. Confirm whether it is income and when it is recognized.",
  interestExpense: "Interest accrued on a borrowed position. Confirm whether it is deductible in your jurisdiction.",
  fees: "Fees earned by a liquidity position and collected. Confirm whether they are income.",
  rebalance: "The pool traded one token of the position for the other. Confirm whether your jurisdiction treats this as a disposal.",
  liabilityUnlinked: "A debt changed without a matching asset leg in the wallet. Was it a debt swap, a liquidation, a repayment by someone else, or a transfer of the position?",
  liabilityUnexplained: "The debt changed by more than borrows, repays and the index or share evidence explain (unlinked changes can carry interest). Check the debt at both blocks.",
} as const;

export const FLAG = {
  receiptToken: "Receipt or LP token leg: may be a DeFi deposit or withdrawal rather than a trade",
  shortfall: "Disposed more than the tracked lots; cost basis of the excess is 0",
  priceMissing: "USD price missing; valued at 0",
  boughtUnpriced: "Bought leg has no price; proceeds valued at the sold leg",
  cpUnknown: "Counterparty type not checked",
} as const;

/** Categories that are external flows (deposits and withdrawals), shown in the flow color. */
export const EXTERNAL_CATEGORIES: ReadonlySet<Category> = new Set<Category>(["TRANSFER_IN", "TRANSFER_OUT", "INFLOW_CONTRACT", "OUTFLOW_CONTRACT"]);

/** Value bridge lines that are external flows, shown in the flow color. */
// Borrow and repay change a liability, so they are not external flows.
export const EXTERNAL_BRIDGE_KEYS: ReadonlySet<string> = new Set(["inEoa", "inStakingRewards", "inStakingPrincipal", "inContract", "outEoa", "outContract", "scopeSwaps"]);

/** Why a token is excluded from the totals. */
export const EXCLUSION_LABEL: Record<"unpriced" | "unsupported" | "spam_or_unlisted" | "out_of_scope" | "none", string> = {
  none: "Valued",
  out_of_scope: "Out of scope",
  unpriced: "Unpriced (no reliable quote)",
  unsupported: "Unsupported (non-standard or unreadable)",
  spam_or_unlisted: "Spam or unlisted (no quote)",
};

/** Source of every USD price in the report. */
export const PRICE_SOURCE = "DefiLlama";

/** Headline values: what the tracked assets were worth at both boundaries. */
export const OPENING_VALUE_LABEL = "Value of tracked assets at opening";
export const CLOSING_VALUE_LABEL = "Value of tracked assets at cutoff";

/** Headline result: value at cutoff minus value at opening minus net external flows. */
export const PERIOD_CHANGE_LABEL = "Period value change after external and scope flows";

/** Swap result label by the basis of what was sold. */
export const SWAP_RESULT_LABEL = {
  period: "Swap result vs. period basis",
  "in-period": "Swap result (in-period basis)",
  mixed: "Swap result (mixed basis)",
  none: "Swap result (no tracked basis)",
} as const;

export const BASIS_NOTE = {
  historical: "Historical acquisition basis unavailable",
  shortfall: "Part of the amount sold had no tracked lots (basis 0)",
} as const;

/** Shown wherever a staking or savings token is valued from its underlying. */
export const ESTIMATE_LABEL = "Estimate from conversion rate";
export const VALUATION_LABEL = { market_quote: "Market quote", conversion_estimate: ESTIMATE_LABEL, underlying_quote: "Underlying quote" } as const;

/** Net value headlines: tracked assets minus tracked liabilities. */
export const NET_OPENING_LABEL = "Net value at opening";
export const NET_CLOSING_LABEL = "Net value at cutoff";
export const LIABILITIES_LABEL = "Tracked liabilities";

/** Labels of interest, fees and rebalances, with the evidence behind each. */
export const INTEREST_LABEL = {
  aave_supply: "Interest on supplied position (evidence: aToken balance)",
  morpho_supply: "Interest on supplied position (evidence: Morpho supply shares)",
  aave_debt: "Interest on borrowed position (evidence: debt token balance)",
  morpho_borrow: "Interest on borrowed position (evidence: Morpho borrow shares)",
  fees: "Trading fees collected (evidence: Collect event)",
  rebalance: "Range rebalancing (evidence: liquidity math)",
} as const;

export const POSITION_STATUS_LABEL = {
  held: "Held",
  not_held: "Not held",
  unsupported_custody: "Unsupported custody",
  read_failed: "Read failed",
} as const;
export const BOOKING_LABEL = {
  carried_basis: "Basis carried",
  scope_flow: "Moves value in or out of scope",
  out_of_scope: "Outside the scope",
} as const;
