# Bug hunt 3: DeFi positions and liabilities booking (Phase 3)

Act as a senior engineer and auditor of the Crypto Tax app. Find and fix real bugs in the Phase 3 area described in prompt3.md. This prompt covers how DeFi positions are booked and disclosed:
- receipts counted once
- interest and fees
- borrows, repays and liabilities
- the roll-forward and the value bridge
- exposures
- the `positions_checked` coverage
- positions and liabilities on screen, in the PDF and in the CSV

The report stays jurisdiction-neutral: it shows auditable numbers and open questions, and never computes tax.

## Goal
- Find up to 20 real bugs in this area. If there are fewer, report fewer. Never invent, inflate or split a bug to reach the number.
- A bug counts only when you can show it with a failing test or live evidence (see Method).

## Before you start
- Read CLAUDE.md, README.md, lib/docs.ts, the CHANGELOG.md "Fixed" lists and `git log --oneline`, so you do not report a bug that is already fixed.
- Read prompt3.md: it is the spec for this area. The code has moved on in three ways:
  - The ERC-4626 allowlist is in lib/config/staking.ts.
  - Failed protocol checks use the status "unavailable".
  - The CSV schema is past v5.
- Read the pipeline in order: lib/engine/report.ts, positionsReport.ts, positions.ts, normalize.ts, classify.ts, lots.ts, compute.ts, then lib/export/csv.ts, lib/export/pdf.tsx, components/report/ReportView.tsx and ValueBridge.tsx. The types are in lib/types.ts.
- Run `pnpm test`, `pnpm typecheck` and `pnpm lint`, and record the baseline numbers.

## Scope
- **In scope:**
  - lib/engine/positionsReport.ts (`findPositions`: orchestration, caps, coverage, failure flags)
  - lib/engine/positions.ts, booking side: `splitRegistry`, `aaveEntries`, `vaultEntry`, `morphoEntries`, `uniswapEntries`, `matchLinks`, `uniswapStatus`, `custodyNote`
  - The positions, interest, liabilities and "Lending / LP" parts of compute.ts
  - The bridge and the net value headlines
  - Exposures mapped to the underlying
  - positions.csv and liabilities.csv, and the positions section on screen and in the PDF
- **Out of scope:**
  - Reading, decoding and math (the providers, the Morpho and Uniswap math, the log parsers, CoW and the other intents): prompt_defi_fix.md.
  - Plain ERC-20 discovery and prices: prompt1_bug_hunt.md.
  - Staking and savings tokens: prompt2_bug_hunt.md.
- If you find a bug outside scope, list it under "Found outside scope" and do not fix it.

## Leads worth checking
These are hypotheses from a code read, not confirmed bugs. Prove or drop each one, then look beyond them.
- **Boundaries:**
  - Event filters use `> startBlock`. Is an event in the start block or the end block missed or counted twice?
  - Reads at a transfer block return the state at the end of that block. Can liquidity added in that same block be counted twice?
- **Interest and evidence:**
  - Interest inside a transaction only has a lower bound. Does Aave interest stay booked when the period-end evidence read fails?
  - `aaveUnavailable` is set but never read. Does a failed Aave read still show the positions as complete?
- **Discovery of positions:** in core scope, "touched" reserves depend on `discovered`, which holds only the period's transfers. Is an aToken held all period with no transfer missed?
- **Linking:**
  - Do two positions on the same underlying in one transaction unlink the whole transaction?
  - Is an aToken transfer between the user's own wallets booked as a transfer, or as interest?
- **Edge events:**
  - Liquidations: Aave `LiquidationCall`, Morpho `Liquidate`. How are the seized collateral and the burned debt booked?
  - Is a flash loan inside a wallet transaction booked as a borrow and a repay that change the liabilities?
- **Custody:** staked Uniswap NFTs show custodian amounts of 0. Is that an n/a with a disclosure, or a silent 0 in the totals?
- **Invariants:**
  - Does each receipt's roll-forward close?
  - Does the bridge close on net value with liabilities signed correctly?
  - Do exposures sum to the headline?
- **Exports:** do positions.csv, liabilities.csv, the PDF and the screen agree, row for row, on quantities, values, status and asset ids?
- **Untested paths:** `findPositions` end to end, liquidations, flash loans, several positions in one transaction, and boundary events. A missing test is not a bug, but these are where bugs hide.

## What counts as a bug
- **Counts:**
  - a wrong number or classification
  - a receipt counted twice, or not at all
  - a borrow or repay booked as an external flow or a swap
  - interest booked without evidence
  - a silent 0 where n/a is due
  - a crash
  - a mismatch between the screen, the PDF and the CSV
  - a broken invariant: roll-forward, bridge, exposures vs headline
  - a coverage status that claims more than the data supports
- **Does not count:** style, naming, refactors, performance without a wrong result, missing tests on their own, and features beyond prompt3.md.

## Method
1. **Reproduce first.**
   - Write a fixture test in tests/ that fails on the current code. It must not use the network or API keys. See tests/positions.test.tsx, tests/fixtures.ts and tests/helpers.
   - When only real data shows the bug, use live evidence instead. Run the app with `./runWebApp.sh`, call `/api/report`, and record the wallet, dates, scope and the wrong value.
   - Mask API keys and RPC URLs in anything you print or paste.
2. **Fix the root cause** with the smallest change that makes the test pass. Do not refactor around it.
3. **Keep the test.** Re-run the full suite after each fix. A fix that breaks another test is not done.
4. **Check the outputs.** If a fix changes a figure, confirm that the screen, the PDF and the CSV still agree. Re-capture examples/consultant/report.json only if its numbers change, following the README.
5. **Do not fix what you cannot prove.** Put anything you suspect but cannot prove under "Suspected, not proven", with the evidence that would settle it.

## Rules
- Follow CLAUDE.md: no em-dashes, semantic color tokens only, signed-amount colors, CSS tooltips, dates through DatePicker, and README.md and lib/docs.ts kept in sync when behavior changes.
- Never print, commit or push config.env.
- Verify any contract address you touch against the protocol docs and Etherscan.
- Keep the report jurisdiction-neutral.

## Finish with
1. **A bug table**, ordered by severity, with these columns: #, severity, area, file and function, symptom, root cause, fix, test.
   - High: a wrong figure or a crash.
   - Medium: a wrong label or status, or a missing disclosure.
   - Low: a cosmetic issue in an export.
2. **Two lists:** "Suspected, not proven" and "Found outside scope".
3. **Test numbers** before and after.
4. **CHANGELOG.md:** add one short "Fixed" bullet per bug to today's version (CET). If there is no section for today, add a new version dated today with a patch bump. One version per day.
5. **Commit and push.**
   - Commit with a message like "Bug hunt 3: fix N bugs in DeFi booking".
   - Do not stage config.env.
   - Push to GitHub.
