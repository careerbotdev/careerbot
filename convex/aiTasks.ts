import { v } from "convex/values";

// What CareerBot uses AI for. Which model and reasoning effort each task uses is the workspace's own setting: one
// default for every task, and a task's own choice where it has one (aiSettings.ts), chosen from OpenRouter's current
// list. There is no default in code or configuration, so nothing goes stale.
export const AI_TASKS = {
  extract: "Reading narratives",
  projects: "Reading projects",
  rework: "Rewriting facts",
  insights: "Insights",
  directions: "Directions and search criteria",
  companies: "Screening companies",
  followups: "Follow-up questions",
  resume: "Writing resumes",
  letter: "Writing cover letters",
  ask: "Ask about this role",
  outreach: "Writing outreach",
  followUp: "Writing follow-ups",
  duplicates: "Finding duplicates",
  sameWork: "Finding same work",
  skills: "Gathering skills",
  lineCheck: "Checking edited lines",
  firstCall: "Test calls",
  roleSort: "Sorting roles",
} as const;
export type AiTask = keyof typeof AI_TASKS;

// Tasks a decision model can answer as well as a chat model (one that answers typed questions with a probability, through
// OpenRouter's Decisions API: Jev, Liquid's d1, and others). Every other task needs a chat model.
export const DECISIONS_OK: Partial<Record<AiTask, true>> = { roleSort: true };

const TASK_LITERALS = [
  v.literal("extract"),
  v.literal("projects"),
  v.literal("rework"),
  v.literal("insights"),
  v.literal("directions"), v.literal("companies"),
  v.literal("followups"),
  v.literal("resume"),
  v.literal("letter"),
  v.literal("ask"),
  v.literal("outreach"),
  v.literal("followUp"),
  v.literal("duplicates"),
  v.literal("sameWork"),
  v.literal("skills"),
  v.literal("lineCheck"),
  v.literal("firstCall"),
  v.literal("roleSort"),
] as const;
export const aiTask = v.union(...TASK_LITERALS);
// What aiSettings rows may hold: the tasks, and "roleSortJev", sorting's decision model from before Sorting roles took
// any model (aiSettings.choiceFor still reads it; choosing a Sorting roles model removes it).
export const storedTask = v.union(...TASK_LITERALS, v.literal("roleSortJev"));

// OpenRouter's reasoning effort levels; "none" turns reasoning off. Unset means the model's own default, which for some
// models is reasoning at length.
export const reasoningLevel = v.union(v.literal("none"), v.literal("low"), v.literal("medium"), v.literal("high"));
export type Reasoning = "none" | "low" | "medium" | "high";

export type ModelChoice = { model: string; reasoning?: Reasoning };
