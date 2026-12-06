import { describe, expect, it } from "vitest";
import { CORE_ASSETS, CORE_LABEL, CORE_SYMBOLS_TEXT, EXPOSURE_GROUPS, assetIcon, assetIdOf } from "@/lib/config/tokens";

describe("core asset config", () => {
  it("lists the original eight core assets, then USDS, USDe, RLUSD and PYUSD", () => {
    expect(CORE_ASSETS.map((a) => a.symbol)).toEqual(["ETH", "WETH", "USDC", "USDT", "DAI", "EURC", "WBTC", "cbBTC", "USDS", "USDe", "RLUSD", "PYUSD"]);
    expect(CORE_LABEL).toBe("Core 12 assets");
    expect(CORE_SYMBOLS_TEXT).toBe("ETH, WETH, USDC, USDT, DAI, EURC, WBTC, cbBTC, USDS, USDe, RLUSD and PYUSD");
  });

  it("matches logos by address, never by symbol", () => {
    expect(assetIcon("ETH")).toBe("/eth.png");
    expect(assetIcon("0x1ABAEA1F7C830BD89ACC67EC4AF516284B1BC33C")).toBe("/eurc.svg");
    expect(assetIcon("0x0000000000000000000000000000000000000001")).toBeUndefined();
    expect(assetIcon("USDC")).toBeUndefined();
  });
});

describe("asset identity", () => {
  it("gives every core asset chain id 1 and a CAIP-19 id", () => {
    for (const a of CORE_ASSETS) expect(a.chainId).toBe(1);
    expect(CORE_ASSETS[0].assetId).toBe("eip155:1/slip44:60");
    expect(CORE_ASSETS.find((a) => a.symbol === "PYUSD")!.assetId).toBe("eip155:1/erc20:0x6c3ea9036406852006290770bedfcaba0e23a0e8");
    expect(assetIdOf("0xDC035D45D973E3EC169D2276DDAB16F1E407384F")).toBe("eip155:1/erc20:0xdc035d45d973e3ec169d2276ddab16f1e407384f");
  });

  it("prices the new stablecoins by their own contract, never by symbol", () => {
    for (const sym of ["USDS", "USDe", "RLUSD", "PYUSD"]) {
      const a = CORE_ASSETS.find((x) => x.symbol === sym)!;
      expect(a.priceId).toBe(`ethereum:${a.address}`);
      expect(assetIcon(a.key)).toBeUndefined(); // no artwork supplied: letter fallback
    }
  });

  it("groups USDe apart from the reserve-backed stablecoins and builds labels from symbols", () => {
    expect(EXPOSURE_GROUPS.map((g) => g.label)).toEqual([
      "ETH exposure (ETH + WETH)",
      "BTC exposure (WBTC + cbBTC)",
      "USD stablecoins (USDC + USDT + DAI + USDS + RLUSD + PYUSD)",
      "Synthetic dollar (USDe)",
      "EUR stablecoins (EURC)",
    ]);
  });
});
