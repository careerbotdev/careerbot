import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { action, mutation } from "./functions";
import { openrouterHeaders } from "./openrouterApp";
import { AI_TASKS, type AiTask, aiTask, DECISIONS_OK, type ModelChoice, type Reasoning, reasoningLevel } from "./aiTasks";
import { allowanceOf, MODELS_SET_BY_PLAN, modelPolicy, NOT_ON_PLATFORM } from "./plan";
import { requireWorkspace } from "./workspaces";

// Which model a task uses: its own choice if it has one, else the workspace's default. Sorting roles can also take a
// decision model (DECISIONS_OK); every other task needs a chat model. On careerbot.dev (plan.ts) a workspace's plan
// may set the models (locked: its choices win and the person can't change them) or list the ones CareerBot's key takes;
// a workspace that hasn't chosen a default has its plan's main model, or the first it lists, so CareerBot's AI works
// from the first sign-in and still does once they add a key of their own.

const ownRow = (ctx: QueryCtx, workspaceId: Id<"workspaces">, task: AiTask | "roleSortJev") =>
  ctx.db.query("aiSettings").withIndex("by_workspace_task", (q) => q.eq("workspaceId", workspaceId).eq("task", task)).unique();

// Sorting's decision model from before Sorting roles took any model: the "roleSortJev" row, in use while the workspace
// still says sorting uses it (discovery.roleSort "jev"). It counts as Sorting roles' own choice until they choose one.
async function legacySort(ctx: QueryCtx, workspaceId: Id<"workspaces">) {
  const settings = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
  return settings?.roleSort === "jev" ? ownRow(ctx, workspaceId, "roleSortJev") : null;
}

// A task's own choice: its row, or for Sorting roles the decision model it used before (legacySort).
async function ownChoice(ctx: QueryCtx, workspaceId: Id<"workspaces">, task: AiTask): Promise<ModelChoice | null> {
  return (task === "roleSort" ? choiceOf(await legacySort(ctx, workspaceId)) : null) ?? choiceOf(await ownRow(ctx, workspaceId, task));
}

// The decision models among those with a kept price (modelPrices: every model a call has used), by id and by what an
// alias pointed at.
async function decisionModelIds(ctx: QueryCtx) {
  return new Set((await ctx.db.query("modelPrices").collect()).filter((p) => p.decisions).flatMap((p) => [p.model, ...(p.target ? [p.target] : [])]));
}

// Choosing a Sorting roles model (or the main one for it) retires the old way of naming sorting's decision model.
async function retireLegacySort(ctx: MutationCtx, workspaceId: Id<"workspaces">) {
  const old = await ownRow(ctx, workspaceId, "roleSortJev");
  if (old) await ctx.db.delete(old._id);
  const settings = await ctx.db.query("discovery").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();
  if (settings?.roleSort !== undefined) await ctx.db.patch(settings._id, { roleSort: undefined });
}

const defaultRow = (ctx: QueryCtx, workspaceId: Id<"workspaces">) => ctx.db.query("aiDefaults").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).unique();

const choiceOf = (row: { model: string; reasoning?: Reasoning } | null): ModelChoice | null => (row ? { model: row.model, reasoning: row.reasoning } : null);

// The main model: under a plan that sets the models, the plan's; else the workspace's own, else (on careerbot.dev) the
// plan's main model or the first it lists.
async function defaultOf(ctx: QueryCtx, workspaceId: Id<"workspaces">): Promise<ModelChoice | null> {
  const plan = (await allowanceOf(ctx, workspaceId)) ? await modelPolicy(ctx, workspaceId) : null;
  if (plan?.locked && plan.main) return plan.main;
  return choiceOf(await defaultRow(ctx, workspaceId)) ?? plan?.main ?? (plan?.allowed?.[0] ? { model: plan.allowed[0] } : null);
}

// A model the workspace may choose: not under a plan that sets the models, and on CareerBot's key one its plan allows.
async function checkPlatformModel(ctx: QueryCtx, workspaceId: Id<"workspaces">, model: string) {
  const plan = await allowanceOf(ctx, workspaceId);
  if (!plan) return;
  const policy = await modelPolicy(ctx, workspaceId);
  if (policy.locked) throw new Error(MODELS_SET_BY_PLAN);
  if (plan.source === "platform" && policy.allowed && !policy.allowed.includes(model)) throw new Error(NOT_ON_PLATFORM);
}

// A task's model: under a plan that sets the models, the plan's for that task (else its main one); else the task's own
// choice, else the main model.
async function taskChoice(ctx: QueryCtx, workspaceId: Id<"workspaces">, task: AiTask): Promise<ModelChoice | null> {
  if (await allowanceOf(ctx, workspaceId)) {
    const policy = await modelPolicy(ctx, workspaceId);
    if (policy.locked && (policy.tasks[task] ?? policy.main)) return policy.tasks[task] ?? policy.main;
  }
  return (await ownChoice(ctx, workspaceId, task)) ?? defaultOf(ctx, workspaceId);
}

export const choiceFor = internalQuery({
  args: { workspaceId: v.id("workspaces"), task: aiTask },
  handler: async (ctx, { workspaceId, task }): Promise<ModelChoice | null> => taskChoice(ctx, workspaceId, task),
});

// Whether the workspace's plan sets its models, and what it allows on CareerBot's key: what the AI screen shows.
export const planModels = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const plan = await allowanceOf(ctx, workspaceId);
    if (!plan) return null;
    const policy = await modelPolicy(ctx, workspaceId);
    return { planName: plan.planName, locked: policy.locked, allowed: plan.source === "platform" ? policy.allowed : null };
  },
});

// The model and effort a task uses. Fails only when the task has no choice and the workspace has no default yet.
export async function modelFor(ctx: ActionCtx, workspaceId: Id<"workspaces">, task: AiTask): Promise<ModelChoice> {
  const choice = await ctx.runQuery(internal.aiSettings.choiceFor, { workspaceId, task });
  if (!choice) throw new Error(`Choose a model for ${AI_TASKS[task].toLowerCase()} in settings.`);
  return choice;
}

// Every task with the model it uses. `own`: the task has its own choice; otherwise it follows the default. decisions:
// it can take a decision model (DECISIONS_OK).
export const list = query({
  args: {},
  handler: async (ctx) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const fallback = await defaultOf(ctx, workspaceId);
    // Under a plan that sets the models, a task has its own when the plan gives it one.
    const locked = (await allowanceOf(ctx, workspaceId)) ? await modelPolicy(ctx, workspaceId) : null;
    return Promise.all(
      (Object.keys(AI_TASKS) as AiTask[]).map(async (task) => {
        const own = locked?.locked ? (locked.tasks[task] ?? null) : await ownChoice(ctx, workspaceId, task);
        return { task, label: AI_TASKS[task], decisions: !!DECISIONS_OK[task], own: own !== null, choice: own ?? fallback };
      }),
    );
  },
});

export const defaultChoice = query({
  args: {},
  handler: async (ctx): Promise<ModelChoice | null> => {
    const { workspaceId } = await requireWorkspace(ctx);
    return defaultOf(ctx, workspaceId);
  },
});

export async function saveDefault(ctx: MutationCtx, workspaceId: Id<"workspaces">, model: string, reasoning?: Reasoning) {
  if (!model.trim()) throw new Error("Choose a model.");
  await checkPlatformModel(ctx, workspaceId, model.trim());
  const fields = { model: model.trim(), reasoning };
  const row = await defaultRow(ctx, workspaceId);
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert("aiDefaults", { workspaceId, ...fields });
}

// The model every task without its own choice uses (first-time setup, or after a comparison).
export const setDefault = mutation({
  args: { model: v.string(), reasoning: v.optional(reasoningLevel) },
  handler: async (ctx, { model, reasoning }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await saveDefault(ctx, workspaceId, model, reasoning);
  },
});

export async function saveTask(ctx: MutationCtx, workspaceId: Id<"workspaces">, task: AiTask, model: string, reasoning?: Reasoning) {
  if (!model.trim()) throw new Error("Choose a model.");
  await checkPlatformModel(ctx, workspaceId, model.trim());
  const fields = { model: model.trim(), reasoning };
  const row = await ownRow(ctx, workspaceId, task);
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert("aiSettings", { workspaceId, task, ...fields });
  if (task === "roleSort") await retireLegacySort(ctx, workspaceId);
}

// A task's own model, used instead of the default.
export const set = mutation({
  args: { task: aiTask, model: v.string(), reasoning: v.optional(reasoningLevel) },
  handler: async (ctx, { task, model, reasoning }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    await saveTask(ctx, workspaceId, task, model, reasoning);
  },
});

// Drop a task's own model, so it follows the default again.
export const clearTask = mutation({
  args: { task: aiTask },
  handler: async (ctx, { task }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const row = await ownRow(ctx, workspaceId, task);
    if (row) await ctx.db.delete(row._id);
    if (task === "roleSort") await retireLegacySort(ctx, workspaceId);
  },
});

// Operator, once: each workspace without a default gets the choice (model and effort) most of its chat tasks use as its
// default, and those tasks' own rows go, so they follow it. Tasks with a different choice keep theirs, so every task
// runs as before. A workspace that has a default is left alone, so running it again changes nothing.
export const adoptDefault = internalMutation({
  args: {},
  handler: async (ctx) => {
    let adopted = 0;
    const decisionModels = await decisionModelIds(ctx);
    for (const w of await ctx.db.query("workspaces").collect()) {
      if (await defaultRow(ctx, w._id)) continue;
      // Only chat models can be the default.
      const rows = (await ctx.db.query("aiSettings").withIndex("by_workspace_task", (q) => q.eq("workspaceId", w._id)).collect()).filter((r) => r.task !== "roleSortJev" && !decisionModels.has(r.model));
      const key = (r: { model: string; reasoning?: Reasoning }) => `${r.model}\n${r.reasoning ?? ""}`;
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(key(r), (counts.get(key(r)) ?? 0) + 1);
      const top = rows.reduce<(typeof rows)[number] | null>((best, r) => (!best || counts.get(key(r))! > counts.get(key(best))! ? r : best), null);
      if (!top) continue;
      await saveDefault(ctx, w._id, top.model, top.reasoning);
      for (const r of rows) if (key(r) === key(top)) await ctx.db.delete(r._id);
      adopted++;
    }
    return { adopted };
  },
});

export type CatalogModel = {
  id: string;
  name: string;
  inPerM: number;
  outPerM: number;
  contextLength: number;
  reasoning: boolean;
  json: boolean;
  // A decision model: answers typed questions with a probability, not text (only for tasks in DECISIONS_OK).
  decisions: boolean;
};

// Chat models and decision models: OpenRouter lists only chat models unless asked for others (output_modalities). An
// alias ("~anthropic/claude-haiku-latest") is listed with its target's price and abilities, as calls are priced and
// sent (modelPrices.ts), so it can be chosen like any model.
async function fetchCatalog(): Promise<CatalogModel[]> {
  const res = await fetch("https://openrouter.ai/api/v1/models?output_modalities=text,decisions", { headers: openrouterHeaders() });
  if (!res.ok) throw new Error("Couldn't load the model list from OpenRouter.");
  type Listed = {
    id: string;
    name: string;
    context_length?: number;
    pricing?: { prompt?: string; completion?: string };
    supported_parameters?: string[];
    alias_target?: { slug?: string } | null;
    architecture?: { output_modalities?: string[] };
  };
  const body: { data: Listed[] } = await res.json();
  const byId = new Map(body.data.map((m) => [m.id, m]));
  return body.data.map((m) => {
    const target = (m.alias_target?.slug && byId.get(m.alias_target.slug)) || m;
    return {
      id: m.id,
      name: m.name,
      inPerM: Number(target.pricing?.prompt ?? 0) * 1e6,
      outPerM: Number(target.pricing?.completion ?? 0) * 1e6,
      contextLength: target.context_length ?? 0,
      reasoning: (target.supported_parameters ?? []).includes("reasoning"),
      json: (target.supported_parameters ?? []).includes("response_format"),
      decisions: !!target.architecture?.output_modalities?.includes("decisions"),
    };
  });
}

// Every model OpenRouter offers right now, so choices never depend on what existed when the code was written. For
// someone signed in (Settings, Getting started), so nobody else can have CareerBot fetch it.
export const catalog = action({
  args: {},
  handler: async (ctx): Promise<CatalogModel[]> => {
    await ctx.runQuery(internal.workspaces.callerWorkspace, {});
    return fetchCatalog();
  },
});

import { RECOMMENDED } from "./recommendedModels";
export { RECOMMENDED, WEB_SEARCH_MODEL } from "./recommendedModels";

const USAGE_DAYS = 30;
const USAGE_PAGE = 2000;

// One page of the workspace's AI calls since `since`: tokens, and which models answered them.
export const usagePage = internalQuery({
  args: { since: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { since, cursor }) => {
    const { workspaceId } = await requireWorkspace(ctx);
    const page = await ctx.db
      .query("usage")
      .withIndex("by_workspace_service_at", (q) => q.eq("workspaceId", workspaceId).eq("service", "openrouter").gte("at", since))
      .paginate({ cursor, numItems: USAGE_PAGE });
    const decisionModels = [...(await decisionModelIds(ctx))];
    let inputTokens = 0;
    let outputTokens = 0;
    for (const u of page.page) {
      // Decision models answer questions, not text, whatever the main model is, so they're left out of what a month on a
      // chat model would cost; OpenRouter reports them with a dated id.
      if (u.model && decisionModels.some((m) => u.model === m || u.model!.startsWith(`${m}-`))) continue;
      inputTokens += u.inputTokens ?? 0;
      outputTokens += u.outputTokens ?? 0;
    }
    return { inputTokens, outputTokens, cursor: page.continueCursor, done: page.isDone };
  },
});

export type Recommended = {
  id: string;
  name: string;
  description: string;
  // Null when OpenRouter no longer lists the model.
  price: { inPerM: number; outPerM: number; reasoning: boolean } | null;
  // The workspace's last 30 days of AI work (decision tasks aside) at this model's prices; null without a price.
  monthlyUsd: number | null;
};

// The recommended models with today's prices and what a month like the workspace's last one would cost on each.
export const recommended = action({
  args: {},
  handler: async (ctx): Promise<{ usage: { days: number; inputTokens: number; outputTokens: number }; models: Recommended[] }> => {
    const since = Date.now() - USAGE_DAYS * 24 * 60 * 60 * 1000;
    const usage = { days: USAGE_DAYS, inputTokens: 0, outputTokens: 0 };
    for (let cursor: string | null = null; ; ) {
      const page: { inputTokens: number; outputTokens: number; cursor: string; done: boolean } = await ctx.runQuery(internal.aiSettings.usagePage, { since, cursor });
      usage.inputTokens += page.inputTokens;
      usage.outputTokens += page.outputTokens;
      if (page.done) break;
      cursor = page.cursor;
    }
    const catalog = await fetchCatalog();
    const models = RECOMMENDED.map(({ id, description }) => {
      const m = catalog.find((c) => c.id === id);
      return {
        id,
        name: m?.name ?? id,
        description,
        price: m ? { inPerM: m.inPerM, outPerM: m.outPerM, reasoning: m.reasoning } : null,
        monthlyUsd: m ? (usage.inputTokens * m.inPerM + usage.outputTokens * m.outPerM) / 1e6 : null,
      };
    });
    return { usage, models };
  },
});

export type { Reasoning };
