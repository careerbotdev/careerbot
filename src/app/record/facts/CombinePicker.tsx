"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { aboutUsd } from "../../costs";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { CostEstimate } from "@/components/CostEstimate";
import { Dialog } from "@/components/Dialog";
import { toast } from "@/components/Toast";
import { type Fact, failed, isOwnedBy, type RecordData, sourceLine } from "./shared";

export const COMBINE_WITH = "Writes one fact from this one and the ones you pick, keeping every claim of each. It comes to Review to combine, edit or keep separate.";

// The other approved facts of the fact's role or project, which it can be combined with.
export const combinable = (r: RecordData, f: Fact) =>
  r.facts.filter((x) => x.id !== f.id && x.status === "approved" && isOwnedBy(f.projectKey ? { projectKey: f.projectKey } : { roleKey: f.roleKey ?? "" })(x));

// Combine with…: a checklist of the other approved facts in the fact's role or project. Combining asks for one wording
// of them all, which comes back as a Tells one story card.
export function CombinePicker({ r, f, open, onOpenChange }: { r: RecordData; f: Fact; open: boolean; onOpenChange: (open: boolean) => void }) {
  const costs = useQuery(api.estimates.costs, {});
  const start = useMutation(api.combine.start);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const others = combinable(r, f);
  const chosen = others.filter((x) => picked.has(x.id));
  const cost = aboutUsd(costs?.duplicates);
  const close = (o: boolean) => {
    if (!o) setPicked(new Set());
    onOpenChange(o);
  };
  const go = () => {
    if (!chosen.length || busy) return;
    setBusy(true);
    const n = chosen.length + 1;
    void start({ ids: [f.id, ...chosen.map((x) => x.id)] })
      .then((job) => {
        toast({ message: job ? `Combining ${n} facts` : "Those facts are already being combined", icon: job ? "running" : "failed" });
        close(false);
      }, failed)
      .finally(() => setBusy(false));
  };
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Combine with…"
      footer={
        <>
          <Button onClick={() => close(false)}>Cancel</Button>
          <span className="flex-1" />
          {cost && <CostEstimate amount={cost} className="self-center" />}
          <Button variant="primary" disabled={!chosen.length || busy} detail={COMBINE_WITH} note={cost ?? "Uses your AI budget"} onClick={go}>
            {chosen.length ? `Combine ${chosen.length + 1} facts` : "Combine"}
          </Button>
        </>
      }
    >
      <p className="text-body-md leading-body-md text-text">{f.data.text}</p>
      <p className="text-body-sm leading-body-sm text-muted">Pick the facts that tell the same story.</p>
      <ul className="flex flex-col">
        {others.map((x) => (
          <li key={x.id} className="border-t py-2.5">
            <Checkbox
              label={x.data.text}
              description={sourceLine(r, x)}
              checked={picked.has(x.id)}
              onChange={(on) =>
                setPicked((before) => {
                  const next = new Set(before);
                  if (on) next.add(x.id);
                  else next.delete(x.id);
                  return next;
                })
              }
            />
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
