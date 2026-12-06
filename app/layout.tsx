import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Image from "next/image";
import Link from "next/link";
import { ThemeToggle, themeInitScript } from "@/components/ThemeToggle";
import { APPLE_ICON, APP_NAME, AUTHOR, LOGO, REPO_URL, SITE_DESCRIPTION, SITE_TITLE, SOCIAL_IMAGE, siteUrl } from "@/lib/site";
import { THEME_COLOR } from "@/lib/brand";
import { APP_VERSION } from "@/lib/version";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const base = siteUrl();

export const metadata: Metadata = {
  metadataBase: base,
  title: { default: SITE_TITLE, template: `%s | ${APP_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: APP_NAME,
  keywords: [
    "crypto tax",
    "crypto tax report",
    "wallet report",
    "on-chain accounting",
    "balance reconciliation",
    "cost basis",
    "FIFO",
    "LIFO",
    "average cost",
    "capital gains",
    "realized P&L",
    "DeFi tax",
    "Ethereum",
    "CSV export",
    "PDF report",
  ],
  authors: [AUTHOR],
  creator: AUTHOR.name,
  publisher: AUTHOR.name,
  category: "finance",
  robots: { index: true, follow: true },
  alternates: { canonical: "/" },
  formatDetection: { telephone: false, email: false, address: false },
  icons: {
    icon: [{ url: LOGO.src, type: "image/png", sizes: `${LOGO.width}x${LOGO.height}` }],
    apple: [{ url: APPLE_ICON.src, sizes: `${APPLE_ICON.width}x${APPLE_ICON.height}` }],
  },
  openGraph: {
    type: "website",
    siteName: APP_NAME,
    locale: "en_US",
    url: "/",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [{ url: SOCIAL_IMAGE.src, width: SOCIAL_IMAGE.width, height: SOCIAL_IMAGE.height, alt: SOCIAL_IMAGE.alt, type: "image/png" }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [{ url: SOCIAL_IMAGE.src, alt: SOCIAL_IMAGE.alt }],
  },
};

// The app starts dark; ThemeToggle updates the color when the user switches.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark light",
  themeColor: THEME_COLOR.dark,
};

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: APP_NAME,
  description: SITE_DESCRIPTION,
  url: base.toString(),
  image: new URL(SOCIAL_IMAGE.src, base).toString(),
  applicationCategory: "FinanceApplication",
  operatingSystem: "Any",
  browserRequirements: "Requires JavaScript",
  author: { "@type": "Person", name: AUTHOR.name, url: AUTHOR.url },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased min-h-screen flex flex-col`}>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }}
        />
        <header className="border-b border-line bg-surface">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3">
              <Image src={LOGO.src} alt="" width={36} height={36} priority className="h-9 w-9" />
              <div>
                <div className="text-[15px] font-semibold leading-tight">{APP_NAME}</div>
                <div className="text-xs text-ink-2">Wallet balance reconciliation for a date range</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="icon-btn has-tip" aria-label="Open the GitHub repository in a new tab">
                <span className="github-icon" aria-hidden="true" />
                <span className="tooltip" aria-hidden="true">
                  Source code on GitHub
                </span>
              </a>
              <Link href="/docs" target="_blank" rel="noopener noreferrer" className="icon-btn has-tip" aria-label="Open the docs in a new tab">
                <span className="help-icon" aria-hidden="true">
                  ?
                </span>
                <span className="tooltip" aria-hidden="true">
                  Open the docs in a new tab
                </span>
              </Link>
              <ThemeToggle />
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">{children}</main>

        <footer className="border-t border-line">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-ink-2 sm:px-6">
            <span>
              Built by{" "}
              <a href={AUTHOR.url} target="_blank" rel="noopener noreferrer">
                {AUTHOR.name}
              </a>
            </span>
            <span className="num">v{APP_VERSION}</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
