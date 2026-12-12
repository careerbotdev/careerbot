"use client";

import { useAction, useConvexAuth, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";

// Back from Google or GitHub at /sign-in, signed in. Someone who chose a paid plan on the pricing page (/sign-in?plan=)
// and isn't paying for one yet goes on to Stripe's checkout for it, which returns to Today; everyone else goes on to
// Today at once. A plan that's off offer, or a checkout that can't open, leaves them on Today, where Getting started's
// Your plan step offers the plans again.
export function OnToPlan() {
  const { isAuthenticated } = useConvexAuth();
  const router = useRouter();
  const [planId] = useState(() => (typeof location === "undefined" ? null : new URLSearchParams(location.search).get("plan")));
  const mine = useQuery(api.plans.mine, isAuthenticated && planId ? {} : "skip");
  const offered = useQuery(api.plans.offered, isAuthenticated && planId ? {} : "skip");
  const checkout = useAction(api.stripe.checkout);
  const started = useRef(false);
  const read = !planId || (mine !== undefined && offered !== undefined);
  // The paid plan to check out, once they're signed in and it's read: chosen, on offer, and not paid for already.
  const chosen = offered?.find((p) => p.id === planId);
  const toPay = isAuthenticated && read && chosen?.price && mine && !mine.paid ? chosen.id : null;
  useEffect(() => {
    if (!isAuthenticated || !read || started.current) return;
    started.current = true;
    if (!toPay) return router.replace("/");
    checkout({ planId: toPay, from: "start" })
      .then(({ url }) => location.assign(url))
      .catch((e: unknown) => {
        toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t open payment. Choose your plan in Getting started.", icon: "failed" });
        router.replace("/");
      });
  }, [isAuthenticated, read, toPay, checkout, router]);
  if (!toPay) return null;
  return (
    <main className="flex min-h-dvh w-full items-center justify-center p-6">
      <Text muted>Opening checkout…</Text>
    </main>
  );
}
