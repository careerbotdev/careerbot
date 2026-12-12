import type { Metadata, Viewport } from "next";
import { inter, mono } from "./fonts";
import { IconDefaults } from "@/components/icons";
import { Toaster } from "@/components/Toast";
import "./globals.css";
import { Shell } from "./shell/Shell";
import { ConvexClientProvider } from "./ConvexClientProvider";
import { rootMetadata, VIEWPORT } from "./site/meta";

// The head's defaults for every page, from this build's site URL (site/meta.ts). The share card for links is drawn in
// code at build time (scripts/share-card.tsx) as opengraph-image.png and twitter-image.png beside this file.
export const metadata: Metadata = rootMetadata();
export const viewport: Viewport = VIEWPORT;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <ConvexClientProvider>
          <IconDefaults>
            <Shell>{children}</Shell>
            <Toaster />
          </IconDefaults>
        </ConvexClientProvider>
      </body>
    </html>
  );
}
