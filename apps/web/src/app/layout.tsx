import type { Metadata, Viewport } from "next";
import { DM_Mono, Inter } from "next/font/google";
import { headers } from "next/headers";
import type { ReactNode } from "react";

import tokens from "../styles/design-tokens.json";
import "../styles/tokens.css";
import "./globals.css";
import "./desk.css";
import "./polish.css";

export const dynamic = "force-dynamic";

// Self-hosted at build time by next/font (no runtime third-party requests; CSP stays 'self').
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const dmMono = DM_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-dm-mono", display: "swap" });

export const viewport: Viewport = {
  themeColor: tokens.brand.chrome.$value,
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  appleWebApp: { capable: true, title: "KiroDesk", statusBarStyle: "black-translucent" },
  title: "KiroDesk — Sovereign Kiro, controlled from anywhere",
  description:
    "KiroDesk upgrades Kiro for data sovereignty: your code, specs and keys stay on an edge board you control, and you drive Kiro from any browser or your phone, with per-action approvals and guard hooks keeping you in control.",
  applicationName: "KiroDesk",
  openGraph: {
    title: "KiroDesk — Sovereign Kiro, controlled from anywhere",
    description: "Data sovereignty for Kiro: code, specs and keys stay on your own edge board; drive Kiro from your phone or any browser.",
    type: "website",
  },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const hdrs = await headers();
  const nonce = hdrs.get("x-nonce") ?? undefined;

  return (
    <html lang="en" data-nonce={nonce} className={`${inter.variable} ${dmMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
