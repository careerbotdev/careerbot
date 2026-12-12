"use client";

import { IconDefaults } from "@/components/icons";
import { inter } from "./fonts";
import "./globals.css";
import { Recovery } from "./Recovery";

export default function GlobalError({ retry }: { retry: () => void }) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <title>Couldn’t load this page · CareerBot</title>
        <IconDefaults>
          <Recovery retry={retry} />
        </IconDefaults>
      </body>
    </html>
  );
}
