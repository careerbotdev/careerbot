"use client";

import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { api } from "../../../convex/_generated/api";
import { pursuitHref } from "../../../convex/pursuitSteps";
import { Button } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";

// A pursuit opens in the panel of Pursuits, as its role or, with no open role, as itself.
export function PursuitLink({ id }: { id: string }) {
  const p = useQuery(api.pursuits.find, { id });
  const router = useRouter();
  useEffect(() => {
    if (p) router.replace(`${pursuitHref(p)}${p.directionId && p.postingId ? `&direction=${p.directionId}` : ""}`);
  }, [p, router]);
  return p === null ? <MissingItem kind="Pursuit" onBack={() => router.replace("/pursuits")} /> : null;
}

export function MissingItem({ kind, onBack }: { kind: "Role" | "Pursuit"; onBack: () => void }) {
  return (
    <div role="status" className="min-h-0 flex-1 overflow-y-auto">
      <EmptyState
        icon={kind === "Role" ? "roles" : "pursuits"}
        title={`${kind} not found`}
        action={
          <Button variant="primary" size="lg" detail="Return to the list of roles and pursuits." note="Free" onClick={onBack}>
            Back to Pursuits
          </Button>
        }
      />
    </div>
  );
}
