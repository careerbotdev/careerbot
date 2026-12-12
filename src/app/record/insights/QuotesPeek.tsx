"use client";

import Link from "next/link";
import { SourceQuote } from "@/components/BuiltOn";
import { Icons } from "@/components/icons";
import type { Insight, Quote } from "./words";

// What an insight read from their stories is built on, beside it (the third pane; a drawer on medium screens, a sheet
// on a phone): the words of each story it quotes, grouped by story, with the story's version, and a way to the story.
// Stands where FactsPeek is while facts are off (convex/factsSwitch).
export function QuotesPeek({ insight }: { insight: Insight }) {
  const groups = new Map<string, Quote[]>();
  for (const q of insight.quotes) groups.set(q.narrativeId, [...(groups.get(q.narrativeId) ?? []), q]);
  return (
    <div className="-mx-4 -mb-4 flex flex-col">
      {[...groups].map(([id, quotes]) => (
        <section key={id} aria-label={quotes[0].story} className="flex flex-col">
          <h3 className="flex items-center gap-1.5 px-4 pt-3.5 pb-1.5">
            <Icons.story size={14} aria-hidden className="shrink-0 text-muted" />
            <span className="min-w-0 truncate text-label leading-label font-medium text-text">{quotes[0].story}</span>
            <span className="text-label leading-label text-muted tabular-nums">{quotes.length}</span>
            <span className="flex-1" />
            <Link href={`/record/story?story=${id}`} className="tap shrink-0 text-label leading-label text-muted underline decoration-border underline-offset-3 hover:text-text hover:decoration-text">
              Open story
            </Link>
          </h3>
          {quotes.map((q) => (
            <div key={q.text} className="border-t px-4 py-2.5">
              <SourceQuote text={q.text} source={q.from} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
