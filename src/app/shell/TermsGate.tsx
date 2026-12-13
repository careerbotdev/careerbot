"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { TERMS_UPDATED_LABEL } from "../../../convex/terms";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { toast } from "@/components/Toast";
import { useSignOut } from "../localDrafts";
import { DEMO, SELF_HOSTED } from "../mode";

// Prompts signed-in careerbot.dev users once when they haven't yet accepted the current Terms of Service
// (existing accounts before acceptance tracking started, or whenever TERMS_VERSION is updated).
export function TermsGate() {
  const me = useQuery(api.users.me, SELF_HOSTED || DEMO ? "skip" : {});
  const acceptTerms = useMutation(api.users.acceptTerms);
  const signOut = useSignOut();
  const [saving, setSaving] = useState(false);

  if (SELF_HOSTED || DEMO || !me?.needsTermsAcceptance) return null;

  const accept = async () => {
    setSaving(true);
    try {
      await acceptTerms({});
      toast({ message: "Terms accepted" });
    } catch {
      toast({ message: "Couldn’t save your acceptance. Try again.", icon: "failed" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={() => {}}
      title="Updated Terms of Service"
      footer={
        <>
          <Button variant="ghost" detail="Signs out of this session without accepting the updated terms." note="Free" onClick={() => void signOut()}>
            Sign out
          </Button>
          <Button variant="primary" loading={saving} loadingLabel="Saving" detail="Records your acceptance of CareerBot’s current Terms of Service." note="Free" onClick={() => void accept()}>
            I agree
          </Button>
        </>
      }
    >
      <p className="text-body-md leading-body-md text-text">
        Please review and accept CareerBot’s{" "}
        <a href="/terms" target="_blank" rel="noreferrer" className="underline hover:text-muted">
          Terms of Service
        </a>{" "}
        (updated {TERMS_UPDATED_LABEL}) and{" "}
        <a href="/privacy" target="_blank" rel="noreferrer" className="underline hover:text-muted">
          Privacy Policy
        </a>{" "}
        to continue using careerbot.dev.
      </p>
    </Dialog>
  );
}
