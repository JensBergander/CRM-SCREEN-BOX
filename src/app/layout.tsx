import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { cookies } from "next/headers";
import { MONEY_COOKIE } from "@/lib/money";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "SCREEN-BOX CRM",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Sichtschutz für Beträge (Punkt im Logo): schon vom Server gesetzt, damit beim Laden nichts aufblitzt
  const hidden = (await cookies()).get(MONEY_COOKIE)?.value === "hidden";
  return (
    <html lang="de" className={`${inter.variable} h-full antialiased`} data-money={hidden ? "hidden" : undefined}>
      <body className="min-h-full font-sans">{children}</body>
    </html>
  );
}
