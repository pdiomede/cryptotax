# Bug hunt 2: liquid staking and savings tokens (Phase 2)

Act as a senior engineer and auditor of the Crypto Tax app. Find and fix real bugs in the Phase 2 area described in prompt2.md: staking and savings tokens, conversion rates, linked conversions (stake, wrap, deposit, redeem), rebases, rate changes and estimates, and the exports of those figures. The report stays jurisdiction-neutral: it shows auditable numbers and open questions, and never computes tax.

## Goal
- Find up to 20 real bugs in this area. If there are fewer, report fewer. Never invent, inflate or split a bug to reach the number.
- A bug counts only when you can show it with a failing test or live evidence (see Method).

## Before you start
- Read CLAUDE.md, README.md, lib/docs.ts, the CHANGELOG.md "Fixed" lists and `git log --oneline`, so you do not report a bug that is already fixed.
- Read prompt2.md: it is the spec for this area. Note that sUSDS, sUSDe and sDAI now sit under the ERC-4626 vault allowlist.
- Read the pipeline in order: lib/engine/report.ts, normalize.ts, classify.ts, lots.ts, compute.ts, staking.ts, then lib/export/csv.ts, lib/export/pdf.tsx and components/report/*. The types are in lib/types.ts.
- Run `pnpm test`, `pnpm typecheck` and `pnpm lint`, and record the baseline numbers.

## Scope
- **In scope:**
  - lib/config/staking.ts (`STAKING_ASSETS`, `convertVia`, `rateContract`, decimals)
  - lib/engine/staking.ts (`perTokenRate`, `withConversionEstimates`, `explainDifference`, `matchConversion`)
  - lib/providers/rpc.ts (`stakingReadsAt`, `ratio`, `ratioDigits`)
  - The vault branch of `matchLinks` in lib/engine/positions.ts, for the savings vaults
  - The staking, conversion, rebase and rate-change parts of compute.ts and report.ts
  - The `conversion_rates` coverage check
  - staking.csv and conversions.csv, the staking columns in balances.csv, and the staking table on screen and in the PDF
- **Out of scope** (other prompts own these):
  - Plain ERC-20 discovery and prices: prompt1_bug_hunt.md.
  - Aave, Morpho and Uniswap booking: prompt3_bug_hunt.md.
  - DeFi reads and math: prompt_defi_fix.md.
- If you find a bug outside scope, list it under "Found outside scope" and do not fix it.

## Leads worth checking
These are hypotheses from a code read, not confirmed bugs. Prove or drop each one, then look beyond them.
- **Conversion matching:**
  - The burn path of `matchConversion` accepts an underlying that arrives from 0x0. Can an unrelated mint in the same transaction (a reward, an airdrop) be linked as a redeem?
  - Does the vault branch of `matchLinks` check that the underlying leg's counterparty is in `convertVia`?
  - sUSDe cooldown burns shares and sends USDe to the silo. Does it become a transfer out or a disposal instead of a conversion?
  - Can a 1 wei rounding difference between the legs break the link?
- **Rates and differences:**
  - Does `explainDifference` label an unchanged rate as share-rate evidence?
  - Is a falling rate (slashing) handled and tested?
  - The staking table and the roll-forward compute the difference in two different ways. Do they always agree?
  - The rate change is valued with the closing quantity only. Is it wrong when the quantity changed during the period?
  - After a failed rate read, do stETH or eETH estimates still appear as if read?
  - Does the estimate use a midpoint rate without saying so?
  - Does a null quote confidence count as a market quote?
- **Reads:**
  - The `convertToAssets` scaling defaults to 18 decimals. Is it wrong for an underlying with 6 decimals?
  - The `getCode` fallback checks the token instead of the `rateContract`.
  - Share decimals are hard-coded to 18.
  - A failed staking balance read excludes the token as "unsupported". Should it stay listed, with a partial coverage status?
- **Lots and exports:**
  - The conversion ratio can leave dust in the carried lots.
  - In core scope, can a `conversion_out_of_scope` with missing quotes get a zero cost?
  - In balances.csv, staking rows have the status hard-coded to `active` and name DefiLlama as the source when the value is n/a or an estimate.

## What counts as a bug
- **Counts:**
  - a wrong number or classification
  - a silent 0 where n/a is due
  - a crash
  - a conversion booked as a sale, or a sale booked as a conversion
  - yield booked without share evidence
  - a mismatch between the screen, the PDF and the CSV
  - a broken invariant: roll-forward, bridge, lots vs balances
  - a contract misread (decimals, rate direction, block)
  - a coverage status that claims more than the data supports
- **Does not count:** style, naming, refactors, performance without a wrong result, missing tests on their own, and features beyond prompt2.md.

## Method
1. **Reproduce first.**
   - Write a fixture test in tests/ that fails on the current code. It must not use the network or API keys. See tests/staking.test.tsx, tests/fixtures.ts and tests/helpers.
   - When only real data shows the bug, use live evidence instead. Run the app with `./runWebApp.sh`, call `/api/report`, and record the wallet, dates, scope and the wrong value.
   - Mask API keys and RPC URLs in anything you print or paste.
2. **Fix the root cause** with the smallest change that makes the test pass. Do not refactor around it.
3. **Keep the test.** Re-run the full suite after each fix. A fix that breaks another test is not done.
4. **Check the outputs.** If a fix changes a figure, confirm that the screen, the PDF and the CSV still agree. Re-capture examples/consultant/report.json only if its numbers change, following the README.
5. **Do not fix what you cannot prove.** Put anything you suspect but cannot prove under "Suspected, not proven", with the evidence that would settle it.

## Rules
- Follow CLAUDE.md: no em-dashes, semantic color tokens only, signed-amount colors, CSS tooltips, dates through DatePicker, and README.md and lib/docs.ts kept in sync when behavior changes.
- Never print, commit or push config.env.
- Verify any contract address or rate function you touch against the issuer's docs and Etherscan.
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
   - Commit with a message like "Bug hunt 2: fix N bugs in staking and savings tokens".
   - Do not stage config.env.
   - Push to GitHub.
