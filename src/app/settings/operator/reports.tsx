"use client";

import { usePaginatedQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { Button } from "@/components/Button";
import { Text } from "@/components/Text";

// A report spans several transactions. Show only the completed result, not running totals. Reopening the pane
// or asking for a refresh takes another reading without subscribing to every change in every workspace.
export function useReport<T>(load: () => Promise<T>, label: string) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ version: number; value?: T; error?: string }>();
  useEffect(() => {
    let current = true;
    void load().then(
      (value) => { if (current) setResult({ version, value }); },
      (e: unknown) => { if (current) setResult({ version, error: e instanceof ConvexError ? String(e.data) : "Couldn’t load the report." }); },
    );
    return () => { current = false; };
  }, [load, version]);
  const loading = result?.version !== version;
  const refresh = () => setVersion((v) => v + 1);
  const control = (
    <div className="flex flex-wrap items-center gap-2">
      {!loading && result?.error && <Text size="sm">{result.error}</Text>}
      <Button size="sm" loading={loading} loadingLabel="Loading" detail={`Checks ${label} again.`} note="Free" onClick={refresh}>
        Refresh
      </Button>
    </div>
  );
  return { value: loading ? undefined : result?.value, refresh, control };
}

// An invite needs every available plan. Only the Plans pane needs to count the people on each one.
export function usePlans(enabled: boolean, count: boolean) {
  const plans = usePaginatedQuery(api.plans.list, enabled ? {} : "skip", { initialNumItems: 50 });
  const counts = usePaginatedQuery(api.plans.counts, count ? {} : "skip", { initialNumItems: 200 });
  useEffect(() => {
    if (plans.status === "CanLoadMore") plans.loadMore(50);
    if (counts.status === "CanLoadMore") counts.loadMore(200);
  }, [plans, counts]);
  if (!enabled || plans.status !== "Exhausted") return;
  const people = new Map<string, number>();
  const ready = count && counts.status === "Exhausted";
  if (ready) for (const { id, n } of counts.results) people.set(id, (people.get(id) ?? 0) + n);
  return plans.results.map((p) => ({ ...p, people: ready ? people.get(p._id) ?? 0 : null }));
}
