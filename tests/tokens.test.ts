import { describe, expect, it } from "vitest";
import { CORE_ASSETS, CORE_LABEL, CORE_SYMBOLS_TEXT, assetIcon } from "@/lib/config/tokens";

describe("core asset config", () => {
  it("lists eight core assets including DAI and EURC", () => {
    expect(CORE_ASSETS.map((a) => a.symbol)).toEqual(["ETH", "WETH", "USDC", "USDT", "DAI", "EURC", "WBTC", "cbBTC"]);
    expect(CORE_LABEL).toBe("Core 8 assets");
    expect(CORE_SYMBOLS_TEXT).toBe("ETH, WETH, USDC, USDT, DAI, EURC, WBTC and cbBTC");
  });

  it("matches logos by address, never by symbol", () => {
    expect(assetIcon("ETH")).toBe("/eth.png");
    expect(assetIcon("0x1ABAEA1F7C830BD89ACC67EC4AF516284B1BC33C")).toBe("/eurc.svg");
    expect(assetIcon("0x0000000000000000000000000000000000000001")).toBeUndefined();
    expect(assetIcon("USDC")).toBeUndefined();
  });
});
