"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useMutation, useQuery } from "convex/react";
import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { api } from "../../convex/_generated/api";
import type { NotAllowed } from "../../convex/allowlist";
import { dollars } from "../../convex/prices";
import { ErrorLine } from "@/components/Field";
import { DemoEntry } from "./demo/DemoEntry";
import { InviteScreen } from "./InviteSignIn";
import { DEMO, SELF_HOSTED } from "./mode";
import { SelfHostedSignIn } from "./SelfHostedSignIn";
import { Analytics } from "./site/Analytics";
import { Tag } from "./site/Tag";
import { WAITLIST_ID, Waitlist } from "./site/Waitlist";
import { INVITE, PRICING, SIGN_IN } from "./site/words";
import { Agreement, linkLook, OAuthButtons, type OAuthProvider, SignInFrame, SignInHeading } from "./signInParts";

// The signed-out screen. On careerbot.dev (Sign in in Paper's Website v3 — Calm) the hosted version is invite-only, so
// it says so, and offers the ways to sign in this deployment has set up (Google, GitHub; convex/auth.ts), and the
// waitlist for anyone not invited. When the account they came back with isn't on the allowlist, it says so and offers
// the waitlist with that account's email filled in, or another account. A self-hosted copy has its own
// (SelfHostedSignIn: username and password), and the demo has its entry instead (DemoEntry: Open the demo).

// A refused sign-in, heard from the auth provider: it finishes the sign-in (the ?code GitHub or Google sent back) on
// its own and doesn't report failures, so the refusal arrives as an unhandled rejection carrying the server's answer.
let refused: NotAllowed | null = null;
const listeners = new Set<() => void>();
const setRefused = (next: NotAllowed | null) => {
  refused = next;
  listeners.forEach((l) => l());
};
export function listenForRefusal() {
  window.addEventListener("unhandledrejection", (e) => {
    const data = (e.reason as { data?: unknown } | undefined)?.data as NotAllowed | undefined;
    if (data?.kind !== "notAllowed") return;
    e.preventDefault();
    setRefused(data);
  });
}
const useRefused = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => refused,
    () => null,
  );

// At /sign-in, a public page, the website's analytics count it (site/Analytics.tsx); the same screen shown at the app's
// addresses to someone signed out isn't counted.
export function SignIn() {
  const { signIn } = useAuthActions();
  const path = usePathname();
  const notAllowed = useRefused();
  const methods = useQuery(api.auth.signInMethods);
  // careerbot.dev's invite links (/invite/<token>) show the invite instead.
  const token = !SELF_HOSTED && !DEMO && path.startsWith("/invite/") ? path.slice("/invite/".length) : null;
  const invite = useQuery(api.invites.lookup, token ? { token } : "skip");
  const claimInvite = useMutation(api.invites.claim);
  const signups = useQuery(api.platform.signupMode, SELF_HOSTED || DEMO ? "skip" : {});
  // Signing up from the pricing page: the plan chosen (?plan=), while it's on offer.
  const [planId] = useState(() => (typeof location === "undefined" ? null : new URLSearchParams(location.search).get("plan")));
  const offered = useQuery(api.plans.offered, planId && signups === "open" ? {} : "skip");
  const chosen = offered?.find((p) => p.id === planId);
  const [failed, setFailed] = useState(false);
  const [going, setGoing] = useState<OAuthProvider>();
  const go = (provider: OAuthProvider) => {
    setFailed(false);
    setGoing(provider);
    // Back to the page they asked for once signed in.
    signIn(provider, { redirectTo: `${location.pathname}${location.search}` }).catch(() => {
      setFailed(true);
      setGoing(undefined);
    });
  };
  if (SELF_HOSTED) return <SelfHostedSignIn methods={methods} notAllowed={notAllowed} failed={failed} going={going} onOAuth={go} onTryAnother={() => setRefused(null)} />;
  if (DEMO) return <DemoEntry />;
  if (token)
    return (
      <InviteScreen
        invite={invite}
        notAllowed={notAllowed}
        methods={methods}
        failed={failed}
        going={going}
        onClaim={async (email) => {
          await claimInvite({ token, email });
        }}
        onSignIn={go}
        onTryAnother={() => setRefused(null)}
      />
    );
  return (
    <>
      <SignInScreen
        notAllowed={notAllowed}
        methods={methods}
        failed={failed}
        going={going}
        open={signups === "open"}
        plan={chosen && { name: chosen.name, price: chosen.price }}
        onSignIn={go}
        onTryAnother={() => setRefused(null)}
      />
      {path === "/sign-in" && <Analytics />}
    </>
  );
}

export function SignInScreen({
  notAllowed,
  methods,
  failed = false,
  going,
  open = false,
  plan,
  onSignIn,
  onTryAnother,
}: {
  notAllowed: NotAllowed | null;
  // The ways to sign in that are set up; undefined while that's still loading.
  methods: readonly string[] | undefined;
  failed?: boolean;
  going?: OAuthProvider;
  // Sign-ups are open (platform.signupMode): anyone may sign up.
  open?: boolean;
  // Signing up for a plan chosen on the pricing page.
  plan?: ChosenPlan;
  onSignIn: (provider: OAuthProvider) => void;
  onTryAnother: () => void;
}) {
  return (
    <SignInFrame>
      {notAllowed ? (
        <NotInvited email={notAllowed.email} reason={notAllowed.reason} onTryAnother={onTryAnother} />
      ) : (
        <Providers methods={methods} failed={failed} going={going} open={open} plan={plan} onSignIn={onSignIn} />
      )}
    </SignInFrame>
  );
}

type ChosenPlan = { name: string; price: { cents: number; interval: "month" | "year" } | null };

function Providers({ methods, failed, going, open, plan, onSignIn }: { methods: readonly string[] | undefined; failed: boolean; going?: OAuthProvider; open: boolean; plan?: ChosenPlan; onSignIn: (provider: OAuthProvider) => void }) {
  return (
    <div className="flex w-full max-w-100 flex-col items-start">
      <Tag icon="inviteOnly">{open ? SIGN_IN.open.tag : SIGN_IN.tag}</Tag>
      <SignInHeading>{open ? SIGN_IN.open.heading : SIGN_IN.heading}</SignInHeading>
      <p className="pt-3 text-site-body-lg-sm leading-site-body-lg-sm text-muted">{open ? SIGN_IN.open.body : SIGN_IN.body}</p>
      {open && plan && (
        <p className="flex min-h-11 flex-wrap items-center gap-x-1.5 pt-5 text-site-note leading-site-note text-muted">
          {SIGN_IN.open.plan(plan.name, plan.price && `${dollars(plan.price.cents)} ${PRICING.per[plan.price.interval]}`)}
          <a href="/pricing" className={linkLook}>
            {SIGN_IN.open.change}
          </a>
        </p>
      )}
      {failed && (
        <div className="pt-6">
          <ErrorLine>Sign-in didn’t work. Try again.</ErrorLine>
        </div>
      )}
      {methods?.length === 0 && (
        <div className="pt-6">
          <ErrorLine>No way to sign in is set up. Add Google or GitHub sign-in keys to this copy’s Convex settings.</ErrorLine>
        </div>
      )}
      <div className={`w-full ${failed ? "pt-4" : "pt-8"}`}>
        <OAuthButtons methods={methods} going={going} invited onSignIn={onSignIn} />
        <Agreement />
      </div>
      {!open && (
        <p className="flex min-h-11 flex-wrap items-center gap-x-1.5 pt-5 text-site-note leading-site-note text-muted">
          {SIGN_IN.waitlist.ask}
          <a href={`/#${WAITLIST_ID}`} className={linkLook}>
            {SIGN_IN.waitlist.link}
          </a>
        </p>
      )}
    </div>
  );
}

// The account came back refused: the waitlist, with its email filled in when the provider gave one (said as how people
// get in, when sign-ups are by waitlist); or, for a suspended account, only that.
function NotInvited({ email, reason, onTryAnother }: { email: string | null; reason: NotAllowed["reason"]; onTryAnother: () => void }) {
  const [joined, setJoined] = useState(false);
  const suspended = reason === "suspended";
  const words = suspended ? INVITE.suspended : reason === "waitlist" ? SIGN_IN.waitlisted : SIGN_IN.notInvited;
  return (
    <div role="alert" className="flex w-full max-w-110 flex-col items-start">
      <Tag icon="inviteOnly">{SIGN_IN.tag}</Tag>
      <SignInHeading refused>{words.heading}</SignInHeading>
      <p className="pt-3 pb-7 text-site-body-lg-sm leading-site-body-lg-sm text-muted">{words.body}</p>
      {!suspended && <Waitlist source="sign-in" wide email={email ?? ""} joined={joined} onJoined={() => setJoined(true)} />}
      <div className="flex min-h-11 items-center pt-4">
        <button type="button" className={linkLook} onClick={onTryAnother}>
          {SIGN_IN.notInvited.other}
        </button>
      </div>
    </div>
  );
}
