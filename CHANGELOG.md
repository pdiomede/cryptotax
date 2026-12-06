# Changelog

All notable changes to this project are documented in this file. One version per day (CET), following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.0.1] - 2026-12-06

### Added

- Wallet report for one Ethereum wallet over a UTC date range: balances, roll-forward, value bridge, swaps with FIFO P&L, external flows, review items, gas, other tokens and ledger.
- Scope switch: core 8 assets (ETH, WETH, USDC, USDT, DAI, EURC, WBTC, cbBTC) or all priced tokens; rebasing tokens flagged as likely yield.
- DAI and EURC as core assets, with a EUR stablecoins exposure line.
- Coin logos in the report tables and the PDF, including USDS, USDe, RLUSD and PYUSD.
- Core assets tooltip listing each coin with its logo.
- "Last 7 days" quick range.
- GitHub button in the header that opens the source repository in a new tab.
- USDS, USDe, RLUSD and PYUSD as core assets (core 12), verified against on-chain data and issuer sources; USDe in its own "Synthetic dollar" exposure line.
- Chain id and CAIP-19 asset id per asset, `asset_id` column in the CSV files.
- Full-history token discovery for all priced tokens: holdings with no activity in the period are listed; a `token_discovery` coverage check flags an incomplete history.
- `unsupported` exclusion reason and transfer-derived quantities for excluded tokens.
- Staking and savings tokens (stETH, wstETH, rETH, eETH, weETH, sUSDS, sUSDe) in their own group, with conversion rates and shares read at both blocks and a `conversion_rates` coverage check.
- Rebases labeled only with share evidence (stETH, eETH); rate changes for wstETH, rETH, weETH, sUSDS and sUSDe.
- Linked conversions (stake, wrap, deposit, redeem) that carry the FIFO basis with no swap result, each with an open question.
- Valuation method per token: market quote, or "Estimate from conversion rate" when the quote is missing or unreliable.
- `staking.csv`, `conversions.csv` and `movement_type`, `valuation_method`, `conversion_rate`, `underlying_qty` columns (CSV schema v4).
- DeFi positions (verified addresses): Aave V3 supply and borrow, ERC-4626 vaults (allowlist plus MetaMorpho and Morpho Vault V2 from their factories), Morpho Blue markets (supply, collateral, borrow) and Uniswap v3 liquidity.
- Receipts (aToken, vault share, market position, LP side) counted once; mapped to the underlying only in exposures.
- Interest on supplied positions and on debt backed by share evidence; Uniswap v3 fees only when verified, uncollected fees shown but not counted.
- Liabilities: borrows and repays change the debt, not external flows; debt tokens are never assets.
- Headlines "Value of tracked assets", "Tracked liabilities" and "Net value"; the bridge closes on net value.
- DeFi positions and liabilities section on screen and in the PDF; `positions.csv`, `liabilities.csv`, `positions_checked` coverage per protocol, staked NFTs flagged as unsupported custody (CSV schema v5).
- CSV (per table or ZIP) and PDF exports.
- Report ID on screen, every PDF page and every CSV file; JSON snapshot in the CSV and AI ZIP exports.
- Effective cutoff, block hashes and a "Partial period" header for periods that end today.
- Page one statuses (quantities, classification, data coverage) and an Open questions list with the question to answer.
- Inflows split by evidence: likely staking rewards, returned principal, unresolved.
- Swap results labeled by basis (period or in-period) with a note when the historical basis is unavailable.
- `manifest.json` with file roles, row counts, figure sources and coverage checks; `fees.csv` and `exposures.csv`.
- Ledger event ids referenced by swaps, flows, fees and open questions; price source and time, basis source, classification and exclusion columns.
- `runWebApp.sh` launcher: installs missing dependencies, frees the port from an older copy of the app, starts the dev or production server.
- `PORT_NUMBER` setting shared by the launcher and the app; optional `SITE_URL` for social preview links.
- SEO and social preview tags (Open Graph, Twitter card, structured data) with the Crypto Tax social image.
- "Using cache" guide in the README.
- Online docs page with search (`/` or Cmd/Ctrl+K) and table of contents, opened in a new tab from the help icon.
- Calendar date picker with month and year views, range highlight and keyboard support.
- Light and dark mode, footer with version and author link, unit tests.
- Tax summary, first in the report and on page two of the PDF: realized gains and losses per calendar year by kind and holding period, income, costs, outflows with unknown treatment, cash-out at cutoff and cost basis sources, in USD and EUR.
- Cost basis replayed from the wallet's full history (cached), with FIFO, LIFO or average cost in the form; `basis_history` coverage check.
- EUR at the daily ECB reference rate, each lot keeping its EUR cost from its purchase day; `fx_rates` coverage check.
- `tax_summary.csv`, `disposals.csv` (one row per lot slice) and `income.csv` (CSV schema v6).
- CoW Swap ETH orders linked from placement to fill or refund and booked as one swap; `intent_orders` coverage check.
- UniswapX, 1inch Fusion and CoW Swap EthFlow venues; solver fills note that the wallet paid no gas.
- AI ZIP Export: the report JSON plus `AI_GUIDE.md`, a guide generated for the report that explains every field, how the figures tie together and the data limits, for analysis with an AI assistant.
- Lot book at opening and cutoff (cost, acquired date, holding period, unrealized gain) and the daily ECB rates in the JSON, with `lots.csv` and `fx_rates.csv` (schema v7).
- CSS icons on the AI ZIP, CSV ZIP and PDF export buttons.
- Bug-hunt prompts for phases 1 to 3 and for DeFi position data: `prompt1_bug_hunt.md`, `prompt2_bug_hunt.md`, `prompt3_bug_hunt.md`, `prompt_defi_fix.md`.

### Changed

- Renamed to Crypto Tax, with the new logo in the header, favicon and PDF.
- Brand palette for light and dark mode, contrast checked at 4.5:1 or more, visible focus rings.
- External flows labeled in blue; amounts show explicit plus and minus signs in green and red, zero stays neutral.
- Tooltips rendered in CSS.
- Intro cards moved from the home screen to the docs page.
- "Totals include" is now a pill switcher with arrow key support.
- Report section bar restyled as a menu bar that highlights the current section.
- "Last 30 days" now spans exactly 30 days, today included.
- "Investment result" renamed "Period value change after external and scope flows".
- USD kept at full precision in the snapshot and CSV, rounded only for display; amounts under one cent show as "<$0.01".
- CSV schema v2: snake_case headers, one grain per file, data notes as structured coverage checks.
- PDF: inactive assets, exposures, coverage checks and ledger moved to an appendix.
- Headline values renamed "Value of tracked assets at opening" and "at cutoff"; CSV schema v3.
- Excluded tokens shown as a table with reason and quantities; tokens without artwork get a letter icon in the PDF too.
- Roll-forward column "Wrap/unwrap" renamed "Wrap/convert"; the all priced tokens tooltip lists the staking and savings tokens.
- sUSDS and sUSDe moved under the ERC-4626 vault allowlist, with sDAI added.
- Roll-forward gets a "Lending / LP" column (interest, fees, borrow net, rebalance; split in the CSV).
- Tiny quantities in the PDF use exponent form so they fit their column.
- "FIFO cost" wording replaced by the chosen cost basis method; `fifo_cost_usd` renamed `cost_basis_usd` in `transfers.csv`.
- Value bridge adds the unrealized P&L already accrued at opening when history lots are used.
- README schema history condensed.
- "Download snapshot (JSON)" replaced by AI ZIP Export.

### Fixed

- Light border around the header logo in dark mode (logo now has transparent corners).
- Clicking Method in the menu bar now shows its title instead of stopping short.
- Clicking a menu bar item now shows only that section, with no part of the previous one under the bar.
- Reports starting on 2015-07-30 (before block 1) no longer fail.
- API rejects impossible dates (like 2025-02-30) and future end dates instead of shifting them.
- A failed build no longer leaves the previous report and its exports on screen.
- Changing the wallet, dates or scope now flags the report as out of date, with an Update button.
- A transaction sent to the wallet itself is a self transfer, not an approval.
- Swap volume excludes swaps with no asset in the report scope.
- CSV cells that start like a formula (for example spam token names) are neutralized for spreadsheets.
- A failed archive-node balance read now shows a warning instead of a silent zero balance.
- An invalid `ETHERSCAN_RPS` value no longer turns off rate limiting.
- Docs page balance section lists all 8 core assets and the EUR stablecoins line.
- A missing price now shows n/a with a coverage note instead of $0.00.
- An Etherscan failure during token discovery no longer fails the report; a non-core token whose balance cannot be read is excluded as unsupported instead of counted as 0.
- Zero-value and spoofed spam transfers no longer count as activity or as negative quantities.
- Other tokens without a price at a boundary show n/a instead of $0.00.
- A stETH balance change without share evidence is no longer booked as yield: it stays an unreconciled difference with an open question.
- Aave and Morpho deposits, withdrawals, borrows and repays are no longer swaps or provisional contract flows.
- Debt tokens of unverified lending markets are excluded as unsupported instead of counted as assets.
- Internal ETH in a transaction sent by a solver now sorts in its block.
- Cancelled CoW Swap ETH orders return their ETH instead of showing a contract outflow and an inflow.
- `asset_id` and `token_address` of Morpho and Uniswap v3 position keys in every CSV use the position id, never a fake ERC-20 id.
- `balances.csv` and `staking.csv` name no price source for a row with no price.
- `manifest.json` lists the chain id and the asset id of every asset key.
- An exposure line with an unpriced holding shows n/a instead of $0.00.
- Rebasing tokens are matched by contract address only, so a spam token named like an aToken books no yield.
- Token discovery with no history row loaded is unavailable, not partial.
- A token whose balance cannot be read no longer shows negative transfer-derived quantities.
- A lot with no price when it entered has an unknown basis instead of a period or received lot at $0.
- A swap with no price on either side posts no fake loss; its cost basis carries to what was received.
- A falling stETH or eETH share rate (slashing) is a loss, no longer booked as rewards income or "likely yield".
- An sUSDe cooldown, and any token minted to or burned from the wallet, is a contract flow instead of a transfer to a wallet.
- Vault deposits and redeems are linked only against the vault itself: a router or wallet leg stays a swap.
- A staking token whose balance read fails stays listed with a warning instead of being excluded, so its conversions stay linked.
- A vault keeps its exposure line after a failed rate read: value counted, quantity n/a.
- A lot converted into scope with no price has an unknown basis instead of a $0 acquired lot.
- A vault with a failed rate read is valued at its quote in the positions table, as in the staking table.
- The tax summary rate change shows n/a when a value is missing, never $0.
- No sub-wei lots are left after conversions.
- The stETH and eETH rate reads "per share" in the PDF; `balances.csv` gives the rate per token.
- `balances.csv` names both valuation methods when the opening is an estimate and the closing a market quote.
- A failed position read (Morpho collateral or debt, Uniswap side) shows n/a in positions, liabilities and exposures, never $0.
- The interest Aave mints on an aToken transfer is booked as interest; the transfer shows its full amount and the balance reconciles.
- An Aave position whose balance read fails shows "Read failed", no longer "Not held" at $0.
- An Aave position whose index read fails keeps its value in the positions table and exposures, as in the totals.
- A Uniswap v3 range rebalance carries the lots with their dates and sources instead of new lots bought that day.
- Borrowed funds and interest with no price get an unknown basis instead of a known $0 cost.
- The PDF liabilities table names the price column "Price effect", as on screen.
- An Aave batch that supplies and borrows (or withdraws and repays) the same asset is linked, no longer a swap with a made-up gain.
