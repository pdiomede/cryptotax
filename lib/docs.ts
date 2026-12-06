import { CORE_LABEL, CORE_SYMBOLS_TEXT } from "@/lib/config/tokens";
// Content of the online docs page (/docs). Plain text only; keep it in sync with README.md.

export type DocBlock = { p: string } | { list: string[] };

export interface DocSection {
  id: string;
  title: string;
  /** Group heading shown in the table of contents. */
  group: string;
  blocks: DocBlock[];
}

export const DOCS: DocSection[] = [
  {
    id: "overview",
    group: "Getting started",
    title: "What Crypto Tax does",
    blocks: [
      { p: "Crypto Tax explains how a wallet's balance moved between two dates. It separates external flows (deposits and withdrawals) from trading, fees and income, and checks every number against the chain." },
      { p: "The report is legislation-neutral: it gives auditable numbers and flags the items whose treatment depends on the jurisdiction. It is an analytical aid, not tax advice." },
    ],
  },
  {
    id: "tax",
    group: "Getting started",
    title: "Tax summary",
    blocks: [
      { p: "The first section of the report: per calendar year (UTC), in USD and in EUR at the ECB reference rate of each day, the figures a tax consultant needs. No country rule is applied, so each line can be included or excluded." },
      {
        list: [
          "Realized gains and losses on swaps, split by kind (crypto sold for stablecoins, crypto to crypto, stablecoins to crypto) and by holding period (up to 1 year, over 1 year).",
          "Income received: staking rewards, lending interest, liquidity pool fees and rebases, valued when received. Inflows to classify (possible airdrops) are listed apart.",
          "Costs paid: gas and borrow interest. Outflows with unknown treatment: transfers out and deposits to contracts, with the gain they would carry if they were sales.",
          "If you cash out at cutoff: net value, cost basis of the coins held, unrealized gain and the realized plus unrealized result.",
          "Where the cost basis came from: bought in the wallet, received from outside (value at receipt), income, or the start-date price when there is no history.",
          "Cost basis: pick FIFO, LIFO or average cost in the form. The engine replays the wallet from its first transaction, so coins held at the start keep their real cost and date.",
        ],
      },
    ],
  },
  {
    id: "first-report",
    group: "Getting started",
    title: "Build your first report",
    blocks: [
      {
        list: [
          "Enter a wallet address (0x...) or an ENS name.",
          "Pick the start and end date in the calendars, or use a quick range (last year, this year to date, last 30 or 7 days). Dates are UTC.",
          "Pick the cost basis method (FIFO, LIFO or average) and what totals include.",
          "Press Build report. The first run replays the wallet's earlier history for the cost basis and can take a few minutes on an active wallet; repeat runs use the cache.",
        ],
      },
    ],
  },
  {
    id: "scope",
    group: "Using the app",
    title: "Scope: what totals include",
    blocks: [
      { p: `${CORE_LABEL} (default) counts ${CORE_SYMBOLS_TEXT}. Hover the option to see each coin. Other tokens are listed but not counted; a swap with them shows as value moving in or out of scope.` },
      { p: "All priced tokens counts every token with a reliable USD price, including airdrops and meme tokens. Tokens are found from the full transfer history, so a holding with no activity in the period is listed too; if that history is incomplete, data coverage says so." },
      { p: "Staking and savings tokens (stETH, wstETH, rETH, eETH, weETH, sUSDS, sUSDe) are always read, in their own group. They count in totals with all priced tokens; with the core scope they are listed but not counted." },
    ],
  },
  {
    id: "exports",
    group: "Using the app",
    title: "Exports",
    blocks: [
      { p: "Every build is one snapshot with a report ID. The screen, every PDF page and every CSV file show it, so files from different builds never get mixed up. A period that ends today is a partial period: the header shows the effective cutoff." },
      {
        list: [
          "AI ZIP Export: the report JSON plus AI_GUIDE.md, a guide for that report that explains every field, how the figures tie together and what the data cannot show, so an AI assistant can analyze it.",
          "CSV: the button on each table downloads that table.",
          "Export CSV (ZIP): one file per table (one row per asset, event, swap, flow, fee or open question), the snapshot, methodology and manifest.json with row counts, figure sources and data coverage checks.",
          "Ledger rows have an event id (<tx>:<asset>:<in, out, gas, rebase or rate>) that the swaps, flows, conversions, fees and open questions files reference, plus movement_type (transfer, rebase, conversion, rate_change), valuation_method, conversion_rate and underlying_qty. USD keeps full precision; signed columns are positive into the wallet.",
          "staking.csv has one row per staking or savings token with its facts at both blocks; conversions.csv one row per linked conversion with both event ids.",
          "positions.csv has one row per DeFi position per block (opening, closing); liabilities.csv one row per debt with borrowed, repaid, interest and price effect.",
          "tax_summary.csv has one row per figure and year in USD and EUR; disposals.csv one row per lot slice disposed (acquired date, holding period, proceeds, cost, gain); income.csv one row per income event.",
          "lots.csv has one row per open lot at opening and at cutoff (cost, acquired date, holding period, value, unrealized gain); fx_rates.csv one row per day with the ECB rate and the fixing day used. Schema v7.",
          "Every asset has an asset_id: chain id plus contract address (eip155:1/erc20:0x...), eip155:1/slip44:60 for ETH, or the position id for a Morpho market (eip155:1/morpho:...) or a Uniswap v3 NFT (eip155:1/erc721:...). manifest.json lists the chain id and every asset key with its asset_id.",
          "Export PDF: page one with statuses, the tax summary on page two, open questions and the main tables, then an appendix with inactive assets, exposures, disposals, income, coverage checks and the ledger.",
        ],
      },
    ],
  },
  {
    id: "reading",
    group: "Using the app",
    title: "Reading the numbers",
    blocks: [
      {
        list: [
          "Page one shows three statuses: tracked asset quantities that reconcile, items that need classification, and data coverage (Complete, Partial or Unavailable).",
          "Green amounts with + are increases, red amounts with a minus sign are decreases, zero stays neutral. An amount under one cent shows as <$0.01.",
          "External flows are labeled in blue: they are kept out of the period value change.",
          "Use the sun and moon button to switch between light and dark mode. The choice is remembered.",
        ],
      },
    ],
  },
  {
    id: "balances",
    group: "Report sections",
    title: "Balance breakdown",
    blocks: [{ p: `${CORE_SYMBOLS_TEXT} at the start and end date, with quantity, price, USD value and change. Assets with no balance and no activity are hidden unless you show them. The headline values are the value of tracked assets at opening and at cutoff, at market prices, so a stablecoin depeg shows up. Exposure lines group ETH, BTC, USD stablecoins, the synthetic dollar USDe and EUR stablecoins.` }],
  },
  {
    id: "rollforward",
    group: "Report sections",
    title: "Roll-forward",
    blocks: [{ p: "For each asset: opening balance plus every flow equals the closing balance, checked against the chain. A difference other than zero means a flow was not captured." }],
  },
  {
    id: "staking",
    group: "Report sections",
    title: "Staking and savings tokens",
    blocks: [
      { p: "stETH, wstETH, rETH, eETH, weETH, sUSDS and sUSDe with their conversion rate read on-chain at both blocks. A failed read is a coverage gap (conversion rates), never a value." },
      {
        list: [
          "Rebase: stETH and eETH balances that grow while the share count supports it, labeled with the evidence. The 1-2 wei that a stETH transfer loses to rounding is absorbed. A drop with the share rate (slashing) is a loss, never income.",
          "Rate change: wstETH, rETH, weETH, sUSDS and sUSDe keep their quantity; the underlying per token rises.",
          "Conversions: stake, wrap, deposit and redeem transactions matched against the verified contracts. The cost basis is carried over, no swap result is posted, and an open question asks how your jurisdiction treats it.",
          "Valuation: the token's own market quote; if it is missing or unreliable, the underlying price times the rate, labeled Estimate from conversion rate.",
        ],
      },
    ],
  },
  {
    id: "positions",
    group: "Report sections",
    title: "DeFi positions and liabilities",
    blocks: [
      { p: "Aave V3 supply and borrow, ERC-4626 vaults (including MetaMorpho and Morpho Vault V2), Morpho Blue markets and Uniswap v3 liquidity, read on-chain at both blocks from verified contracts. Positions checked shows per protocol whether the read was complete, partial or skipped." },
      {
        list: [
          "The receipt (aToken, vault share, market position, LP side) is the position: it is counted once, and its underlying appears only in the exposures.",
          "Supply, withdraw, deposit and redeem are linked conversions that carry the cost basis; a Uniswap v3 range rebalance carries the lots with their dates. Interest counts only when the index or shares back it, including the interest Aave mints on an aToken transfer; Uniswap v3 fees only when verified. Uncollected fees are shown but not counted.",
          "Borrowed funds are not inflows and repayments are not outflows: they change the liability, shown in its own table with interest and price effect. Debt tokens are never assets.",
          "Net value is the value of tracked assets minus tracked liabilities.",
          "A position NFT held by a staking or lending contract is listed as unsupported custody and not counted. A failed position read shows n/a, never 0. A contract outflow that matches no supported position stays a provisional open question.",
        ],
      },
    ],
  },
  {
    id: "bridge",
    group: "Report sections",
    title: "Value bridge",
    blocks: [{ p: "How the net value (tracked assets minus tracked liabilities) moved from start to end. Deposits and withdrawals are separated first (inflows split into transfers, likely staking rewards, returned principal and unresolved), so the period value change after external and scope flows shows only swap results, unrealized P&L, interest, fees, gas and price changes." }],
  },
  {
    id: "swaps",
    group: "Report sections",
    title: "Swaps",
    blocks: [
      { p: "Every trade with venue, sold and bought legs, USD value, effective price, cost basis and swap result. The result says which lots it used: historical cost (lots from before the start), period basis (the start-date price), in-period lots, or a mix. With no price on either side, no result is posted and the cost basis carries to what was received." },
      { p: "Intent swaps count too: CoW Swap (an ETH order is placed in one transaction and filled later by a solver; the app links the two and books one swap), UniswapX and 1inch (Fusion and limit orders, with or without a fee). No gas is charged when a solver sent the transaction." },
    ],
  },
  {
    id: "flows",
    group: "Report sections",
    title: "External flows and open questions",
    blocks: [
      { p: "Transfers in and out of the wallet, plus inflows from and outflows to contracts and staking withdrawals. Beacon withdrawals under 32 ETH are labeled likely staking rewards, 32 ETH or more returned principal." },
      { p: "Open questions lists the movements whose treatment depends on facts the chain cannot show, largest first, each with the question to answer. Outflows to contracts are provisional: they count as outflows until you know what the wallet got back." },
    ],
  },
  {
    id: "gas",
    group: "Report sections",
    title: "Gas and fees",
    blocks: [{ p: "Network fees paid by the wallet, by activity, valued when paid. Failed transactions still cost gas and are listed separately. The fees CSV has one row per transaction with receipt status, gas used and effective gas price." }],
  },
  {
    id: "ledger",
    group: "Report sections",
    title: "Other tokens and ledger",
    blocks: [{ p: "Other tokens lists priced tokens outside the core assets, then the excluded tokens with their reason: unpriced (no reliable quote), unsupported (non-standard or unreadable) or spam and unlisted (no quote). The ledger has every balance movement with its category, for import into accounting tools." }],
  },
  {
    id: "running",
    group: "Running the app",
    title: "Start the app",
    blocks: [
      { list: ["Run ./runWebApp.sh: it installs missing dependencies, frees the port if an older copy of the app holds it, and starts the app.", "Add --prod for the faster production server.", "The port comes from PORT_NUMBER in config.env (default 3000). API keys go in the same file: ETHERSCAN_API and ALCHEMY_ENDPOINT."] },
    ],
  },
  {
    id: "cache",
    group: "Running the app",
    title: "Using cache",
    blocks: [
      { p: "API responses for past data are saved in the .cache folder, so running the same wallet and period again is faster: transaction lists, prices, ECB rates, receipts and the cost basis history. Balances are always read fresh." },
      { list: ["Clear it: delete the .cache folder.", "Turn it off: set DISABLE_CACHE=1 in config.env and restart the app."] },
    ],
  },
  {
    id: "limits",
    group: "Running the app",
    title: "Limits",
    blocks: [
      {
        list: [
          "Ethereum mainnet only, one wallet at a time: transfers between your own wallets show as external flows.",
          "Tax summary: calendar years in UTC, no country rules and no tax amounts. Transfers to an exchange or your own wallets are not sales the app can see. Coins received from outside cost their value at receipt.",
          "Cost basis history: up to 20,000 rows per list; beyond it, opening balances use the start-date price. NFTs are not covered.",
          "Conversions are linked only against the verified token contracts: an ETH to rETH deposit, a router deposit or an sUSDe cooldown stays a swap or contract flow. A token minted to or burned from the wallet (0x0) is a contract flow, never a transfer between wallets.",
          "Positions: other lending markets, Uniswap v4, Aave repay with aTokens, debt swaps and liquidations stay open questions. Up to 40 Uniswap v3 positions per report, open ones first.",
          "CoW Swap ETH orders filled together in one settlement, or paying another address, stay flagged contract flows.",
        ],
      },
    ],
  },
];

/** All searchable text of a section. */
export function sectionText(s: DocSection): string {
  return [s.title, ...s.blocks.flatMap((b) => ("p" in b ? [b.p] : b.list))].join(" ");
}
