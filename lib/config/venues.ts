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
  "0xbbbbbbbbbb9cc5e90e3b3af64bdaf62c37eeffcb": "Morpho Blue",
  "0xc36442b4a4522e871399cd717abdd847ab11fe88": "Uniswap v3 Positions",
};

export function venueName(address: string | null | undefined): string | null {
  if (!address) return null;
  return VENUES[address.toLowerCase()] ?? null;
}
