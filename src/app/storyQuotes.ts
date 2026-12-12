import { type StorySource, storyName } from "../../convex/resumeDoc";
import type { BuiltOnSource } from "@/components/BuiltOn";

// Their stories by id as the server gives them (title and kind), to name a quote's story.
export type StoryNames = Record<string, { title: string; kind: string; version?: number; unavailable?: boolean }>;

// The passages a line quotes, as Built on shows them: each quote as stored, with its story and the version it was
// written from, opening the story. Every document's Built on goes through this.
export function quotesOf(sources: StorySource[] | undefined, stories: StoryNames): BuiltOnSource[] {
  return (sources ?? []).flatMap((s) => {
    const story = stories[s.narrativeId];
    const status = story?.unavailable ? " · No longer a source" : story?.version !== undefined && story.version !== s.version ? " · Story changed since" : "";
    return s.quotes.map((text): BuiltOnSource => ({ kind: "quote", text, source: story ? storyName(story, s.version) + status : "A deleted story", ...(story ? { href: `/record/story?story=${s.narrativeId}` } : {}) }));
  });
}

// What a written line or paragraph rests on: its quotes, then (on one from before stories were the record) the
// approved facts it cites that still read in the record (`facts`, by id).
export function lineSources(line: { factIds?: string[]; sources?: StorySource[] }, facts: Record<string, string>, stories: StoryNames): BuiltOnSource[] {
  return [...quotesOf(line.sources, stories), ...(line.factIds ?? []).flatMap((id): BuiltOnSource[] => (facts[id] ? [{ kind: "fact", text: facts[id], source: "Approved fact", approved: true }] : []))];
}
