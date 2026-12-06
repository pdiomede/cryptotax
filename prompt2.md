# Phase 2: liquid staking and savings tokens

Act as the engineer of the Crypto Tax app. Build on Phase 1:
- the CAIP-19 asset IDs
- token discovery across the full history
- the `token_discovery` coverage check
- the "Value of tracked assets" headlines
- schema version 3

Keep the report jurisdiction-neutral: it never decides whether a wrap, stake or rebase is taxable. It shows the evidence and flags the question.

## Before you start
- Read CLAUDE.md, README.md, lib/docs.ts and the pipeline (report.ts, classify.ts, lots.ts, compute.ts, the exports).
- Run the baseline: `pnpm test`, `pnpm typecheck` and `pnpm lint`.
- If Phase 1 is not in the code (no `assetId`, or `SCHEMA_VERSION` below 3), stop and say so.

## How the app treats these tokens today
- `REBASING_ADDRESSES` in lib/config/tokens.ts lists stETH and eETH. For a rebasing token, compute.ts books any balance difference that the transfers do not explain as a rebase. That line is labelled "Likely yield", with a review item when it is $0.01 or more. Nothing proves that the difference is yield.
- Only ETH to WETH counts as a wrap. classify.ts marks it WRAP or UNWRAP, and compute.ts carries the cost basis over with `book.addSlices`.
  - Every other two-leg transaction is a SWAP with a gain or loss, flagged as a possible receipt token by `RECEIPT_TOKEN_PATTERN`.
  - So stETH to wstETH, ETH to rETH, or USDS to sUSDS shows up today as a disposal.
- All of these tokens are non-core today, so they appear only in "all" scope, priced at DefiLlama market quotes.

## Scope and order
Enable one token at a time, and only after its tests pass. Use this order:
1. stETH, then wstETH
2. rETH
3. eETH, then weETH
4. sUSDS
5. sUSDe

Keep them in a new `STAKING_ASSETS` registry in lib/config/, outside the core list, and show them in their own "Staking and savings tokens" scope group.

Verify each address, and the read method it uses, against the protocol's docs and Etherscan before enabling it. Expected values, stop if they differ:
- stETH `0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84`: `sharesOf`, `getPooledEthByShares`
- wstETH `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`: `stEthPerToken`
- rETH `0xae78736Cd615f374D3085123A210448E74Fc6393`: `getExchangeRate`
- eETH `0x35fA164735182de50811E8e2E824cFb9B6118ac2`: share-based, verify the share getter
- weETH `0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee`: `getRate`
- sUSDS `0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD`: ERC-4626 `convertToAssets`
- sUSDe `0x9D39A5DE30e57443BfF2A8307A4256c8797A3497`: ERC-4626 `convertToAssets`. Note the cooldown: shares locked in cooldown are not the wallet's balance.

## What to build
1. **Reads at both blocks.** Read through the archive node, next to `balancesAt` in lib/providers/rpc.ts:
   - token quantity
   - shares, for stETH and eETH
   - underlying per token
   A failed read goes to a `conversion_rates` coverage check, never to a silent 0.
2. **Separate facts in the snapshot.** For each asset and each block, store:
   - token quantity
   - underlying asset and underlying quantity
   - conversion rate
   - rate source (the contract and method)
   - valuation source: `market_quote` (DefiLlama for the token itself) or `conversion_estimate` (underlying quantity times the underlying's quote)
   Prefer the market quote. Use the conversion estimate only when the quote is missing or below 0.9 confidence, and label it "Estimate from conversion rate" on screen, in the PDF and in the CSV.
3. **Three kinds of movement per asset.** Show them in the roll-forward and in a new staking.csv:
   - **Quantity change from transfers:** what the transfer legs already explain.
   - **Rebase:** for stETH and eETH, a change in balance while the share count is unchanged. Compute it from the shares and the rate at both blocks. Label it "Rebase (evidence: shares unchanged)" only when the share reads support it. Absorb the 1-2 wei rounding that comes with each stETH transfer, and say so in the method notes.
   - **Change in what a share is worth:** for wstETH, rETH, weETH, sUSDS and sUSDe, the shares stay fixed and the underlying per share moves. This is not a quantity change. Show it as an underlying-exposure change next to the market price change.
   A difference that none of these explains stays an "Unreconciled difference" with a review item.
4. **Linked conversions.**
   - Add a CONVERT category in classify.ts for transactions that match a verified pattern: wrap or unwrap stETH and wstETH, eETH and weETH, deposit or redeem sUSDS and sUSDe, stake ETH to stETH, rETH or eETH.
   - A transaction matches only when the counterparty is the verified contract and the legs are a mint or burn against that contract.
   - Model the booking on the WETH WRAP case: carry the FIFO slices over with `book.addSlices` and post no swap result.
   - List conversions in their own table and CSV, with both event IDs, and add the review question "Conversion between representations of the same underlying: confirm how your jurisdiction treats it".
   - A transaction that does not match the pattern stays a SWAP or a provisional contract flow.
5. **Exports.**
   - Add to ledger.csv and balances.csv: `movement_type` (transfer, rebase, conversion, rate_change), `valuation_method`, `conversion_rate`, `underlying_qty`.
   - New staking.csv and conversions.csv, registered in `_manifest.json` with their roles and figure sources.
   - Show the same facts in the PDF and on the screen.
   - Bump `SCHEMA_VERSION` to 4.
6. **Icons.** Map by key, and use only artwork the user supplied. Otherwise use the Phase 1 fallback.

## Acceptance checks (fixtures, no network)
- **stETH rebase with no transfer:** the shares are unchanged and the balance goes up. This shows as a rebase backed by evidence, and the quantities reconcile.
- **wstETH with unchanged shares:** the quantity change is 0, while the underlying stETH grows with `stEthPerToken`. The movement is shown as a rate change, not a rebase.
- **A supported wrap and a redeem:** the legs are linked, the cost basis is carried over, there is no swap result, and the net external flows are unchanged.
- **sUSDS:** the conversion rate goes up across the period. The underlying exposure change is reported, and the closing value uses the market quote, or the labelled estimate when the quote is missing.
- **A missing historical rate:** the `conversion_rates` check is partial, the value shows "n/a", and the review item stays open.
- **The explained movements add up:** for every asset, opening + transfers + rebase + conversions equals the closing balance in the snapshot.
- **The original core assets** still reconcile on the consultant example.
- **One snapshot, matching exports:** the PDF and CSV agree.
- **Checks:** render and inspect the PDF; check both themes; run `pnpm test`, `pnpm typecheck` and `pnpm lint`.

## Rules
- Follow CLAUDE.md.
- Update the CHANGELOG for the day (CET), and keep README.md and lib/docs.ts in sync and short.
- Never touch config.env. Commit only when asked.

## Finish with
A short summary of:
- the assets enabled, with their verified addresses and methods
- any assets left disabled, and why
- the tests run
- the schema changes
- the remaining gaps
