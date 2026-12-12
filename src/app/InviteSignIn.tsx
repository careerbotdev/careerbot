"use client";

import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../convex/_generated/api";
import type { NotAllowed } from "../../convex/allowlist";
import { ErrorLine, Field, Input } from "@/components/Field";
import { Icons } from "@/components/icons";
import { usd } from "./settings/Budgets";
import { Tag } from "./site/Tag";
import { INVITE, SIGN_IN } from "./site/words";
import { Agreement, linkLook, OAuthButtons, type OAuthProvider, SignInFrame, SignInHeading } from "./signInParts";

// An invite's page on careerbot.dev (/invite/<token>; Invite in Paper's Sign in and getting started): what its plan
// includes (AI up to its monthly allowance, and its price or no charge) and Google and GitHub, for the invited email
// (or, for a shareable single-use link invite, the email the recipient enters right before signing in). An invite that
// expired, was withdrawn or used, or a link that's no invite's, says so and still offers sign-in for people who already
// signed up. A refused sign-in says why: another account than the invited one, or suspended.

export type Invite = FunctionReturnType<typeof api.invites.lookup>;

export function InviteScreen({
  invite,
  notAllowed,
  methods,
  failed = false,
  going,
  onSignIn,
  onClaim,
  onTryAnother,
}: {
  // undefined while it's loading.
  invite: Invite | undefined;
  notAllowed: NotAllowed | null;
  methods: readonly string[] | undefined;
  failed?: boolean;
  going?: OAuthProvider;
  onSignIn: (provider: OAuthProvider) => void;
  onClaim?: (email: string) => Promise<void>;
  onTryAnother: () => void;
}) {
  const [claimEmail, setClaimEmail] = useState("");
  const [claimError, setClaimError] = useState<string>();
  const [claiming, setClaiming] = useState<OAuthProvider>();
  if (!invite) return <SignInFrame>{null}</SignInFrame>;
  const claimableOpen = invite.state === "open" && invite.claimable;
  const effectiveEmail = claimEmail || invite.email || "";
  const refused =
    notAllowed &&
    (notAllowed.reason === "suspended"
      ? INVITE.suspended
      : invite.email && invite.state === "open"
        ? INVITE.wrongAccount(invite.email, notAllowed.email)
        : INVITE[invite.state === "open" ? "unknown" : invite.state]);
  const words =
    refused ??
    (claimableOpen
      ? { heading: INVITE.heading, body: INVITE.claimBody }
      : invite.state === "open" && invite.email
        ? { heading: INVITE.heading, body: INVITE.body(invite.email) }
        : INVITE[invite.state === "open" ? "unknown" : invite.state]);
  const welcome = !refused && invite.state === "open" && (!!invite.email || invite.claimable);

  const handleSignIn = async (provider: OAuthProvider) => {
    if (!claimableOpen) return onSignIn(provider);
    const trimmed = effectiveEmail.trim();
    if (!trimmed) {
      setClaimError("Enter the email you’ll sign in with first.");
      return;
    }
    setClaimError(undefined);
    if (onClaim) {
      setClaiming(provider);
      try {
        await onClaim(trimmed);
      } catch (err) {
        setClaimError(err instanceof ConvexError ? String(err.data) : "Couldn’t use that email. Try again.");
        setClaiming(undefined);
        return;
      }
      setClaiming(undefined);
    }
    onSignIn(provider);
  };

  return (
    <SignInFrame>
      <div role={refused ? "alert" : undefined} className="flex w-full max-w-100 flex-col items-start">
        <Tag icon="inviteOnly">{SIGN_IN.tag}</Tag>
        <SignInHeading refused={!welcome}>{words.heading}</SignInHeading>
        <p className="pt-3 text-site-body-lg-sm leading-site-body-lg-sm text-muted">{words.body}</p>
        {welcome && (
          <ul aria-label="Included" className="flex flex-col gap-2 pt-5">
            {INVITE.included(invite.allowanceUsd === null ? null : usd(invite.allowanceUsd), invite.offer.price ? `${usd(invite.offer.price.cents / 100)} a ${invite.offer.price.interval}` : null).map((line) => (
              <li key={line} className="flex items-center gap-2.5 text-site-note leading-site-note text-text">
                <Icons.approve aria-hidden className="size-4 shrink-0 text-good" />
                {line}
              </li>
            ))}
          </ul>
        )}
        {welcome && claimableOpen && (
          <div className="w-full pt-6">
            <Field label="Email you’ll sign in with" error={claimError}>
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  placeholder="name@example.com"
                  value={effectiveEmail}
                  onChange={(e) => {
                    setClaimEmail(e.target.value);
                    if (claimError) setClaimError(undefined);
                  }}
                />
              )}
            </Field>
          </div>
        )}
        {failed && (
          <div className="pt-6">
            <ErrorLine>Sign-in didn’t work. Try again.</ErrorLine>
          </div>
        )}
        {refused ? (
          <div className="flex min-h-11 items-center pt-6">
            <button type="button" className={linkLook} onClick={onTryAnother}>
              {INVITE.other}
            </button>
          </div>
        ) : (
          <div className={`w-full ${failed || (welcome && claimableOpen) ? "pt-4" : "pt-8"}`}>
            <OAuthButtons methods={methods} going={claiming ?? going} invited onSignIn={(p) => void handleSignIn(p)} />
            <Agreement />
          </div>
        )}
      </div>
    </SignInFrame>
  );
}
