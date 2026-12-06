# Bug hunt 1: wider ERC-20 coverage (Phase 1)

Act as a senior engineer and auditor of the Crypto Tax app. Find and fix real bugs in the Phase 1 area described in prompt1.md: token discovery, Etherscan lists, prices, valuation, exclusions, exposures, asset ids and the exports of those figures. The report stays jurisdiction-neutral: it shows auditable numbers and open questions, and never computes tax.

## Goal
- Find up to 20 real bugs in this area. If there are fewer, report fewer. Never invent, inflate or split a bug to reach the number.
- A bug counts only when you can show it with a failing test or live evidence (see Method).

## Before you start
- Read CLAUDE.md, README.md, lib/docs.ts, the CHANGELOG.md "Fixed" lists and `git log --oneline`, so you do not report a bug that is already fixed.
- Read prompt1.md: it is the spec for this area. A gap against it is a bug; a feature it does not ask for is not.
- Read the pipeline in order: app/api/report/route.ts, lib/engine/report.ts, normalize.ts, classify.ts, discovery.ts, lots.ts, compute.ts, then lib/export/csv.ts, lib/export/pdf.tsx and components/report/*. The types are in lib/types.ts.
- Run `pnpm test`, `pnpm typecheck` and `pnpm lint`, and record the baseline numbers.

## Scope
- **In scope:**
  - lib/providers/etherscan.ts (`Etherscan.list`, `txlist`, `tokentx`, paging and caching)
  - lib/providers/llama.ts (`bucket`, `fetchPrices`)
  - lib/providers/cache.ts
  - lib/providers/rpc.ts (`balancesAt`)
  - lib/engine/discovery.ts (`discoverTokens`, `isCandidate`, `splitByPrice`, `discoveryCoverage`)
  - lib/config/tokens.ts (`CORE_ASSETS`, `EXPOSURE_GROUPS`, `STABLE_SYMBOLS`, `isRebasing`, price ids)
  - The universe, valuation, opening lots, exposures and `unpriced_tokens` parts of lib/engine/compute.ts and report.ts
  - The matching rows in the CSV files, the PDF and the screen
- **Out of scope** (other prompts own these):
  - Staking and savings tokens: prompt2_bug_hunt.md.
  - DeFi position booking: prompt3_bug_hunt.md.
  - DeFi reads and math: prompt_defi_fix.md.
  - The tax summary, unless it receives a wrong input from this area.
- If you find a bug outside scope, list it under "Found outside scope" and do not fix it.

## Leads worth checking
These are hypotheses from a code read, not confirmed bugs. Prove or drop each one, then look beyond them.
- **Etherscan lists:**
  - What happens at exactly 10,000 rows?
  - What happens when the last block of a page is dropped and read again? Can rows be lost or counted twice?
  - Is `maxRows` checked only per page?
  - Empty results are cached. Can a recent window be cached as empty before Etherscan has indexed it, because the settle window is shorter than the indexing lag?
- **Discovery:**
  - Symbol and decimals come from the first transfer row. What if that row is a spoof?
  - Can `isCandidate`, which uses transfer-derived quantities, drop a token that has a real balance?
  - `isRebasing` matches by symbol. Can a spam token named like an aToken be booked as "Likely yield"?
  - Can `discoveryCoverage` ever return "unavailable" when the lifetime discovery fails?
- **Prices:**
  - `bucket` uses `Math.round`. Does 23:59:59 round into the next day?
  - Can the ±2h search window value a closing balance with a quote taken after the cutoff?
  - A null price is cached for good. Does a temporary DefiLlama gap become a permanent n/a?
  - Does a single 4xx from DefiLlama fail the whole report?
  - Weak quotes (confidence below 0.9) are excluded from the universe. Do they still value flows at other timestamps?
- **Balances and valuation:**
  - The ETH `getBalance` in `balancesAt` is not guarded like `balanceOf`. Does a node error fail the report, or become a silent 0?
  - Does a missing start price give the opening lot a zero cost basis?
  - Do exposures turn an n/a value into 0 in the group totals?
  - `STABLE_SYMBOLS` decides the disposal kind by symbol. Can a spam "USDC" turn a sale into `swap_to_stable`?
  - Is the `unpriced_tokens` coverage check always "complete", even when quantities could not be read?
- **Identity and exports:**
  - Do the synthetic keys (`morpho:...`, `univ3:...`) produce invalid CAIP-19 `asset_id` values in the ledger, roll-forward or income rows?
  - Does balances.csv always name DefiLlama as the price source, even for estimates or n/a values?
  - The PDF shows at most 40 excluded tokens. Is the cut disclosed?
  - Does manifest.json carry the asset ids that prompt1.md asks for?

## What counts as a bug
- **Counts:**
  - a wrong number or classification
  - a silent 0 where n/a is due
  - a crash or a failed report that should have degraded to a coverage gap
  - a mismatch between the screen, the PDF and the CSV
  - a broken invariant: roll-forward, bridge, lots vs balances, reportId
  - a contract or API misread
  - a coverage status that claims more than the data supports
- **Does not count:** style, naming, refactors, performance without a wrong result, missing tests on their own, and features beyond prompt1.md.

## Method
1. **Reproduce first.**
   - Write a fixture test in tests/ that fails on the current code. It must not use the network or API keys. See tests/fixtures.ts and tests/helpers.
   - When only real data shows the bug, use live evidence instead. Run the app with `./runWebApp.sh`, call `/api/report`, and record the wallet, dates, scope and the wrong value.
   - Mask API keys and RPC URLs in anything you print or paste.
2. **Fix the root cause** with the smallest change that makes the test pass. Do not refactor around it.
3. **Keep the test.** Re-run the full suite after each fix. A fix that breaks another test is not done.
4. **Check the outputs.** If a fix changes a figure, confirm that the screen, the PDF and the CSV still agree. Re-capture examples/consultant/report.json only if its numbers change, following the README.
5. **Do not fix what you cannot prove.** Put anything you suspect but cannot prove under "Suspected, not proven", with the evidence that would settle it.

## Rules
- Follow CLAUDE.md: no em-dashes, semantic color tokens only, signed-amount colors, CSS tooltips, dates through DatePicker, and README.md and lib/docs.ts kept in sync when behavior changes.
- Never print, commit or push config.env.
- Verify any contract address you touch against the issuer's docs and Etherscan.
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
   - Commit with a message like "Bug hunt 1: fix N bugs in ERC-20 coverage".
   - Do not stage config.env.
   - Push to GitHub.
