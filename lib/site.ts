import { APP_NAME } from "@/lib/brand";
import { env } from "@/lib/env";

// Branding and SEO values for the layout metadata and structured data (server only).

export { APP_NAME };
export const SITE_TITLE = "Crypto Tax: clear, auditable wallet tax reports";
export const SITE_DESCRIPTION =
  "Turn on-chain activity into a clear, auditable tax report. See how a wallet's balance moved, separating external flows from trading, fees and income.";
export const AUTHOR = { name: "Paolo Diomede", url: "https://pdiomede.com" };

/** Source code repository, linked from the header. */
export const REPO_URL = "https://github.com/pdiomede/cryptotax";

/** Logo with transparent rounded corners (header, favicon). */
export const LOGO = { src: "/cryptotax_logo.png", width: 344, height: 344 };
/** Opaque square original: iOS rounds home-screen icons itself and paints transparent corners black. */
export const APPLE_ICON = { src: "/cryptotax_pfp.png", width: 348, height: 348 };
export const SOCIAL_IMAGE = {
  src: "/crypto_tax_og.png",
  width: 1155,
  height: 778,
  alt: "Crypto Tax: turn on-chain activity into a clear, auditable tax report, with external flows separated from trading, fees and income.",
};

/**
 * Base URL for absolute links in social previews: SITE_URL when set (the public
 * address), otherwise the local server on PORT_NUMBER (default 3000).
 */
export function siteUrl(): URL {
  const rawPort = env("PORT_NUMBER");
  const port = rawPort && /^\d{1,5}$/.test(rawPort) && Number(rawPort) > 0 && Number(rawPort) < 65536 ? Number(rawPort) : 3000;
  const local = `http://localhost:${port}`;
  try {
    return new URL(env("SITE_URL") ?? local);
  } catch {
    return new URL(local);
  }
}
