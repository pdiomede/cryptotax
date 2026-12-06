# Phase 1: wider ERC-20 coverage on Ethereum mainnet

Act as the engineer of the Crypto Tax app. Widen the token coverage on Ethereum mainnet without changing the accounting rules, and keep the report jurisdiction-neutral. It shows auditable numbers and open questions; it never computes tax.

## Before you start
- Read CLAUDE.md, README.md, CHANGELOG.md and lib/docs.ts.
- Read the pipeline in order: app/api/report/route.ts, lib/engine/report.ts, normalize.ts, classify.ts, lots.ts, compute.ts, then lib/export/csv.ts, lib/export/pdf.tsx and components/report/*. The types are in lib/types.ts.
- Run `pnpm test`, `pnpm typecheck` and `pnpm lint`, and record the baseline.

## What already exists (reuse it, do not rebuild it)
- **Token config.**
  - Core assets live in `CORE_ASSETS` in lib/config/tokens.ts, keyed by lowercase contract address, or "ETH" for native ether.
  - `CORE_LABEL` and the "N/N tracked asset quantities reconcile" status follow the list length.
  - Icons map by key through `assetIcon()`, never by symbol. On screen, a token without artwork gets a letter circle (`AssetIcon` in components/report/ui.tsx); in the PDF it gets an empty spacer.
- **Data sources.**
  - Etherscan (lib/providers/etherscan.ts): txlist, txlistinternal, tokentx and beacon withdrawals.
  - The archive node, through viem (lib/providers/rpc.ts). `balancesAt` reads `balanceOf` at a block and reports failures in `unread`, never as a silent zero.
  - DefiLlama historical quotes, keyed by `ethereum:<address>` (lib/providers/llama.ts), with the quote time and confidence.
  - Each core stablecoin has its own price ID, so a depeg is already priced at market. Check that no code values a stablecoin at a fixed $1. `STABLE_SYMBOLS` in compute.ts is only for showing swap prices.
- **Universe.** report.ts builds it from the core assets plus tokens seen in the period that have a quote with confidence of at least 0.9.
  - Tokens with only weaker quotes become `unpriced`.
  - Tokens with no quote at all become `spam_or_unlisted`.
  - Both kinds are listed in unpriced_tokens.csv with their `exclusion_reason`.
- **Snapshot, schema version 2.**
  - Every report has a `reportId` (hash of the content), the effective cutoff, block hashes and the partial-period flag.
  - Structured coverage checks feed the data notes, the status tiles and `_manifest.json`.
  - balances.csv already has one row per asset; the totals are in summary.csv.
  - The screen, the PDF and the ZIP all render from one Report object.

## The real gaps to close
1. **New core assets.** Add USDS, USDe, RLUSD and PYUSD to `CORE_ASSETS`, after the original eight, so the label becomes "Core 12 assets".
   - Verify each contract address and its decimals on Etherscan and in the issuer's own docs before adding it. Stop and report if either source disagrees with these expected values:
     - USDS `0xdC035D45d973E3EC169d2276DDab16f1e407384F` (18)
     - USDe `0x4c9EDD5852cd905f086C759E8383e09bff1E68B3` (18)
     - RLUSD `0x8292Bb45bf1Ee4d140127049757C2E0fF06317eD` (18)
     - PYUSD `0x6c3ea9036406852006290770BEdFcAbA0e23A0e8` (6)
   - Price each one by its own `ethereum:<address>` ID, never by symbol and never at a fixed $1.
   - Exposure groups: put USDS, RLUSD and PYUSD in the USD stablecoins group, and build that group's label from its symbols. Give USDe its own "Synthetic dollar (USDe)" group, because it is not backed by fiat reserves.
2. **Asset identity.**
   - Add `chainId: 1` and an `assetId` to `AssetInfo`, in CAIP-19 form: `eip155:1/erc20:<lowercase address>`, and `eip155:1/slip44:60` for native ETH.
   - Keep the internal key and the event ID format unchanged.
   - Add `asset_id` to every CSV that has an asset column, and to the manifest.
3. **Discovery across the full history.**
   - In "all" scope, discover token contracts from `tokentx` from block 0 up to the end block. Keep the period flows from startBlock + 1 as they are, and make the call before the start block cacheable, because that range is settled.
   - Read `balancesAt` at both blocks for every token found, so the report includes:
     - a holding that had no activity in the period
     - an asset that closed at zero
   - Before reading balances, drop tokens whose balance is zero at both blocks and that had no movement in the period, so the RPC load stays bounded.
4. **Incomplete discovery as a coverage gap.**
   - When `Etherscan.list` cannot paginate, or the lifetime discovery fails, keep the report: add a `token_discovery` coverage check with status partial or unavailable, plus a data note. Never let the whole report fail.
   - The period lists must still fail loudly, because the flows depend on them.
5. **Kinds of non-valued assets.** Keep these as distinct statuses, never one "0":
   - zero holding
   - `unpriced` (quotes exist, none reliable)
   - `unsupported` (new reason: a non-standard token, or a `balanceOf` read that keeps failing)
   - `spam_or_unlisted`
   - `out_of_scope`
   Unpriced and unsupported holdings keep their quantities in unpriced_tokens.csv and in the report detail.
6. **Headline label.** Rename the "Opening value" and "Closing value" KPIs and bridge lines to "Value of tracked assets at opening" and "Value of tracked assets at cutoff", on the screen, in the PDF, the CSV, README.md and lib/docs.ts.
7. **Icons.**
   - Map the four new assets by key.
   - Use artwork in public/ only if the user supplied it, and do not download logos. List the missing ones in the final summary.
   - The fallback stays the existing letter circle on screen. In the PDF, replace the empty spacer with a neutral circle, using the semantic tokens.
8. **Schema.** Bump `SCHEMA_VERSION` to 3. List the added columns, the new exclusion reason and the new coverage key in README.md (Exports section), lib/docs.ts and the CHANGELOG.

## Acceptance checks
Write fixture tests in tests/, with no network access and no API keys, for:
- A token held before the start with no activity in the period: listed, opening equals closing, and it reconciles.
- A token fully sold in the period: listed with a closing of 0, with the swap shown.
- A stablecoin priced at 0.97 on one day: valued at the quote, not at $1, with the difference visible in the unrealized line.
- A missing quote: "n/a" plus a coverage entry, never $0.
- Incomplete discovery: the report still builds, the `token_discovery` check is partial, and a data note says so.

Then:
- **The original eight still reconcile.**
  - Re-capture examples/consultant/report.json as the README describes.
  - The example status must read "12/12 tracked asset quantities reconcile". The rows for the original eight must not change in quantity or value.
  - Update tests/example.test.tsx to match.
- **One snapshot, matching exports.** The PDF text and the parsed CSVs from one snapshot carry the same report ID. They must agree on the headline totals, the effective cutoff and every coverage status.
- **Checks.**
  - Render the PDF and look at every page.
  - Check the screen in both themes: contrast of at least 4.5:1, visible focus rings, CSS tooltips only.
  - Run `pnpm test`, `pnpm typecheck` and `pnpm lint`.

## Rules
- Follow CLAUDE.md: no em-dashes, semantic color tokens only, signed-amount colors, CSS tooltips, dates through DatePicker, README and lib/docs.ts kept in sync.
- CHANGELOG: one version per day (CET), with short Added, Changed and Fixed bullets.
- Never print, commit or push config.env. Add any new setting to config.env.example. Commit only when asked.

## Finish with
A short summary of:
- the verified addresses and their sources
- what changed
- the tests run, with their numbers
- the schema changes
- the missing artwork
- the remaining coverage gaps
