# Phase 3: DeFi positions (Aave V3, ERC-4626 vaults, Uniswap v3)

Act as the engineer of the Crypto Tax app. Build on Phase 1 (asset IDs, discovery, coverage checks) and Phase 2:
- the CONVERT category with carried cost basis
- conversion rates
- valuation methods
- schema version 4

Keep the report jurisdiction-neutral.

## Before you start
- Read CLAUDE.md, README.md, lib/docs.ts and the pipeline.
- Run the baseline: `pnpm test`, `pnpm typecheck` and `pnpm lint`.
- If Phase 2 is not in the code, stop and say so.

## How the app treats positions today
- **Aave supply.** Sending USDC to Aave and getting aEthUSDC back is a two-leg SWAP flagged by `RECEIPT_TOKEN_PATTERN`.
- **aToken interest.** aTokens match the rebasing symbol pattern, so their interest appears as "Likely yield" rebases.
- **Aave debt tokens.** Mints and burns of `variableDebtEth*` tokens appear in tokentx. If DefiLlama prices them, they enter the universe as assets. Fix this first: they are liabilities.
- **Deposits to unknown contracts.** A one-way deposit to a contract is a provisional OUTFLOW_CONTRACT, and it counts in net external flows.
- **Uniswap v3.** Positions are NFTs, and the app does not fetch NFT transfers.

## Order and verification
Enable the position types in this order, each only after its tests pass:
1. Aave V3 supply and borrow
2. ERC-4626 vaults
3. Uniswap v3 liquidity

Verify each deployment against the protocol's docs and Etherscan before enabling it, and keep the verified addresses and versions in a new lib/config/positions.ts. Expected values, stop if they differ:
- Aave V3 Pool `0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2`. Read the aToken and the variable-debt token of each reserve from `getReserveData` at the block; never match them by symbol.
- Uniswap v3 NonfungiblePositionManager `0xC36442b4a4522E871399CD717aBDD847Ab11FE88` and factory `0x1F98431c8aD98523631AE4a59f267346ea31F984`.
- ERC-4626 vaults: an allowlist only. Verify each vault's `asset()`, `convertToAssets` and `totalAssets`. sUSDS and sUSDe from Phase 2 move under the same allowlist logic.

## What to build
1. **Aave V3.**
   - At both blocks, read the supplied balance (aToken `balanceOf`) and the outstanding borrow (variable-debt token `balanceOf`).
   - Match supply, withdraw, borrow and repay events to the reserve they affect. Use the Pool events in the transaction, or the aToken and debt-token mints and burns.
   - Supply and withdraw become CONVERT moves into and out of the position, with the cost basis carried over.
   - Borrowed funds are not external inflows, and repayments are not external outflows. They change the liability.
   - The growth of the aToken balance is interest income. Label it "Interest on supplied position (evidence: aToken balance)", instead of the generic rebase label.
   - The growth of the debt is interest expense, shown in the liabilities section.
2. **ERC-4626 vaults.**
   - Read shares and `convertToAssets` at both blocks.
   - Label the value "Estimate from conversion rate" unless a reliable market quote exists for the share token.
   - Link deposits and redemptions when the transaction shows the vault mint or burn together with the matching asset leg.
3. **Uniswap v3.**
   - Fetch NFT transfers with Etherscan `tokennfttx`, filtered to the position manager.
   - At both blocks, read `positions(tokenId)` and the pool's `slot0`, and compute the underlying amounts with the standard liquidity math.
   - Report fees only when they can be verified: `tokensOwed`, or a static `collect` call from the owner at that block.
   - If the NFT is held by a staking or farming contract, flag it as "Unsupported custody" in the coverage, together with any valuation gap.
4. **Count each position once.**
   - A receipt token (aToken, vault share, LP NFT) is the position. Do not also count its underlying in the totals.
   - Map the receipt to its underlying only in the exposure groups.
   - Add a test that the total value equals the sum of the positions and the plain holdings, with no double counting.
5. **Assets and liabilities.**
   - Split the headline into "Value of tracked assets", "Tracked liabilities" and "Net value". The value bridge closes on the net value.
   - Liabilities get their own section on the screen, in the PDF, and in liabilities.csv.
   - Add positions.csv (one row per position and block), registered in `_manifest.json`.
   - Bump `SCHEMA_VERSION` to 5.
6. **Disclose what was checked.**
   - Add a `positions_checked` coverage entry per position type: complete, partial or skipped.
   - A contract flow that matches no supported position stays a provisional outflow, with its open question.
7. **Badges.** Show Aave and Uniswap badges only if the user supplied the artwork. Otherwise show a text label.

## Acceptance checks (fixtures, no network)
- **USDC supplied to Aave and later withdrawn with interest:**
  - The supply and withdraw are linked and carry the cost basis.
  - The interest is labelled as such.
  - Net external flows are unchanged.
  - The aEthUSDC and USDC are counted once.
- **A borrow and a repayment:**
  - The liability rises and falls, and the borrowed USDC is not counted as an inflow.
  - Net value reconciles through the bridge.
- **A deposit into and a redemption from a vault:** the legs are linked and the value is labelled as an estimate.
- **One Uniswap v3 position:** underlying amounts at both blocks, verified fees reported separately, and a staked NFT flagged as unsupported custody.
- **An unresolved contract outflow:** still a provisional open question, and still counted in net external flows.
- **Debt tokens:** they never appear as assets, even when the fixture gives them a price.
- **The consultant example:** the original core assets still reconcile.
- **One snapshot, matching exports:** the PDF and CSV agree, including the liabilities and the positions-checked statuses.
- **Checks:** render and inspect the PDF; check both themes; run `pnpm test`, `pnpm typecheck` and `pnpm lint`.

## Rules
- Follow CLAUDE.md.
- Update the CHANGELOG for the day (CET), and keep README.md and lib/docs.ts in sync and short.
- Never touch config.env. Commit only when asked.

## Finish with
A short summary of:
- the supported assets, protocols and versions, with their verified addresses
- the tests run, with their numbers
- the schema changes
- the remaining coverage gaps: other lending markets, Uniswap v4, staked positions in custody, transfers between the user's own wallets, cost basis from before the start date
