"use client";

import { useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Cards } from "./Cards";
import { Closing } from "./Closing";
import { CtaBand } from "./CtaBand";
import { MOVED } from "./nav";
import { Pains } from "./Pains";
import { costAnswer, HomePricing } from "./Pricing";
import { Questions } from "./Questions";
import type { OfferedPlans, SignupMode } from "./serverData";
import { SiteFrame } from "./SiteFrame";
import { SiteHero } from "./SiteHero";
import { Start } from "./Start";
import { Steps } from "./Steps";
import { goToWaitlist, WAITLIST_ID } from "./Waitlist";
import { CTA_BAND, HOME_QUESTIONS } from "./words";

// Home, the public website at careerbot.dev for signed-out visitors (Website v4 — Pages, Home), led by the reader's
// pain: the hero, Where job searches go wrong, a call to action, Where it starts (your resume or your career), How
// CareerBot fixes it, the two cards (Open source, and It writes boldly), Pricing (the plans on offer), a few questions
// and the close. Joining on any
// form shows it's done on all of them. Arriving at /#waitlist (the sign-in page's Get notified, the privacy page's)
// puts the cursor in the hero's form; an address from before the site was split into pages (/#features, /#open-source,
// /#questions) opens the page it moved to.

export function Website({ initialOffered, initialSignups }: { initialOffered?: OfferedPlans; initialSignups?: SignupMode } = {}) {
  const [joined, setJoined] = useState(false);
  const liveOffered = useQuery(api.plans.offered);
  const liveSignups = useQuery(api.platform.signupMode);
  const offered = liveOffered ?? initialOffered;
  const open = (liveSignups ?? initialSignups) === "open";
  const join = () => setJoined(true);
  useEffect(() => {
    const moved = MOVED[location.hash];
    if (moved) location.replace(moved);
    else if (location.hash === `#${WAITLIST_ID}`) goToWaitlist();
  }, []);
  const questions = HOME_QUESTIONS.map((item) =>
    item.q === "What does it cost?" ? { ...item, a: costAnswer(offered) } : item,
  );
  return (
    <SiteFrame form="hero" joined={joined} open={open}>
      <SiteHero joined={joined} onJoined={join} open={open} />
      <Pains />
      <CtaBand {...CTA_BAND} source="band-pains" joined={joined} onJoined={join} open={open} />
      <Start />
      <Steps />
      <Cards />
      <HomePricing initialOffered={initialOffered} open={open} />
      <Questions items={questions} />
      <Closing source="closing" doorOnPhone={false} joined={joined} onJoined={join} open={open} />
    </SiteFrame>
  );
}
