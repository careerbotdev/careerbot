"use client";

import { Authenticated, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Permission } from "../../../convex/mcpTypes";
import { Heading, Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { Consent } from "./Consent";

// Connect (/connect): where Claude or ChatGPT sends someone to let it read their CareerBot (mcpAuth.ts). Signed out,
// the frame shows sign-in here first and comes back with the request as it was. It names the chat and where it goes
// back to; Allow sends the browser back with a one-time code, Cancel with access_denied. A request CareerBot wouldn't
// allow (an unknown chat, an address it didn't register) says so and sends nothing anywhere.
type Ask = { clientId: string; redirectUri: string; challenge: string; method: string; state: string | null; responseType: string };

function askFrom(search: string): Ask {
  const p = new URLSearchParams(search);
  return {
    clientId: p.get("client_id") ?? "",
    redirectUri: p.get("redirect_uri") ?? "",
    challenge: p.get("code_challenge") ?? "",
    method: p.get("code_challenge_method") ?? "",
    state: p.get("state"),
    responseType: p.get("response_type") ?? "",
  };
}

export default function ConnectPage() {
  return (
    <Authenticated>
      <main className="flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto px-4 py-16">
        <Connect />
      </main>
    </Authenticated>
  );
}

function Connect() {
  const [ask] = useState(() => askFrom(typeof location === "undefined" ? "" : location.search));
  const request = useQuery(api.mcpAuth.request, ask.clientId && ask.redirectUri ? { clientId: ask.clientId, redirectUri: ask.redirectUri } : "skip");
  const allow = useMutation(api.mcpAuth.allow);
  const [going, setGoing] = useState(false);

  if (ask.clientId && ask.redirectUri && request === undefined) return null;
  if (!request || ask.responseType !== "code")
    return (
      <div className="flex w-full max-w-[480px] flex-col gap-3">
        <Heading size="lg">This link doesn’t connect anything</Heading>
        <Text>Start again from Claude or ChatGPT: add CareerBot as a connector there, and it brings you back here to allow it.</Text>
      </div>
    );

  const go = (permissions: Permission[]) => {
    setGoing(true);
    const { clientId, redirectUri, challenge, method, state } = ask;
    allow({ clientId, redirectUri, challenge, method, state: state ?? undefined, permissions }).then(
      (to) => window.location.assign(to),
      (e: unknown) => {
        setGoing(false);
        toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t connect. Try again.", icon: "failed" });
      },
    );
  };
  const cancel = () => {
    const to = new URL(ask.redirectUri);
    to.searchParams.set("error", "access_denied");
    if (ask.state !== null) to.searchParams.set("state", ask.state);
    window.location.assign(to.toString());
  };

  return <Consent name={request.name} host={request.host} going={going} onAllow={go} onCancel={cancel} />;
}
