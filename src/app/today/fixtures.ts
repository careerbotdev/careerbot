import { type FunctionReturnType, getFunctionName } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Path } from "../../../convex/pursuitSteps";
import type { FirstPursuit, SetupStep } from "../../../convex/today";
import { pursuitsFixtures } from "../pursuits/fixtures";
import { LARGER, OFFERED, settingsFixtures } from "../settings/fixtures";
import { yourDataFixtures } from "../settings/yourDataFixtures";
import { type Answers, answer } from "../storyConvex";
import type { TodayRole } from "./data";
import type { Setup } from "./steps";

// Getting started at each stage the boards show, for Today's stories: Setup at its OpenRouter key, first story, Apollo
// key or Google Drive; then your first pursuit starting, choosing a path, on the Outreach path (contacts found, the
// message to send), on the Apply path (the letter written, to apply), after the outreach message and after applying
// (following up), and all done (on Outreach, with Apply too still there). The pursuit is the Pursuits screen's Loadstar
// Systems role, so its people are the same. What the stories do (Start, choosing a path, Outreach too or Apply too,
// Mark Applied, Skip, Hide until later) changes the stage as the server would.

export type Stage = "key" | "story" | "apollo" | "companies" | "roles" | "drive" | "starting" | "choosing" | "outreach" | "apply" | "outreachSent" | "applied" | "done";

const DAY = 86_400_000;
const done = (detail: string | null = null, at: number | null = null): SetupStep => ({ done: true, detail, at });
const todo: SetupStep = { done: false, detail: null, at: null };
const SETUP_ORDER = ["signIn", "key", "story", "review", "goals", "resume", "apollo", "seeds", "companies", "roles", "drive"] as const;
const DONE_LINES: Record<(typeof SETUP_ORDER)[number], string> = {
  signIn: "wren@example.com",
  key: "Key added · $25 a month",
  story: "Ironbridge Logistics, 2020–2023",
  review: "7 roles approved",
  goals: "3 directions · 2 limits",
  resume: "Written",
  apollo: "Key added · 400 credits a month",
  seeds: "Stripe, Samsara, project44 and 4 more",
  companies: "6 targets · 3 maybe",
  roles: "Roles ranked",
  drive: "Skipped",
};
const AI_INCLUDED = OFFERED[0];
// How many Setup steps each stage has done.
const SETUP_DONE: Record<Stage, number> = { key: 1, story: 2, apollo: 6, companies: 7, roles: 9, drive: 10, starting: 11, choosing: 11, outreach: 11, apply: 11, outreachSent: 11, applied: 11, done: 11 };
// The path each stage's pursuit is on.
const PATH: Partial<Record<Stage, Path>> = { outreach: "outreach", apply: "apply", outreachSent: "outreach", applied: "apply", done: "outreach" };

// platform: careerbot.dev's own AI, so there's no key step (AI included up to $5 a month). plan: signed up on their own
// for AI included, $19 a month, not paid yet (Your plan comes first; Pay or choose another) or paid.
export function gettingStartedFixtures(stage: Stage, now = Date.now(), { platform = false, plan, failSkip = false }: { platform?: boolean; plan?: "unpaid" | "paid"; failSkip?: boolean } = {}): Answers {
  let current = stage;
  let path: Path | null = PATH[stage] ?? null;
  let hidden = false;
  const skipped = new Set<"drive" | "apollo" | "seeds">(SETUP_DONE[stage] === 11 ? ["drive"] : []);
  const pursuits = pursuitsFixtures({ now });
  const settings = settingsFixtures({ fresh: stage === "key", drive: false });
  const ranked = pursuits[getFunctionName(api.roles.list)] as (args: object) => { page: TodayRole[] };

  const firstPursuit = (): FirstPursuit | null => {
    if (current === "starting" || SETUP_DONE[current] < 11) return null;
    const started = now - 3 * DAY;
    const reached = now - DAY;
    const sent = current === "outreachSent" || current === "done";
    const applied = current === "applied";
    const outreach = current === "outreach" || current === "outreachSent" || current === "done";
    const apply = current === "apply" || current === "applied";
    return {
      pursuitId: "pur-pm-load" as Id<"pursuits">,
      postingId: "post-pm-load" as Id<"postings">,
      title: "Senior Product Manager, Load Planning",
      company: "Loadstar Systems",
      direction: "Supply Chain Product",
      path,
      applyUrl: "https://jobs.example.com/loadstar/load-planning",
      steps: {
        pursuit: done(null, started),
        tailor: done("Tailored · covers 9 of 11 requirements"),
        path: path ? done(path === "both" ? "Apply and Outreach" : path === "outreach" ? "Outreach" : "Apply") : todo,
        contacts: outreach ? done("6 contacts") : todo,
        message: sent ? done("Sent to Rafael Duarte", reached) : todo,
        letter: apply ? done("Letter written · 3 answers kept") : todo,
        applied: applied ? done(null, reached) : todo,
        followUp: current === "done" ? done(null, now) : { done: false, detail: null, at: sent || applied ? reached + 7 * DAY : null },
      },
    };
  };

  // Finding companies: three of nine directions filled in so far, one with criteria to review, one whose fill-in
  // failed and one never filled in.
  const directionsFor = (): Setup["directions"] =>
    stage === "companies"
      ? {
          filling: { done: 3, total: 9 },
          rows: [
            { id: "dir-supply" as Id<"items">, name: "Supply Chain Product", state: "review" },
            { id: "dir-partners" as Id<"items">, name: "Partnerships", state: "failed" },
            { id: "dir-cs" as Id<"items">, name: "Customer Success", state: "fillIn" },
            { id: "dir-ops" as Id<"items">, name: "Business Operations", state: "filling" },
          ],
        }
      : { filling: null, rows: [] };

  const setup = (): Setup => {
    const n = SETUP_DONE[current];
    const steps = Object.fromEntries(
      SETUP_ORDER.map((k, i) => [k, i < n ? done(k === "drive" && !skipped.has("drive") ? "Connected · wren@example.com" : DONE_LINES[k]) : k === "drive" && skipped.has("drive") ? done("Skipped") : todo]),
    ) as Setup["steps"];
    steps.plan = plan === "paid" ? done("AI included · $19 a month") : todo;
    if (skipped.has("seeds")) steps.seeds = done("Skipped");
    if (platform) {
      steps.signIn = done(plan === "unpaid" ? DONE_LINES.signIn : `${DONE_LINES.signIn} · AI included up to $5 a month`);
      steps.key = done("CareerBot’s AI · $5 a month");
      if (skipped.has("apollo")) steps.apollo = done("Skipped");
    }
    return { workspaceId: "ws", hidden, storyUsdPerWord: stage === "story" ? null : 0.00002, platformAi: platform ? { allowanceUsd: plan === "unpaid" ? 0 : 5 } : null, plan: plan ? { name: "AI included", price: AI_INCLUDED.price, needsPayment: plan === "unpaid" } : null, firstStory: null, skipped: [...skipped], steps, firstPursuit: firstPursuit(), directions: directionsFor() };
  };

  return {
    ...settings,
    // Saving the key and budget at the key stage completes that step.
    ...answer(api.openrouterKey.save, (args) => {
      const save = settings[getFunctionName(api.openrouterKey.save)] as (a: typeof args) => { ok: true } | { ok: false; message: string };
      const saved = save(args);
      if (saved.ok && current === "key") current = "story";
      return saved;
    }),
    ...pursuits,
    ...(stage === "apollo" ? answer(api.apolloKey.status, () => ({ set: false as const })) : {}),
    // Nothing in the workspace yet: Getting started offers to bring it from another copy.
    ...(stage === "key" || stage === "story" ? yourDataFixtures("empty") : {}),
    ...answer(api.today.setup, setup),
    // Your plan's pane: their plan, and the others on offer.
    ...(plan
      ? {
          ...answer(api.plans.mine, () => ({
            planId: AI_INCLUDED.id,
            name: AI_INCLUDED.name,
            price: AI_INCLUDED.price,
            listPrice: AI_INCLUDED.price,
            allowanceUsd: plan === "unpaid" ? 0 : 5,
            includedUsd: 5,
            source: "platform" as const,
            ownKey: "optional" as const,
            status: "active" as const,
            periodEnd: plan === "paid" ? now + 30 * DAY : null,
            cancelAt: null,
            disputed: false,
            needsPayment: plan === "unpaid",
            needsVerifiedEmail: false,
            paid: plan === "paid",
            creditUsd: 0,
            topUps: plan === "paid" ? AI_INCLUDED.topUps : [],
            topUpMarginPct: AI_INCLUDED.topUpMarginPct,
            larger: plan === "paid" ? LARGER : [],
            switchable: plan === "paid" ? LARGER.map((l) => ({ ...l, ownKey: "optional" as const })) : [],
          })),
          ...answer(api.plans.offered, () => OFFERED),
        }
      : {}),
    // The first check of roles, partway: every board read, sorting under way.
    ...answer(api.roles.firstCheck, () => ({ boards: { read: 9, total: 9 }, describing: 0, sorting: 574, judging: 120, ranked: 0, cap: 2000, pass: { status: "running" as const, error: null } })),
    ...answer(api.directions.detail, () => "job-fill" as Id<"jobs">),
    ...answer(api.estimates.costs, () => ({ directionDetail: 0.012 }) as FunctionReturnType<typeof api.estimates.costs>),
    ...answer(api.today.roles, () => ranked({ filters: {} }).page.filter((r) => r.level === "strong" && !r.pursuit)),
    // Opening a step must not wait for a daily list that hasn't loaded yet.
    ...answer(api.review.summary, () => hidden ? { total: 0, groups: [] } : undefined),
    ...answer(api.resume.updates, () => []),
    ...answer(api.factChanges.documents, () => []),
    ...answer(api.activity.list, () => []),
    ...answer(api.today.hideSetup, ({ hidden: h }) => {
      hidden = h;
    }),
    ...answer(api.today.skipStep, ({ step, skipped: on }) => {
      if (step === "seeds" && on && failSkip) {
        failSkip = false;
        throw new Error("Offline");
      }
      if (on) skipped.add(step);
      else skipped.delete(step);
      if (on && current === "drive") current = "starting";
    }),
    ...answer(api.pursuits.start, () => {
      current = "choosing";
      return "pur-pm-load" as Id<"pursuits">;
    }),
    ...answer(api.pursuits.setPath, ({ path: p }) => {
      path = p ?? null;
      if (current === "choosing" && p) current = p === "apply" ? "apply" : "outreach";
    }),
    ...answer(api.pursuits.setStatus, ({ status }) => {
      current = status === "applied" ? "applied" : "apply";
    }),
  };
}
