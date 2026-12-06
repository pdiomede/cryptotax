[Changelog](CHANGELOG.md) | [License (MIT)](LICENSE.md)

# Crypto Tax

Turn a wallet's on-chain activity into a clear, auditable tax report. Enter an Ethereum wallet (address or ENS) and a date range: the app shows how the balance moved, separating external flows (deposits and withdrawals) from trading, fees and income, and exports it all to CSV and PDF.

The report is legislation-neutral: it gives auditable numbers and flags the items whose treatment depends on the jurisdiction. It is an analytical aid, not tax advice.

## Features

- **Balances** of the 12 core assets (ETH, WETH, USDC, USDT, DAI, EURC, WBTC, cbBTC, USDS, USDe, RLUSD, PYUSD) at the start and end date, read from an archive node. Each asset is identified by chain id and contract address.
- **Roll-forward** per asset: opening plus every flow equals closing, checked against the chain.
- **Page one statuses**: quantities reconciled, items that need classification, data coverage.
- **Open questions**: review items largest first, each with the question to answer.
- **Value bridge**: external flows (inflows split by evidence) separated from the period value change.
- **Tax summary** per calendar year, in USD and EUR (ECB rate): realized gains and losses split by kind and holding period, income, costs, outflows with unknown treatment, and what a full cash-out at cutoff would realize. Legislation-neutral, for a tax consultant.
- **Cost basis** replayed from the wallet's full history, with FIFO, LIFO or average cost.
- **Swaps** with venue, cost basis and a result labeled by basis. Intent swaps too: CoW Swap (including ETH orders filled later), UniswapX and 1inch (Fusion and limit orders, with or without a fee).
- **External flows, gas** (per transaction, failed included), other tokens and a full ledger with event ids.
- **Scope**: core 12 assets (default) or all priced tokens, found from the full token history so holdings with no activity in the period are listed too.
- **Staking and savings tokens** (stETH, wstETH, rETH, eETH, weETH, sUSDS, sUSDe) in their own group, read with their conversion rate: rebases backed by share evidence (a drop with the share rate, such as slashing, is a loss, not income), rate changes, and linked conversions (stake, wrap, deposit, redeem) that carry the cost basis.
- **DeFi positions**: Aave V3 supply and borrow, ERC-4626 vaults (incl. MetaMorpho and Morpho Vault V2), Morpho Blue markets and Uniswap v3 liquidity, read at both blocks. The receipt is the position (never counted twice), interest and fees need evidence, debt is a liability, and the headline is the net value.
- **Exports**: a JSON snapshot, CSV per table or a ZIP bundle with a manifest, and a PDF. All carry the same report ID.

## Setup

Requirements: macOS or Linux with Node.js 20 or newer. The launcher installs pnpm and the dependencies if they are missing.

```bash
cp config.env.example config.env
```

Then add your keys to `config.env` (see [Configuration](#configuration)).

## Usage

```bash
./runWebApp.sh
```

The launcher checks Node.js, pnpm and the dependencies, installs what is missing, frees the port if an older copy of this app still holds it (it never stops other apps), then starts the app at `http://localhost:<PORT_NUMBER>`.

| Command | What it does |
|---|---|
| `./runWebApp.sh` | Development server |
| `./runWebApp.sh --prod` | Builds and runs the production server (faster) |
| `./runWebApp.sh --help` | Shows the options |

The **?** icon in the header opens the in-app docs (`/docs`) in a new tab. Enter a wallet and a date range (or a quick range: last year, this year to date, last 30 or 7 days), press **Build report**, then use **AI ZIP Export**, **Export CSV (ZIP)**, **Export PDF** or the **CSV** button of a table. Without the launcher, `pnpm install` then `pnpm dev` also reads `PORT_NUMBER`.

## Exports

Every build is one snapshot with a report ID (a hash of its content). The screen, the PDF (every page footer) and every CSV file show it, so files from different builds never get mixed up. A period that ends today is a partial period: the header shows the effective cutoff.

**AI ZIP Export** holds the report JSON and `AI_GUIDE.md`, a guide generated for that report that explains every field, how the figures tie together and what the data cannot show, so an AI assistant can analyze it.

CSV bundle (schema v7), one grain per file. USD is kept at full precision; signed columns are positive into the wallet.

| File | One row per |
|---|---|
| `summary.csv` | headline figure or status |
| `balances.csv`, `exposures.csv`, `rollforward.csv` | asset (`conversion_rate` per token; the stETH and eETH share rate is in `staking.csv`), exposure group, asset |
| `ledger.csv` | balance movement, with `event_id` (`<tx>:<asset>:<in, out, gas, rebase or rate>`), `movement_type`, valuation method, price source and time, basis source, classification status, exclusion reason |
| `staking.csv`, `conversions.csv` | staking or savings token (facts at both blocks), linked conversion (both event ids) |
| `positions.csv`, `liabilities.csv` | DeFi position per block (opening, closing), liability (borrowed, repaid, interest, price effect) |
| `tax_summary.csv`, `disposals.csv`, `income.csv` | figure per year (USD, EUR), lot slice disposed (dates, holding period, proceeds, cost, gain), income event |
| `lots.csv`, `fx_rates.csv` | open lot at opening and at cutoff (cost, acquired date, holding period, value, unrealized gain), day of the period (ECB rate and fixing day) |
| `transfers.csv`, `swaps.csv`, `review_items.csv`, `fees.csv` | external flow, swap, open question, fee-paying transaction (all reference `event_id`) |
| `value_bridge.csv`, `gas.csv`, `failed_txs.csv`, `other_tokens.csv`, `unpriced_tokens.csv` | bridge line, gas activity, failed transaction, token (excluded tokens with a reason: unpriced, unsupported or spam) |
| `manifest.json`, `report.json` | file list with roles and row counts, figure sources, coverage checks, chain id and the asset id of every asset key; the snapshot |

Changed in schema v7: `lots` and `fxRates` in the JSON, `lots.csv` and `fx_rates.csv`.

Earlier schemas: v6 tax summary, disposals, income, cost method and EUR, v5 positions and liabilities, v4 staking and conversions, v3 asset ids (CAIP-19), v2 report ids and one grain per file.

## Configuration

All settings live in `config.env`, which is git-ignored: never commit it. Real environment variables with the same names take precedence.

| Variable | Required | Description |
|---|---|---|
| `ETHERSCAN_API` | Yes | Free API key from [etherscan.io/myapikey](https://etherscan.io/myapikey) |
| `ALCHEMY_ENDPOINT` | Yes | Ethereum mainnet archive RPC URL, e.g. `https://eth-mainnet.g.alchemy.com/v2/<key>` (Alchemy free tier works) |
| `PORT_NUMBER` | No | Port of the web app (default 3000, the template suggests 3737) |
| `SITE_URL` | No | Public URL of the app, for absolute links in social previews (default `http://localhost:<port>`) |
| `ETHERSCAN_RPS` | No | Etherscan requests per second (default 3, the free plan rate; raise it only on a paid plan) |
| `DISABLE_CACHE` | No | Set to `1` to turn off the local cache (see [Using cache](#using-cache)) |

## Using cache

The app saves API responses for past data in `.cache/` (project folder, git-ignored). Running the same wallet and period again is then much faster and uses fewer Etherscan calls.

- **Cached:** Etherscan transaction lists and date-to-block lookups when the end date is more than one hour in the past, DefiLlama prices older than one day, ECB rates, transaction receipts and the cost basis history (closing lots per wallet, scope and method). This data no longer changes.
- **Never cached:** balances from the archive node (read fresh for every report) and anything from the last hour.
- **Clear it:** delete the folder with `rm -rf .cache`. It is rebuilt by the next report.
- **Turn it off:** set `DISABLE_CACHE=1` in `config.env` and restart the app. Nothing is read from or written to the cache.
- **When:** clear or disable it if a data source corrected past data, or to check a report against fresh data.

## How it works

1. Dates are UTC: start at 00:00:00, end at 23:59:59. Each maps to the last block before it.
2. Balances at both blocks come from the archive node, with the conversion rate of staking and savings tokens; transactions, token transfers and staking withdrawals from Etherscan; USD prices from DefiLlama, per contract, so a stablecoin depeg shows up. With all priced tokens, tokens are discovered from the full transfer history; an incomplete history is shown as a coverage gap.
3. Each transaction is classified from the wallet's net change per asset: swap, wrap, conversion, transfer, contract flow, staking withdrawal, failed. A token minted to or burned from the wallet (0x0) is a contract flow, never a transfer between wallets.
4. Cost basis: the engine replays the wallet from its first transaction to the day before the start, so opening lots keep their real cost and date; a quantity the history cannot explain uses the start-date price. Then FIFO, LIFO or average cost. Wrapping ETH into WETH, linked conversions (for example stETH to wstETH) and Uniswap v3 range rebalances are not disposals: the lots carry over with their dates.
5. EUR amounts use the ECB reference rate of each day (the previous fixing on weekends); each lot keeps its EUR cost from its purchase day.
6. Staking and savings tokens use their market quote; if it is missing or unreliable, the underlying price times the rate, labeled "Estimate from conversion rate".
7. DeFi positions are linked by the protocol's mint, burn or event in the same transaction. Aave and Morpho positions are valued at the underlying quote; interest counts only when the index or shares back it, including the interest Aave mints on an aToken transfer. Borrowed funds change the liability, not the external flows. A failed position read shows n/a, never 0.
8. Every asset must reconcile: opening plus flows equals the on-chain closing balance. Differences are shown, never hidden.
9. Inflows are labeled by evidence: beacon withdrawals under 32 ETH as likely staking rewards, 32 ETH or more as returned principal, other contract inflows as unresolved.

```
Net value = Value of tracked assets - Tracked liabilities
Period value change after external and scope flows = Net value at cutoff - Net value at opening - Net external flows
```

## Test

```bash
pnpm test
```

`pnpm typecheck` and `pnpm lint` check types and style. Tests use fixtures and need no API keys. If `examples/consultant/` holds a `report.json` (a saved `/api/report` response), its acceptance checks run too.

## Limits

- Ethereum mainnet only, one wallet at a time (transfers between your own wallets show as external flows).
- Tax summary: calendar years in UTC, no country rules and no tax amounts. Transfers to an exchange or to your own wallets are not sales the app can see (listed apart with the gain they would carry). Coins received from outside cost their value at receipt.
- Cost basis history: up to 20,000 rows per list; beyond it, opening balances use the start-date price. No NFTs.
- Staking withdrawals are split by amount; the validator's status is not checked.
- Conversions are linked only against the verified token contracts: an ETH to rETH deposit, a deposit through a router and an sUSDe cooldown (burn, then unstake from the silo) stay swaps or contract flows.
- Positions: other lending markets, Uniswap v4, Aave repay with aTokens, debt swaps and liquidations stay open questions. A position NFT held by a staking or lending contract is listed as unsupported custody, not counted. Up to 40 Uniswap v3 positions per report, open ones first.
- CoW Swap ETH orders filled together in one settlement, or paying another address, stay flagged contract flows.
