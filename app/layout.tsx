import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PinPanel — Infrastructure, maîtrisée.",
  description: "Panel d’hébergement open source et self-hosted piloté par templates.",
  other: {
    "codex-preview": "development",
  },
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr">
      <body className="antialiased">{children}</body>
    </html>
  );
}
