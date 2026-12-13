import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";

export type OfferedPlans = FunctionReturnType<typeof api.plans.offered>;
export type SignupMode = FunctionReturnType<typeof api.platform.signupMode>;

async function convexQuery<T>(baseUrl: string, path: string): Promise<T | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, args: {}, format: "json" }),
      next: { revalidate: 300 },
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { status?: string; value?: T };
    return body.status === "success" ? body.value : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

// Fetches public pricing and signup mode on the server using cacheable ISR fetches (never no-store) so Next.js still
// emits static prerendered HTML (.next/server/app/index.html and pricing.html) for head-check and search engines.
export async function fetchSiteData(): Promise<{ offered?: OfferedPlans; signups?: SignupMode }> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!url || !/^https?:\/\//i.test(url) || url.includes("127.0.0.1") || url.includes("localhost")) return {};
  const [offered, signups] = await Promise.all([
    convexQuery<OfferedPlans>(url, "plans:offered"),
    convexQuery<SignupMode>(url, "platform:signupMode"),
  ]);
  return { offered, signups };
}
