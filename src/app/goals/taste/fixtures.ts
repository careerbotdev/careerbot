import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { TASTE_LIMIT } from "../../../../convex/tasteRules";
import { answer, type Answers } from "../../storyConvex";

type Data = FunctionReturnType<typeof api.taste.get>;
type Preference = Data["preferences"][number];
export type TasteState = "empty" | NonNullable<Data["sample"]>["status"];

// The draft stories share these decisions. The sample and the resume reference can be reviewed independently.
export function tasteFixtures(state: TasteState = "done"): Answers {
  let serial = 0;
  let preferences: Preference[] = [];
  const save = (text: string, source: Preference["source"], on = true) => {
    if (preferences.length >= TASTE_LIMIT) throw new ConvexError("Delete a preference to make room for another.");
    if (preferences.some((p) => p.text.toLowerCase() === text.trim().toLowerCase())) throw new ConvexError("That preference is already in Taste.");
    const id = `preference-${++serial}` as Id<"tastePreferences">;
    preferences = [...preferences, { id, text: text.trim(), source, on }];
    return id;
  };
  const label = "A letter to the plant managers";
  let sample: Data["sample"] = state === "empty" ? null : { label, status: state, error: state === "failed" ? "The analysis stopped before it finished." : null };
  const sampleSuggestion = "Give the team credit for the shared result and name the part I owned.";
  let suggestions: Data["suggestions"] = [];
  if (state !== "empty") {
    save("Use the words I’d use on the plant floor. Say what changed for the people doing the work.", "you");
    save("When a number matters, include the starting point.", "resume");
    save("Skip the compliments. Start with a problem we have in common.", "pursuit", false);
    save("Keep sentences short, with one idea in each.", "sample");
    if (state === "done") suggestions.push({ key: "sample:credit", from: label, text: sampleSuggestion });
    suggestions.push({ key: "resume:scope", from: "Supply planning resume", text: "Work the scale of the job into the sentence about what I did." });
  }
  return {
    ...answer(api.taste.get, () => ({ preferences, sample, suggestions })),
    ...answer(api.taste.add, ({ text, source }) => save(text, source)),
    ...answer(api.taste.edit, ({ id, text, previousText, on }) => {
      preferences = preferences.map((p) => {
        if (p.id !== id) return p;
        if (previousText !== undefined && p.text !== previousText) throw new ConvexError("This preference changed. Open it again to edit the latest version.");
        return { ...p, text: text ?? p.text, on: on ?? p.on };
      });
    }),
    ...answer(api.taste.remove, ({ id }) => { preferences = preferences.filter((p) => p.id !== id); }),
    ...answer(api.taste.review, ({ key, text }) => {
      if (!suggestions.some((s) => s.key === key)) throw new ConvexError("That suggestion is no longer available.");
      if (text !== undefined) save(text, "sample");
      suggestions = suggestions.filter((s) => s.key !== key);
    }),
    ...answer(api.tasteSamples.analyze, ({ label }) => {
      const jobId = `sample-${++serial}` as Id<"jobs">;
      sample = { label, status: "done", error: null };
      suggestions = suggestions.filter((s) => s.key.startsWith("resume:"));
      if (!preferences.some((p) => p.text === sampleSuggestion)) suggestions.unshift({ key: `${jobId}:credit`, from: label, text: sampleSuggestion });
      return jobId;
    }),
    ...answer(api.tasteSamples.remove, () => {
      sample = null;
      suggestions = suggestions.filter((s) => s.key.startsWith("resume:"));
    }),
  };
}
