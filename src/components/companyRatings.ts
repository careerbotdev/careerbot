import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

type Input = FunctionArgs<typeof api.enrich.rateMany>;
type Before = FunctionReturnType<typeof api.enrich.rateMany>;
type RateMany = (args: Input) => Promise<Before>;

// Serial, bounded writes; every successful chunk schedules a self-contained targeted rank refresh.
// A failed chunk leaves earlier chunks visible and undoable, rather than pretending the whole selection succeeded.
export async function rateCompanies(rate: RateMany, changes: Input["changes"]) {
  const before: Before = [];
  let error: unknown;
  try {
    for (let i = 0; i < changes.length; i += 50) {
      before.push(...await rate({ changes: changes.slice(i, i + 50) }));
    }
  } catch (e) {
    error = e;
  }
  return { before, error };
}
