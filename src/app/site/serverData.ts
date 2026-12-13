import { fetchQuery } from "convex/nextjs";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";

export type OfferedPlans = FunctionReturnType<typeof api.plans.offered>;
export type SignupMode = FunctionReturnType<typeof api.platform.signupMode>;

// Fetches public pricing and signup mode on the server for SSR HTML + SEO JSON-LD, with a short timeout and safe
// fallback so offline or build-time prerenders never fail.
export async function fetchSiteData(): Promise<{ offered?: OfferedPlans; signups?: SignupMode }> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!url || !/^https?:\/\//i.test(url) || url.includes("127.0.0.1") || url.includes("localhost")) return {};
  try {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 1500));
    const [offered, signups] = await Promise.race([
      Promise.all([fetchQuery(api.plans.offered, {}), fetchQuery(api.platform.signupMode, {})]),
      timeout,
    ]);
    return { offered, signups };
  } catch {
    return {};
  }
}
