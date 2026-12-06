import type { Metadata } from "next";
import { DocsView } from "@/components/docs/DocsView";

export const metadata: Metadata = {
  title: "Docs",
  description: "How to use Crypto Tax: build a wallet report, read each section, export to CSV and PDF, run the app and use the cache.",
  alternates: { canonical: "/docs" },
};

export default function DocsPage() {
  return <DocsView />;
}
