// DeFi position protocols on Ethereum mainnet. Every address below was verified on
// 2026-12-06 against the protocol's own docs or address book and read on-chain
// (code present, the identity calls listed next to each one). Stop and re-verify
// before changing any of them.

/** Aave V3 Ethereum Core market. Source: bgd-labs/aave-address-book AaveV3Ethereum.sol. */
export const AAVE_V3 = {
  protocol: "Aave V3",
  /** Pool proxy. On-chain: POOL_REVISION 12, ADDRESSES_PROVIDER below, getReservesList 68 reserves. */
  pool: "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2",
  addressesProvider: "0x2f39d218133afab8f2b819b1066c7e434ad94e9e",
  revision: 12,
  /** WrappedTokenGatewayV3: supplies, withdraws, borrows and repays ETH for the user (getWETHAddress = WETH). */
  wethGateway: "0xd01607c3c5ecaba394d8be377a08590149325722",
  /**
   * Earlier WrappedTokenGatewayV3 deployments of the same market, still in use: aave-address-book WETH_GATEWAY in
   * npm 1.10.0 to 2.10.0, 3.0.0 to 3.6.0 and 4.0.0. On-chain: owner() is the Aave governance executor
   * 0x5300a1a1...192a (as for the current one) and getWETHAddress() is WETH; Etherscan: verified WrappedTokenGatewayV3.
   */
  wethGatewaysPast: ["0xd322a49006fc828f9b5b37ab215f99b4e5cab19c", "0x893411580e590d62ddbca8a703d61cc4a8c7b2b9", "0xa434d495249abe33e031fe71a969b81f3c07950d"],
} as const;

/** Morpho Blue and its vaults. Source: docs.morpho.org/developers/contracts/addresses. */
export const MORPHO = {
  protocol: "Morpho Blue",
  blue: "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb",
  /** First block with Morpho Blue code: earlier blocks have no positions to read or events to fetch. */
  deployBlock: 18883124,
  adaptiveCurveIrm: "0x870ac11d48b15db9a138cf899d20f13f79ba00bc",
  /** MetaMorpho factories v1.0 and v1.1 (isMetaMorpho) and the Vault V2 factory (isVaultV2). */
  metaMorphoFactories: ["0xa9c3d3a366466fa809d1ae982fb2c46e5fc41101", "0x1897a8997241c1cd4bd0698647e4eb7213535c24"],
  vaultV2Factory: "0xa1d94f746defa1928926b84fb2596c06926c0405",
  /** Event topics (keccak of the canonical signature, checked against EventsLib.sol and live logs). */
  topics: {
    Supply: "0xedf8870433c83823eb071d3df1caa8d008f12f6440918c20d75a3602cda30fe0",
    Withdraw: "0xa56fc0ad5702ec05ce63666221f796fb62437c32db1aa1aa075fc6484cf58fbf",
    Borrow: "0x570954540bed6b1304a87dfe815a5eda4a648f7097a16240dcd85c9b5fd42a43",
    Repay: "0x52acb05cebbd3cd39715469f22afbf5a17496295ef3bc9bb5944056c63ccaa09",
    SupplyCollateral: "0xa3b9472a1399e17e123f3c2e6586c23e504184d504de59cdaa2b375e880c6184",
    WithdrawCollateral: "0xe80ebd7cc9223d7382aab2e0d1d6155c65651f83d53c8b9b06901d167e321142",
    Liquidate: "0xa4946ede45d0c6f06a0f5ce92c9ad3b4751452d2fe0e25010783bcab57a67e41",
  },
} as const;

/** The onBehalf (or borrower) address sits in topic3 for these events, in topic2 for the rest. */
export const MORPHO_ON_BEHALF_TOPIC3 = ["Supply", "Repay", "SupplyCollateral", "Liquidate"] as const;
export const MORPHO_ON_BEHALF_TOPIC2 = ["Withdraw", "Borrow", "WithdrawCollateral"] as const;

/** Uniswap v3. Source: developers.uniswap.org v3 Ethereum deployments. */
export const UNISWAP_V3 = {
  protocol: "Uniswap v3",
  /** NonfungiblePositionManager: name "Uniswap V3 Positions NFT-V1", factory() and WETH9() match. */
  npm: "0xc36442b4a4522e871399cd717abdd847ab11fe88",
  factory: "0x1f98431c8ad98523631ae4a59f267346ea31f984",
  /** Topics of the position manager events used to link liquidity changes. */
  topics: {
    IncreaseLiquidity: "0x3067048beee31b25b2f1681f88dac838c8bba36af25bfb2b7cf7473a5847e35f",
    DecreaseLiquidity: "0x26f6a048ee9138f2c0ce266f322cb99228e8d619ae2bff30c67f8dcf9d2377b4",
    Collect: "0x40d0efd1a53d60ecbf40971b9daf7dc90178c3aadc7aab1765632738fa8b8f01",
  },
} as const;

/** Contracts known to hold Uniswap v3 position NFTs for their users (staking, lending, compounding). */
export const NFT_CUSTODIANS: Record<string, string> = {
  "0xe34139463ba50bd61336e0c446bd8c0867c6fe65": "UniswapV3Staker",
  "0xa2754543f69dc036764bbfad16d2a74f5cd15667": "Revert Lend V3Vault",
  "0x5411894842e610c4d0f6ed4c232da689400f94a1": "Revert Compoundor v1",
};

/** Synthetic position keys: never a token address, so they cannot collide with one. */
export const morphoKey = (marketId: string, side: "supply" | "collateral" | "borrow") => `morpho:${marketId.toLowerCase()}:${side}`;
export const uniswapKey = (tokenId: string, side: 0 | 1) => `univ3:${tokenId}:${side}`;

/**
 * Intent-based swaps: a solver or filler sends the transaction. Verified on 2026-12-06 against
 * docs.cow.fi (core and periphery contracts), developers.uniswap.org (UniswapX deployments) and
 * github.com/1inch/fusion-protocol, and on Etherscan (verified contract names, constructor arguments).
 */
export const INTENTS = {
  cow: {
    protocol: "CoW Swap",
    /** GPv2Settlement: emits Trade(owner, sellToken, buyToken, sellAmount, buyAmount, feeAmount, orderUid). */
    settlement: "0x9008d19f58aabd9ed0d60971565aa8510560ab41",
    /** GPv2VaultRelayer: the approval target of CoW orders. */
    vaultRelayer: "0xc92e8bdf79f0507f65a392b0ab4667716bfe0110",
    /**
     * CoWSwapEthFlow deployments (orders that sell native ETH): the first production one, the
     * current production one and staging. Each was deployed with GPv2Settlement and WETH.
     */
    ethFlows: [
      "0x40a50cf069e992aa4536211b23f286ef88752187",
      "0xba3cb449bd2b4adddbc894d8697f5170800eadec",
      "0x04501b9b1d52e67f6862d157e00d13419d2d6e95",
    ],
  },
  uniswapx: {
    protocol: "UniswapX",
    /**
     * Mainnet reactors (all built on Permit2): V2DutchOrderReactor, ExclusiveDutchOrderReactor
     * and V3DutchOrderReactor from the UniswapX README, plus the first ExclusiveDutchOrderReactor
     * (v1.0, June 2023, same deployer as V2), verified on Etherscan and filled in July 2023.
     */
    reactors: [
      "0x00000011f84b9aa48e5f8aa8b9897600006289be",
      "0x6000da47483062a0d734ba3dc7576ce6a0b645c4",
      "0x0000000015757c461808ea25eb309638b62681cf",
      "0xe80bf394d190851e215d5f67b67f8f5a52783f1e",
    ],
  },
  fusion: {
    protocol: "1inch Fusion",
    /** Name of a Limit Order Protocol fill with no Fusion evidence: plain limit orders run on it too. */
    limitOrder: "1inch Limit Order",
    /** Name of a fill of an order whose post-interaction is a FeeTaker: a limit order paying a fee in the taker asset. */
    feeOrder: "1inch Limit Order (fee)",
    /**
     * Fusion settlements, oldest first: the post-interaction target of a Fusion order's extension.
     * They emit no event: a receipt shows one only in the transfers it routes (fees and the payout).
     * 0x2ad5 is in the fusion-protocol README; the others are verified on Etherscan (Settlement or
     * SimpleSettlement, built for this Limit Order Protocol with WETH and a 1inch access token, owned
     * by the 1inch owner or deployer) and are the targets of real Fusion fills in their period.
     * Not Fusion: the Fusion+ EscrowFactory (cross-chain) and the plain FeeTaker extension below.
     */
    settlements: [
      "0xfb2809a5314473e1165f6b58018e20ed8f07b840",
      "0xabd4e5fb590aa132749bbf2a04ea57efbaac399e",
      "0x2ad5004c60e16e54d5007c80ce329adde5b51ef5",
      "0x399740157391a9f1bf4e9921a8834f9bc8f2678e",
    ],
    /**
     * FeeTaker extensions ("collecting fee in takerAsset", limit-order-protocol): verified on Etherscan,
     * built for this Limit Order Protocol with WETH and the 1inch resolver access token, owned by the
     * 1inch owner; the post-interaction target of real fills since 2025.
     */
    feeTakers: ["0xc0dfdb9e7a392c3dbbe7c6fbe8fbc1789c9fe05e"],
    limitOrderProtocol: "0x111111125421ca6dc452d289314280a0f8842a65",
  },
} as const;
