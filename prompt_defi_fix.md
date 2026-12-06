# DeFi fix: retrieving and calculating DeFi position data

Act as a senior engineer and auditor of the Crypto Tax app. Find and fix real bugs in how the app retrieves, decodes and calculates the data of every DeFi position it supports:
- Aave V3 supply and borrow
- ERC-4626 vaults: the allowlist, MetaMorpho and Morpho Vault V2
- Morpho Blue markets
- Uniswap v3 liquidity
- Intent swaps: CoW Swap (including EthFlow ETH orders), UniswapX and 1inch Fusion

The report stays jurisdiction-neutral: it shows auditable numbers and open questions, and never computes tax.

## Goal
- Find up to 20 real bugs across these protocols. If there are fewer, report fewer. Never invent, inflate or split a bug to reach the number.
- A bug counts only when you can show it with a failing test or live evidence (see Method).

## Before you start
- Read CLAUDE.md, README.md, lib/docs.ts, the CHANGELOG.md "Fixed" lists and `git log --oneline`, so you do not report a bug that is already fixed.
- Read prompt3.md (the DeFi spec) and the intent swap part of the Phase 4 commit (`git show 020df25 --stat`).
- Read the protocol code:
  - lib/config/positions.ts and lib/config/venues.ts
  - lib/providers/positions.ts
  - lib/engine/positionsReport.ts, positions.ts, morpho.ts, uniswap.ts and intents.ts
  - how compute.ts uses their output
  - the types in lib/types.ts
- Run `pnpm test`, `pnpm typecheck` and `pnpm lint`, and record the baseline numbers.

## Scope
- **In scope:**
  - lib/providers/positions.ts: `aaveReserves`, `morphoVaults`, `morphoParams`, `morphoReadsAt`, `tokenMeta`, `uniswapReadsAt`, the `retry` and chunk helpers
  - lib/engine/morpho.ts: `toAssetsDown`, `toAssetsUp`, `toSharesDown`, `wTaylorCompounded`, `expectedMarket`, `assetsPerShare`
  - lib/engine/uniswap.ts: `sqrtRatioAtTick`, `amountsForLiquidity`
  - lib/engine/positions.ts, reading side: `isDebtLike`, `parseMorphoLogs`, `morphoMovements`, `parseUniswapLogs`, `uniswapMovements`, `uniswapQty`
  - lib/engine/intents.ts: `cowOrderUid`, `intentCandidates`, `readReceipts`, `venueFromLogs`, `applyIntents`
  - The ABIs, event topics, decimals, block numbers and contract addresses these use
- **Out of scope:**
  - Booking and disclosure (receipts counted once, liabilities, the bridge, positions.csv and liabilities.csv, the `positions_checked` wording): prompt3_bug_hunt.md.
  - Plain ERC-20 discovery and prices: prompt1_bug_hunt.md.
  - Staking and savings tokens: prompt2_bug_hunt.md.
- If you find a bug outside scope, list it under "Found outside scope" and do not fix it.

## Leads worth checking
These are hypotheses from a code read, not confirmed bugs. Prove or drop each one, then look beyond them.
- **Aave V3:**
  - The start-block reserve read swallows every error. Does a failed read become a zero opening position?
  - The balance is `scaledBalanceOf` times the normalized index (ray). Is the ray math rounded as the contract rounds it, and is the interest per event right for supply and for debt?
  - Is a reserve listed during the period picked up?
  - Are a liquidation and an aToken transfer read from the right events?
- **ERC-4626, MetaMorpho and Vault V2:**
  - A failed `isVaultV2` read silently becomes false. Is a real Vault V2 then missed?
  - When the vault candidates exceed the 300 cap (`MAX_VAULT_CHECKS`), is that disclosed?
  - `tokenMeta` has no retry. Does one transient node error drop a vault?
  - Is `convertToAssets` read at the right block and scaled with the right decimals?
- **Morpho Blue:**
  - Is the interest rounding per event right? Borrow shares round up, supply shares round down.
  - Does `wTaylorCompounded` between the last market update and the read block match the on-chain accrual?
  - Does a failed `morphoReadsAt` read count as 0 instead of n/a?
  - Are the market parameters from `morphoParams` (loan token, collateral token, decimals) applied to the right side?
- **Uniswap v3:**
  - `(amount * L) / dL` amplifies rounding when `dL` is small.
  - `ownerOf` errors are not added to `failed`.
  - Positions minted and burned within the period get no registry entry. Where do their principal and fees go?
  - Is principal removed before the start (tokensOwed at the start) booked as fees?
  - Is owed principal counted twice, once in tokensOwed after `DecreaseLiquidity` and again in `Collect`?
  - The 40-position cap (`MAX_UNISWAP_POSITIONS`) keeps the latest 40 ids. Can an older position that is still open be dropped from the totals? Does the cut lower the coverage status, or does it only add a message?
  - Do the fee growth differences wrap modulo 2^256 when ticks are crossed?
- **CoW Swap and other intents:**
  - partial fills
  - two of the wallet's orders in one settlement
  - other users' trades in the same settlement raising false "fill outside" flags
  - an unpriced buy token, or a custom receiver that is not the wallet
  - placements from a smart account: `intentCandidates` expects `tx.to` to be EthFlow, but a Safe or 4337 wallet calls through a module
  - refunds read only when the placement is in the period
  - orders that straddle the start or the history boundary
  - the receipt cap (`MAX_RECEIPTS`) and the caching of unsettled receipts
  - `venueFromLogs` for UniswapX and 1inch Fusion fills
- **Shared:**
  - `isDebtLike` matches `/debt/i`. Can it flag a non-debt token, or miss a debt token?
  - Which errors does each `retry` helper retry, and which ones surface as a failed read?
  - Every address in lib/config/positions.ts and lib/config/venues.ts must match the official deployment pages.

## What counts as a bug
- **Counts:**
  - a wrong quantity, interest, fee or debt figure
  - a rounding direction that differs from the contract
  - wrong decimals or the wrong block
  - a failed read that turns into 0, or into a "complete" status
  - an event decoded from the wrong topic or field
  - a wrong or unverified contract address
  - an order linked to the wrong fill or refund
  - a crash
  - a cap or skip that is not disclosed
- **Does not count:** style, naming, refactors, performance without a wrong result, missing tests on their own, and protocols or chains the app does not claim to support.

## Method
1. **Reproduce first.**
   - Write a fixture test in tests/ that fails on the current code. It must not use the network or API keys. Use recorded logs and reads in the style of tests/positions.test.tsx and tests/intents.test.tsx.
   - For math, compare against the contract's own formula: the Aave WadRayMath, the Morpho SharesMathLib, and the Uniswap TickMath and LiquidityAmounts.
   - When only real data shows the bug, use live evidence instead:
     - Run the app with `./runWebApp.sh` and call `/api/report`, or read the contract at the block through the archive node.
     - Record the wallet, block, position id and the wrong value.
     - Mask API keys and RPC URLs in anything you print or paste.
2. **Fix the root cause** with the smallest change that makes the test pass. Do not refactor around it.
3. **Keep the test.** Re-run the full suite after each fix. A fix that breaks another test is not done.
4. **Check the outputs.** If a fix changes a figure, confirm that the screen, the PDF and the CSV still agree. Re-capture examples/consultant/report.json only if its numbers change, following the README.
5. **Do not fix what you cannot prove.** Put anything you suspect but cannot prove under "Suspected, not proven", with the evidence that would settle it.

## Rules
- Follow CLAUDE.md: no em-dashes, semantic color tokens only, signed-amount colors, CSS tooltips, and README.md and lib/docs.ts kept in sync when behavior changes.
- Never print, commit or push config.env.
- Verify every contract address you add or change against the protocol's official docs and Etherscan. Stop and report if they disagree.
- Keep the report jurisdiction-neutral.

## Finish with
1. **A bug table**, ordered by severity, with these columns: #, severity, protocol, file and function, symptom, root cause, fix, test.
   - High: a wrong figure or a crash.
   - Medium: a wrong status or a missing disclosure.
   - Low: a cosmetic issue in an export.
2. **Two lists:** "Suspected, not proven" and "Found outside scope".
3. **Test numbers** before and after.
4. **CHANGELOG.md:** add one short "Fixed" bullet per bug to today's version (CET). If there is no section for today, add a new version dated today with a patch bump. One version per day.
5. **Commit and push.**
   - Commit with a message like "DeFi fix: N bugs in position data and math".
   - Do not stage config.env.
   - Push to GitHub.
