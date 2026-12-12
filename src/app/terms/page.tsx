import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WEBSITE } from "../mode";
import { pageMetadata } from "../site/meta";
import { Terms } from "../site/Terms";

export const metadata: Metadata = pageMetadata("/terms", {
  title: "Terms",
  description: "The agreement for using careerbot.dev: who can use it, plans and payment, fair use, your content, and limits.",
});

// Public to everyone, signed in or not, outside the app's frame (Shell). careerbot.dev’s terms: not on a
// self-hosted copy (mode.ts), run under its own licence, or on the demo, whose footer links here
// on careerbot.dev.
export default function TermsPage() {
  if (!WEBSITE) notFound();
  return <Terms />;
}
