import localFont from "next/font/local";

// Both the layout and the document that replaces it on error use the fonts shipped with the app.
export const inter = localFont({ variable: "--font-inter", src: "./fonts/inter-latin-wght-normal.woff2", weight: "100 900" });
export const mono = localFont({
  variable: "--font-jetbrains-mono",
  src: [
    { path: "./fonts/jetbrains-mono-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/jetbrains-mono-latin-500-normal.woff2", weight: "500" },
  ],
});
