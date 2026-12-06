// Known swap routers and settlement contracts on Ethereum mainnet (lowercase).
// Used only to label the venue of a swap; classification does not depend on it.
export const VENUES: Record<string, string> = {
  "0x7a250d5630b4cf539739df2c5dacb4c659f2488d": "Uniswap V2",
  "0xe592427a0aece92de3edee1f18e0157c05861564": "Uniswap V3",
  "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "Uniswap V3 (Router02)",
  "0xef1c6e67703c7bd7107eed8303fbe6ec2554bf6b": "Uniswap Universal Router",
  "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad": "Uniswap Universal Router",
  "0x66a9893cc07d91d95644aedd05d03f95e1dba8af": "Uniswap Universal Router (v4)",
  "0x000000000004444c5dc75cb358380d2e3de08a90": "Uniswap V4",
  "0xd9e1ce17f2641f24ae83637ab66a2cca9c378b9f": "SushiSwap",
  "0x1111111254fb6c44bac0bed2854e76f90643097d": "1inch v4",
  "0x1111111254eeb25477b68fb85ed929f73a960582": "1inch v5",
  "0x111111125421ca6dc452d289314280a0f8842a65": "1inch v6",
  "0xdef1c0ded9bec7f1a1670819833240f027b25eff": "0x Exchange Proxy",
  "0x9008d19f58aabd9ed0d60971565aa8510560ab41": "CoW Protocol",
  "0xdef171fe48cf0115b1d80b88dc8eab59176fee57": "ParaSwap v5",
  "0x6a000f20005980200259b80c5102003040001068": "ParaSwap v6",
  "0xcf5540fffcdc3d510b18bfca6d2b9987b0772559": "Odos",
  "0x6131b5fae19ea4f9d964eac0408e4408b66337b5": "KyberSwap",
  "0xba12222222228d8ba445958a75a0704d566bf2c8": "Balancer",
  "0x881d40237659c251811cec9c364ef91dc08d300c": "MetaMask Swaps",
  "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae": "LI.FI",
  // Position protocols (verified in lib/config/positions.ts).
  "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2": "Aave V3 Pool",
  "0xd01607c3c5ecaba394d8be377a08590149325722": "Aave V3 WETH Gateway",
  "0xd322a49006fc828f9b5b37ab215f99b4e5cab19c": "Aave V3 WETH Gateway",
  "0x893411580e590d62ddbca8a703d61cc4a8c7b2b9": "Aave V3 WETH Gateway",
  "0xa434d495249abe33e031fe71a969b81f3c07950d": "Aave V3 WETH Gateway",
  "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb": "Morpho Blue",
  "0xc36442b4a4522e871399cd717abdd847ab11fe88": "Uniswap v3 Positions",
  // Intent-based swaps (verified in lib/config/positions.ts, INTENTS).
  "0xc92e8bdf79f0507f65a392b0ab4667716bfe0110": "CoW Protocol",
  "0x40a50cf069e992aa4536211b23f286ef88752187": "CoW Swap (ETH order)",
  "0xba3cb449bd2b4adddbc894d8697f5170800eadec": "CoW Swap (ETH order)",
  "0x04501b9b1d52e67f6862d157e00d13419d2d6e95": "CoW Swap (ETH order)",
  "0x00000011f84b9aa48e5f8aa8b9897600006289be": "UniswapX",
  "0x6000da47483062a0d734ba3dc7576ce6a0b645c4": "UniswapX",
  "0x0000000015757c461808ea25eb309638b62681cf": "UniswapX",
  "0xe80bf394d190851e215d5f67b67f8f5a52783f1e": "UniswapX",
  "0xfb2809a5314473e1165f6b58018e20ed8f07b840": "1inch Fusion",
  "0xabd4e5fb590aa132749bbf2a04ea57efbaac399e": "1inch Fusion",
  "0x2ad5004c60e16e54d5007c80ce329adde5b51ef5": "1inch Fusion",
  "0x399740157391a9f1bf4e9921a8834f9bc8f2678e": "1inch Fusion",
  "0xc0dfdb9e7a392c3dbbe7c6fbe8fbc1789c9fe05e": "1inch Limit Order (fee)",
};

export function venueName(address: string | null | undefined): string | null {
  if (!address) return null;
  return VENUES[address.toLowerCase()] ?? null;
}
