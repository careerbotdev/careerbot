"use client";

import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Closing } from "./Closing";
import { costAnswer } from "./Pricing";
import { Questions } from "./Questions";
import { SiteFrame } from "./SiteFrame";
import { DEMO_QUESTION, DEMO_URL, FAQ } from "./words";

// Questions (Website v4 — Pages, Questions), public at /questions: every question with its answer, and the close,
// whose form is the page's own. `demo`: the demo's way in (DEMO_URL, set once it's live); with it, Can I try it first?
// comes before the last question, with Open the demo under its answer.
export function QuestionsPage({ demo = DEMO_URL }: { demo?: string }) {
  const [joined, setJoined] = useState(false);
  const offered = useQuery(api.plans.offered);
  const open = useQuery(api.platform.signupMode) === "open";
  const base = FAQ.map((item) => {
    if (item.q === "What does it cost?") return { ...item, a: costAnswer(offered) };
    if (item.q === "When can I use it?" && open) {
      return {
        ...item,
        a: "Now. Sign up for the hosted version at Pricing, or run your own copy from the source on GitHub.",
        link: { label: "See pricing", href: "/pricing" },
      };
    }
    return item;
  });
  const items = demo ? [...base.slice(0, -1), { q: DEMO_QUESTION.q, a: DEMO_QUESTION.a, link: { label: DEMO_QUESTION.link, href: demo } }, ...base.slice(-1)] : base;
  return (
    <SiteFrame form="closing" joined={joined} open={open}>
      <Questions page items={items} />
      <Closing own open={open} source="questions-closing" joined={joined} onJoined={() => setJoined(true)} />
    </SiteFrame>
  );
}
