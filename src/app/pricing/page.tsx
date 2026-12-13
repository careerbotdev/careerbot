import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { WEBSITE } from "../mode";
import { pageMetadata } from "../site/meta";
import { PricingPage } from "../site/Pricing";
import { fetchSiteData } from "../site/serverData";
import { HEADS } from "../site/words";

export const revalidate = 300;
export const metadata: Metadata = pageMetadata("/pricing", HEADS.pricing);

// Public to everyone, signed in or not, outside the app's frame (Shell). Part of careerbot.dev only: not on a
// self-hosted copy or the demo (mode.ts).
export default async function PricingRoute() {
  if (!WEBSITE) notFound();
  const { offered, signups } = await fetchSiteData();
  return <PricingPage initialOffered={offered} initialSignups={signups} />;
}
