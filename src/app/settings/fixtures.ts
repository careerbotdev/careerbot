import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { CatalogModel, Reasoning } from "../../../convex/aiSettings";
import type { BudgetStatus } from "../../../convex/budgets";
import { AI_TASKS, type AiTask, DECISIONS_OK } from "../../../convex/aiTasks";
import { answer, type Answers } from "../storyConvex";

// Fixture data for the Settings stories: Wren's workspace with all three keys, a $25 AI budget with $6.40 spent,
// DeepSeek v4.1 Flash for every task but Reading projects (Claude Sonnet 5.5, high reasoning) and Sorting roles (Jev 1.14),
// and
// the recommended models priced against 30 days of use, and Google Drive connected with 14 Docs synced. Mutations and
// actions change the fixtures as the real ones do. `fresh`: a new workspace (no keys, no budget, no model, no Drive), for
// Getting started; `drive: false`: Drive not connected; `allowance`: on careerbot.dev with no OpenRouter key, CareerBot's
// AI within a $5 allowance, with `spentUsd` of it spent this month (adding a key in Connections takes the allowance away),
// Plus on offer as a larger plan, with `unverified` an email that isn't verified and no card on file (no allowance), and
// with `paid` on AI included, paid through Stripe.

type Choice = { model: string; reasoning?: Reasoning };
type TestCall = FunctionReturnType<typeof api.jobs.latestTestCall>;

const DAY = 24 * 60 * 60 * 1000;
const ALLOWANCE_USD = 5;
const at = (iso: string) => new Date(iso).getTime();

export const CATALOG: CatalogModel[] = [
  { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek: DeepSeek V4.1 Flash", inPerM: 0.1, outPerM: 0.4, contextLength: 262144, reasoning: true, json: true, decisions: false },
  { id: "openai/gpt-6-luna", name: "OpenAI: GPT-6 Luna", inPerM: 0.05, outPerM: 0.4, contextLength: 400000, reasoning: true, json: true, decisions: false },
  { id: "google/gemini-3.8-flash", name: "Google: Gemini 3.8 Flash", inPerM: 0.3, outPerM: 2.5, contextLength: 1048576, reasoning: true, json: true, decisions: false },
  { id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5", inPerM: 2, outPerM: 10, contextLength: 1000000, reasoning: true, json: true, decisions: false },
  { id: "mistralai/mistral-medium-4", name: "Mistral: Mistral Medium 4", inPerM: 0.4, outPerM: 2, contextLength: 131072, reasoning: false, json: true, decisions: false },
  { id: "qwen/qwen3.8-flash", name: "Qwen: Qwen3.8 Flash", inPerM: 0.15, outPerM: 0.47, contextLength: 262144, reasoning: true, json: true, decisions: false },
  { id: "~anthropic/claude-haiku-latest", name: "Anthropic: Claude Haiku Latest", inPerM: 1, outPerM: 5, contextLength: 200000, reasoning: true, json: true, decisions: false },
  { id: "typesafe/jev-1.14", name: "TypeSafe: Jev 1.14", inPerM: 0.042, outPerM: 0, contextLength: 32000, reasoning: false, json: false, decisions: true },
  { id: "liquid/d1.1", name: "LiquidAI: d1.1", inPerM: 0.02, outPerM: 0, contextLength: 65536, reasoning: false, json: false, decisions: true },
];

const DESCRIPTIONS: Record<string, string> = {
  "deepseek/deepseek-v4.1-flash": "Low cost and quick. Handles everyday reading, sorting and screening well.",
  "openai/gpt-6-luna": "The lowest cost here. Fine for most tasks.",
  "google/gemini-3.8-flash": "In between: more careful than the low-cost models, still quick.",
  "anthropic/claude-sonnet-5.5": "The strongest writer here, for resumes, letters and outreach. Costs several times more.",
};

// The public plans (careerbot.dev's pricing page; Account offers them to someone not paying for one).
export const OFFERED: FunctionReturnType<typeof api.plans.offered> = [
  {
    id: "plan-ai" as Id<"plans">,
    name: "AI included",
    summary: "CareerBot with its AI included: nothing to set up.",
    features: ["$5 of AI a month, plus $10 more in your first 30 days", "AI pauses at your allowance: never a surprise bill", "Top up any time when you need more"],
    price: { cents: 1900, interval: "month", trialDays: 0 },
    aiMonthlyUsd: 5,
    ownKey: "optional",
    topUps: [5, 10, 20],
    topUpMarginPct: 25,
  },
  {
    id: "plan-own" as Id<"plans">,
    name: "Own key",
    summary: "CareerBot on your own OpenRouter key: you pay OpenRouter for AI directly.",
    features: ["Any model on OpenRouter, for every task", "Your own monthly AI budget", "Add your Apollo key for contacts, if you like"],
    price: { cents: 900, interval: "month", trialDays: 0 },
    aiMonthlyUsd: 0,
    ownKey: "required",
    topUps: [],
    topUpMarginPct: 0,
  },
];

// A public plan with more AI than the allowance here, offered when it's used up (plan.largerPlans).
export const LARGER: NonNullable<BudgetStatus["plan"]>["larger"] = [
  { id: "plan-plus" as Id<"plans">, name: "Plus", aiMonthlyUsd: 20, price: { cents: 3900, interval: "month" } },
];

export function settingsFixtures({
  fresh = false,
  drive: driveOn = !fresh,
  allowance,
  failDisconnect = false,
}: { fresh?: boolean; drive?: boolean; allowance?: { spentUsd: number; heldUsd?: number; creditUsd?: number; unverified?: boolean; paid?: boolean }; failDisconnect?: boolean } = {}): Answers {
  const usage = fresh ? { days: 30, inputTokens: 0, outputTokens: 0 } : { days: 30, inputTokens: 21_400_000, outputTokens: 2_150_000 };
  let main: Choice | null = fresh ? null : { model: "deepseek/deepseek-v4.1-flash", reasoning: "high" };
  const own = new Map<AiTask, Choice>(fresh ? [] : [["projects", { model: "anthropic/claude-sonnet-5.5", reasoning: "high" }], ["roleSort", { model: "typesafe/jev-1.14" }]]);
  const keys: Record<"openrouter" | "apollo" | "brave", { last4: string; setAt: number } | null> = fresh
    ? { openrouter: null, apollo: null, brave: null }
    : { openrouter: { last4: "4f2a", setAt: at("2026-09-14T15:00:00") }, apollo: { last4: "9c1e", setAt: at("2026-09-16T15:00:00") }, brave: { last4: "b07d", setAt: at("2026-09-20T15:00:00") } };
  if (allowance) keys.openrouter = null;
  const opening = allowance?.creditUsd ? allowance.creditUsd + Math.max(0, allowance.spentUsd - ALLOWANCE_USD) : 0;
  let budget = fresh ? { aiMonthlyUsd: 0, apolloMonthlyCredits: 0, apolloMode: "paused" as const } : { aiMonthlyUsd: allowance ? ALLOWANCE_USD : 25, apolloMonthlyCredits: 400, apolloMode: "on" as "on" | "onRequest" | "paused" };
  let chats: FunctionReturnType<typeof api.mcpAuth.connected>["chats"] = [
    { id: "grant-1" as Id<"mcpGrants">, name: "Claude", at: Date.now() - 3 * DAY, usedAt: Date.now() - DAY, permissions: ["strategy", "jobs"] },
    { id: "grant-2" as Id<"mcpGrants">, name: "ChatGPT", at: Date.now() - 5 * DAY, usedAt: null, permissions: [] },
  ];
  let apolloJobs = true;
  let autoAdapt = true;
  let stretch = true;
  let reminderRules = { followUp: true, prepare: true, stale: true };
  let githubConnected: { account: string; selection: "all" | "selected"; settingsUrl: string; at: number } | null = {
    account: "wrencastellano",
    selection: "selected",
    settingsUrl: "https://github.com/settings/installations/1",
    at: Date.now() - 12 * DAY,
  };
  let finding: "apollo" | "apolloWeb" | "web" = "apolloWeb";
  let drive: { parentName?: string; syncing: boolean } | null = driveOn ? { syncing: false } : null;
  let test: TestCall = fresh
    ? null
    : {
        status: "done",
        result: { text: "A great career coach helps you see what you’re already good at, then turns it into a plan you can act on this week.", model: "deepseek/deepseek-v4.1-flash-20260901", costUsd: 0.0003, ms: 1200 },
        error: undefined,
        pausedFor: undefined,
      };

  const status = (k: keyof typeof keys) => () => (keys[k] ? { set: true as const, ...keys[k] } : { set: false as const });
  const saveKey = (k: keyof typeof keys) => ({ key }: { key: string }) => {
    if (!key.trim().startsWith(k === "openrouter" ? "sk-or-" : "")) return { ok: false as const, message: "OpenRouter didn't accept that key." };
    keys[k] = { last4: key.trim().slice(-4), setAt: Date.now() };
    return { ok: true as const };
  };
  const removeKey = (k: keyof typeof keys) => () => {
    keys[k] = null;
  };

  return {
    ...answer(api.users.me, () => ({ name: "Wren Castellano", email: "wren@example.com", provider: "google", username: null, owner: false, termsAcceptedVersion: "2026-10-31", termsAcceptedAt: at("2026-10-31T12:00:00"), needsTermsAcceptance: false })),
    ...answer(api.workspaces.current, () => ({ id: "ws" as never, name: "Wren Castellano", demo: false, asOf: null })),
    ...answer(api.aiSettings.defaultChoice, () => main),
    ...answer(api.aiSettings.list, () =>
      (Object.keys(AI_TASKS) as AiTask[]).map((task) => {
        const mine = own.get(task);
        return { task, label: AI_TASKS[task], decisions: !!DECISIONS_OK[task], own: !!mine, choice: mine ?? main };
      }),
    ),
    ...answer(api.aiSettings.setDefault, (c) => {
      main = { model: c.model, reasoning: c.reasoning };
    }),
    ...answer(api.aiSettings.set, ({ task, model, reasoning }) => {
      own.set(task, { model, reasoning });
    }),
    ...answer(api.aiSettings.clearTask, ({ task }) => {
      own.delete(task);
    }),
    ...answer(api.aiSettings.catalog, () => CATALOG),
    ...answer(api.aiSettings.recommended, () => ({
      usage,
      models: Object.keys(DESCRIPTIONS).map((id) => {
        const m = CATALOG.find((c) => c.id === id)!;
        return { id, name: m.name, description: DESCRIPTIONS[id], price: { inPerM: m.inPerM, outPerM: m.outPerM, reasoning: m.reasoning }, monthlyUsd: (usage.inputTokens * m.inPerM + usage.outputTokens * m.outPerM) / 1e6 };
      }),
    })),
    ...answer(api.jobs.latestTestCall, () => test),
    ...answer(api.jobs.start, () => {
      test = { status: "done", result: { text: "Someone who helps you name what you’re good at and aim it at work worth doing.", model: main?.model, costUsd: 0.0002, ms: 900 }, error: undefined, pausedFor: undefined };
      return "job" as never;
    }),
    ...answer(api.budgets.status, () => {
      const credit = allowance?.creditUsd ?? 0;
      const base = allowance?.unverified ? 0 : ALLOWANCE_USD;
      const plan = allowance
        ? {
            source: keys.openrouter ? ("own key" as const) : ("platform" as const),
            allowanceUsd: base + opening,
            baseUsd: base,
            creditUsd: credit,
            topUps: keys.openrouter || allowance.unverified ? [] : [5, 10, 20],
            topUpMarginPct: 25,
            planName: "Beta",
            needsPayment: false,
            needsVerifiedEmail: !keys.openrouter && !!allowance.unverified,
            platformUsedUp: false,
            larger: keys.openrouter ? [] : LARGER,
          }
        : null;
      // A top-up raised a budget that was at the allowance (plan.addTopUp).
      const own = opening && budget.aiMonthlyUsd === ALLOWANCE_USD ? ALLOWANCE_USD + opening : budget.aiMonthlyUsd;
      const aiMonthlyUsd = plan?.source === "platform" ? Math.min(own, plan.allowanceUsd) : own;
      const aiSpentUsd = allowance?.spentUsd ?? (fresh ? 0 : 6.4);
      const aiHeldUsd = allowance?.heldUsd ?? 0;
      return { ...budget, aiMonthlyUsd, aiOwnUsd: fresh ? null : own, aiSpentUsd, aiHeldUsd, aiAvailableUsd: Math.max(0, aiMonthlyUsd - aiSpentUsd - aiHeldUsd), apolloSpentCredits: fresh ? 0 : 212, apolloHeldCredits: 0, plan };
    }),
    // On careerbot.dev: their plan (Beta, free; with `paid`, AI included, paid through Stripe) and the public plans they
    // could choose instead, or once paying, the larger ones they can move up to.
    ...answer(api.plans.mine, () =>
      allowance
        ? {
            planId: allowance.paid ? OFFERED[0].id : ("plan-beta" as Id<"plans">),
            name: allowance.paid ? OFFERED[0].name : "Beta",
            price: allowance.paid ? OFFERED[0].price : null,
            listPrice: allowance.paid ? OFFERED[0].price : null,
            allowanceUsd: (allowance.unverified ? 0 : ALLOWANCE_USD) + opening,
            includedUsd: ALLOWANCE_USD,
            source: keys.openrouter ? ("own key" as const) : ("platform" as const),
            ownKey: "optional" as const,
            status: "active" as const,
            periodEnd: allowance.paid ? at("2026-11-14T00:00:00") : null,
            cancelAt: null,
            disputed: false,
            needsPayment: false,
            needsVerifiedEmail: !keys.openrouter && !!allowance.unverified,
            paid: !!allowance.paid,
            creditUsd: allowance.creditUsd ?? 0,
            topUps: [5, 10, 20],
            topUpMarginPct: 25,
            larger: LARGER,
            switchable: LARGER.map((l) => ({ ...l, ownKey: "optional" as const })),
          }
        : null,
    ),
    ...answer(api.plans.offered, () => (allowance ? OFFERED : [])),
    ...answer(api.stripe.upgrade, () => ({ changed: true as const })),
    ...answer(api.budgets.set, (next) => {
      budget = next;
    }),
    ...answer(api.openrouterKey.status, status("openrouter")),
    ...answer(api.apolloKey.status, status("apollo")),
    ...answer(api.braveKey.status, status("brave")),
    ...answer(api.openrouterKey.save, saveKey("openrouter")),
    ...answer(api.apolloKey.save, saveKey("apollo")),
    ...answer(api.braveKey.save, saveKey("brave")),
    ...answer(api.openrouterKey.remove, removeKey("openrouter")),
    ...answer(api.apolloKey.remove, removeKey("apollo")),
    ...answer(api.braveKey.remove, removeKey("brave")),
    ...answer(api.apolloKey.balance, () => (keys.apollo ? { left: 788, limit: 1000, consumed: 212, cycleStart: at("2026-09-14T00:00:00"), cycleEnd: at("2026-10-14T00:00:00") } : null)),
    ...answer(api.discovery.companySettings, () => ({ apolloJobs, autoAdapt, stretch })),
    ...answer(api.discovery.setAutoAdapt, ({ on }) => {
      autoAdapt = on;
    }),
    ...answer(api.roles.setStretch, ({ on }) => {
      stretch = on;
    }),
    ...answer(api.pursuits.reminderRules, () => ({ ...reminderRules })),
    ...answer(api.pursuits.setReminderRule, ({ rule, on }) => {
      reminderRules = { ...reminderRules, [rule]: on };
    }),
    ...answer(api.findCompanies.settings, () => ({ choice: finding, finding: keys.apollo ? finding : ("web" as const), apolloKey: !!keys.apollo, braveKey: !!keys.brave })),
    ...answer(api.findCompanies.set, ({ finding: next }) => {
      finding = next;
    }),
    ...answer(api.enrich.setApolloJobs, ({ on }) => {
      apolloJobs = on;
    }),
    ...answer(api.profile.get, () => ({ name: "Wren Castellano", email: "wren@example.com", phone: "(412) 555-0137", location: "Pittsburgh, Pennsylvania", links: [] })),
    ...answer(api.github.status, () => ({ ready: true, connected: githubConnected })),
    ...answer(api.github.connect, () => "#"),
    ...answer(api.github.disconnect, () => {
      githubConnected = null;
    }),
    ...answer(api.mcpAuth.connected, () => ({
      url: "https://example.convex.site/mcp",
      chats: chats.map((c) => ({ ...c })),
    })),
    ...answer(api.mcpAuth.disconnect, ({ id }) => {
      if (failDisconnect) {
        failDisconnect = false;
        throw new Error("Offline");
      }
      chats = chats.filter((c) => c.id !== id);
    }),
    ...answer(api.drive.status, () =>
      drive
        ? {
            ready: true,
            picker: { clientId: "1-story.apps.googleusercontent.com", apiKey: "story", appId: "1" },
            connected: {
              account: "wren@example.com",
              place: drive.parentName ?? "My Drive",
              chosen: drive.parentName !== undefined,
              folderUrl: "https://drive.google.com/drive/folders/story",
              broken: null,
              files: 14,
              failed: 0,
              error: null,
              syncing: drive.syncing,
              syncedAt: Date.now() - 40 * 60 * 1000,
              at: Date.now() - 3 * DAY,
            },
          }
        : { ready: true, picker: null, connected: null },
    ),
    ...answer(api.drive.connect, () => {
      drive = { syncing: true };
      return "#";
    }),
    ...answer(api.drive.syncNow, () => {
      if (drive) drive = { ...drive, syncing: true };
      return "job" as never;
    }),
    ...answer(api.drive.disconnect, () => {
      drive = null;
    }),
  };
}
