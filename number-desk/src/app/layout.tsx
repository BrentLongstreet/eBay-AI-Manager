import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Number desk",
  description: "Buy and text from a US local number on your own Telnyx account.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
