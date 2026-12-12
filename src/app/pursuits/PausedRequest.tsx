"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { type ReactNode, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/Button";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";

// Act only on the earlier request. Neither action submits or clears a draft in the pane.
export function PausedRequest({ jobId, amount, error, children }: { jobId: Id<"jobs">; amount?: string | null; error?: string | null; children: ReactNode }) {
  const resume = useMutation(api.jobs.resume);
  const cancel = useMutation(api.jobs.cancel);
  const running = useRef(false);
  const [busy, setBusy] = useState<"resume" | "cancel" | null>(null);
  const failed = (e: unknown) => toast({ message: e instanceof ConvexError ? String(e.data) : "Couldn’t update the request.", icon: "failed" });
  const run = async (which: "resume" | "cancel", work: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(which);
    try {
      await work();
    } catch (e) {
      failed(e);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 border-l-2 border-caution pl-3">
      <div role="status">
        <Text size="sm" className="wrap-anywhere">{children}</Text>
        {error && <Text size="sm" muted>{error}</Text>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy === "resume"} loadingLabel="Resuming" reason={busy === "cancel" ? "Cancelling this request." : undefined} detail="Tries the paused request again within your budget. You can cancel it in Activity." note={amount ?? "Uses your AI budget"} onClick={() => void run("resume", () => resume({ jobId }))}>
          Resume
        </Button>
        <Button size="sm" variant="ghost" loading={busy === "cancel"} loadingLabel="Cancelling" reason={busy === "resume" ? "Resuming this request." : undefined} detail="Stops the paused request. To try again, send another request." note="Free" onClick={() => void run("cancel", () => cancel({ jobId }))}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
