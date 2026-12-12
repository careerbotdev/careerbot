"use client";

import { useMutation } from "convex/react";
import { useEffect } from "react";
import { api } from "../../../convex/_generated/api";
import { toast } from "@/components/Toast";
import { RELEASES, releaseAnchor, VERSION } from "../changelog/releases";

// What's new: the first time someone opens a newer version of the app than they used before, a quiet toast says so
// (using the release's title when it has one), with What's new to read its notes on the changelog (in a new tab, so
// their work stays open). Quiet maintenance releases without self-hoster steps still record the version as seen
// without interrupting with a toast. Never on a first visit, and not in the demo.
export function WhatsNew({ version = VERSION }: { version?: string }) {
  const saw = useMutation(api.updates.sawVersion);
  useEffect(() => {
    if (!version) return;
    let live = true;
    const current = RELEASES.find((r) => r.version === version);
    saw({ version })
      .then((show) => {
        if (!show || !live) return;
        if (current?.quiet && !current.needsAction) return;
        toast({
          message: current?.title ? `Updated to ${version} — ${current.title}` : `Updated to CareerBot ${version}`,
          action: { label: "What’s new", run: () => window.open(`/changelog#${releaseAnchor(version)}`, "_blank", "noopener") },
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [saw, version]);
  return null;
}
