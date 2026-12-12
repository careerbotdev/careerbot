"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { dollars, topUpCents } from "../../../convex/prices";
import { buttonLook } from "@/components/Button";
import { Icons } from "@/components/icons";
import { Closing } from "./Closing";
import { Section } from "./Section";
import { SiteFrame } from "./SiteFrame";
import { PRICING } from "./words";

// Pricing (Website v4 — Pages, Pricing — large, and Home's Pricing band): careerbot.dev's public plans as an operator
// made them (plans.offered: name, price, summary, what each includes), then running it yourself, free. The page lists
// each between hairlines, its price at the right, with what it includes and, while sign-ups are open, Choose <plan>
// (sign-up with it chosen: /sign-in?plan=, then Stripe's checkout; OnToPlan), then a note on top-ups (the amounts the
// plans sell, with their price) and how to get in (sign-ups by invitation or a waitlist: join the waitlist below). Home shows the
// same plans side by side, the first marked by a dark rule, with See pricing. Nothing shows until the plans are read,
// so the page never shows plans that aren't on offer.

type Offered = FunctionReturnType<typeof api.plans.offered>;
type Row = { id?: string; name: string; price: string; per: string | null; summary: string; features: string[] };

const price = (p: Offered[number]["price"]) => (p ? `$${(p.cents / 100).toFixed(p.cents % 100 ? 2 : 0)}` : PRICING.free);
const per = (p: Offered[number]["price"]) => (p ? PRICING.per[p.interval] : null);

// The plans on offer, then running it yourself.
function rows(offered: Offered): Row[] {
  return [
    ...offered.map((p) => ({ id: p.id, name: p.name, price: price(p.price), per: per(p.price), summary: p.summary ?? "", features: p.features })),
    { ...PRICING.yourself, price: PRICING.free, per: null },
  ];
}

// The top-up amounts the plans sell, in words ("$5, $10 or $20 of AI"), with what each costs when that's more than the AI
// it buys and every plan selling top-ups prices them alike ("$5 of AI for $6.25, …"); null when none sells any.
function topUpWords(offered: Offered) {
  const selling = offered.filter((p) => p.topUps.length);
  const amounts = [...new Set(selling.flatMap((p) => p.topUps))].sort((a, b) => a - b);
  if (!amounts.length) return null;
  const margins = new Set(selling.map((p) => p.topUpMarginPct));
  const margin = margins.size === 1 ? [...margins][0] : 0;
  const list = (words: string[]) => (words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);
  if (!margin) return `${list(amounts.map((n) => `$${n}`))} of AI`;
  return list(amounts.map((n, i) => `$${n}${i === 0 ? " of AI" : ""} for ${dollars(topUpCents(n, margin))}`));
}

export function PricingPage() {
  const [joined, setJoined] = useState(false);
  const offered = useQuery(api.plans.offered);
  const signups = useQuery(api.platform.signupMode);
  const topUps = offered ? topUpWords(offered) : null;
  return (
    <SiteFrame form="closing" joined={joined}>
      <Section className="pt-12 pb-22 md:pt-18 md:pb-30 lg:pt-26 lg:pb-36" inner="flex flex-col gap-8 md:gap-10 lg:flex-row lg:justify-between">
        <h1 className="text-site-hero-sm leading-site-hero-sm tracking-site-hero-sm font-semibold lg:w-100 lg:shrink-0 lg:text-site-hero lg:leading-site-hero lg:tracking-site-hero">
          {PRICING.heading}
        </h1>
        <div className="flex min-h-100 flex-col lg:w-180 lg:shrink-0">
          {offered &&
            rows(offered).map((r) => (
              <div key={r.name} className="flex flex-col gap-4 border-t border-border py-6 md:gap-5 md:py-8">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-8">
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <h2 className="text-site-question-sm leading-site-question-sm tracking-site-question-sm font-semibold md:text-title-lg md:leading-title-lg md:tracking-title-lg">
                      {r.name}
                    </h2>
                    {r.summary && <p className="text-site-body-sm leading-site-body-sm text-muted md:text-site-answer md:leading-site-answer">{r.summary}</p>}
                  </div>
                  <Price price={r.price} per={r.per} />
                </div>
                {r.features.length > 0 && (
                  <ul className="flex flex-col gap-2.5">
                    {r.features.map((f) => (
                      <li key={f} className="flex items-start gap-3 text-site-body-sm leading-site-body-sm md:text-site-answer md:leading-site-answer">
                        <Icons.approve aria-hidden="true" className="mt-1 shrink-0 text-good md:mt-1.5" />
                        {f}
                      </li>
                    ))}
                  </ul>
                )}
                {signups === "open" && r.id && (
                  <a href={`/sign-in?plan=${r.id}`} className={buttonLook("primary", "h-13! self-start rounded-site-field! px-6! text-site-control! leading-site-control! font-semibold!", "lg")}>
                    {PRICING.choose(r.name)}
                  </a>
                )}
              </div>
            ))}
          {offered && (
            <div className="flex flex-col gap-2 border-t border-border pt-6 text-site-note leading-site-note text-muted md:pt-7">
              {topUps && <p>{PRICING.topUps(topUps)}</p>}
              {signups && <p>{signups === "open" ? PRICING.open : PRICING.invite}</p>}
            </div>
          )}
        </div>
      </Section>
      <Closing own source="pricing-closing" joined={joined} onJoined={() => setJoined(true)} />
    </SiteFrame>
  );
}

function Price({ price, per }: { price: string; per: string | null }) {
  return (
    <p className="flex shrink-0 items-baseline gap-1.5">
      <span className="text-site-statement-sm leading-site-statement-sm tracking-site-statement-sm font-semibold md:text-site-statement md:leading-site-statement md:tracking-site-statement">
        {price}
      </span>
      {per && <span className="text-site-body-sm leading-site-body-sm text-muted md:text-site-answer md:leading-site-answer">{per}</span>}
    </p>
  );
}

// Home's Pricing band: the plans side by side (stacked on a phone), each its price, name and line, then See pricing.
// Shows nothing while there's no plan on offer.
export function HomePricing() {
  const offered = useQuery(api.plans.offered);
  if (!offered?.length) return null;
  return (
    <Section className="pb-14 md:pb-24 lg:pb-30" inner="flex flex-col gap-6 md:gap-10 lg:gap-14">
      <h2 className="flex flex-col text-site-section-sm leading-site-section-sm tracking-site-section-sm font-semibold md:text-site-headline-sm md:leading-site-headline-sm md:tracking-site-headline-sm lg:text-site-headline lg:leading-site-headline lg:tracking-site-headline">
        <span>{PRICING.heading}</span>
        <span className="text-muted">{PRICING.sub}</span>
      </h2>
      <div className="flex flex-col gap-8 md:flex-row md:gap-12">
        {rows(offered).map((r, i) => (
          <div key={r.name} className={`flex min-w-0 flex-1 flex-col gap-2 border-t pt-5 md:gap-3 md:pt-6 ${i === 0 ? "border-text" : "border-border"}`}>
            <Price price={r.price} per={r.per} />
            <h3 className="text-site-card-heading leading-site-card-heading tracking-site-card-heading font-semibold">{r.name}</h3>
            {r.summary && <p className="text-site-body-sm leading-site-body-sm text-muted md:text-site-body-lg-sm md:leading-site-body-lg-sm">{r.summary}</p>}
          </div>
        ))}
      </div>
      <a href="/pricing" className="flex h-11 items-center gap-1.5 self-start text-site-point leading-site-point font-semibold text-text md:h-auto md:text-site-nav md:leading-site-nav">
        {PRICING.all}
        <Icons.onward aria-hidden="true" className="shrink-0" />
      </a>
    </Section>
  );
}
