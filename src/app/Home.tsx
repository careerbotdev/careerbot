"use client";

import { useConvexAuth } from "convex/react";
import dynamic from "next/dynamic";
import { Suspense, useEffect } from "react";
import { Logo } from "@/components/Logo";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { WEBSITE } from "./mode";
import { SignIn } from "./SignIn";
import type { OfferedPlans, SignupMode } from "./site/serverData";
import { Website } from "./site/Website";

const Today = dynamic(() => import("./today/Today").then((m) => m.Today));

// Where the app opens (page.tsx): Today once signed in, the website before (its Sign in goes to /sign-in). A
// self-hosted copy and the demo have no website: signed out, / is the sign-in, or the demo's entry (SignIn; mode.ts).
export function Home({ initialOffered, initialSignups }: { initialOffered?: OfferedPlans; initialSignups?: SignupMode } = {}) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  useEffect(() => {
    if (!isAuthenticated || typeof location === "undefined") return;
    if (new URLSearchParams(location.search).get("paid") === "1") {
      toast({ message: "Payment received — your plan is activating." });
      const url = new URL(location.href);
      url.searchParams.delete("paid");
      history.replaceState(null, "", url.pathname + url.search);
    }
  }, [isAuthenticated]);
  if (isAuthenticated) return (
    <main className="flex min-h-0 w-full flex-1 flex-col">
      <Suspense>
        <Today />
      </Suspense>
    </main>
  );
  // Public HTML can show the site before the browser has checked for a session, never workspace data.
  if (WEBSITE) return <Website initialOffered={initialOffered} initialSignups={initialSignups} />;
  if (!isLoading) return <SignIn />;
  return (
    <main className="flex min-h-dvh w-full flex-col px-4 pt-6 md:items-center md:justify-center md:p-6">
      <div className="flex w-full flex-col gap-6 md:max-w-100">
        <Logo height={32} />
        <Text muted>Loading…</Text>
      </div>
    </main>
  );
}
