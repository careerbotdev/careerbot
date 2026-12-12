import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WEBSITE } from "../mode";
import { pageMetadata } from "../site/meta";
import { Status } from "../site/Status";
import { INCIDENTS } from "./incidents";

export const metadata: Metadata = pageMetadata("/status", {
  title: "Status",
  description: "Problems on careerbot.dev that affected people: what happened, what it affected and what changed, and how to report one.",
});

// Public to everyone, signed in or not, outside the app's frame (Shell). careerbot.dev's own notes: not on a
// self-hosted copy (mode.ts), whose owner runs it, or on the demo.
export default function StatusPage() {
  if (!WEBSITE) notFound();
  return <Status incidents={INCIDENTS} />;
}
