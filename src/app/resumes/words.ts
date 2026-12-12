import type { Voice } from "../../../convex/writingGuides";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import type { StatusTone } from "@/components/StatusTag";

// What Resumes reads, and the words it uses for a resume's state and dates.

export type Overview = FunctionReturnType<typeof api.resume.overview>;
export type Row = Overview["base"];
export type TailoredRow = Overview["tailored"][number];
export type ResumeData = FunctionReturnType<typeof api.resume.list>;
export type Version = ResumeData["versions"][number];
export type Tailored = ResumeData["tailored"][number];
export type Change = FunctionReturnType<typeof api.resume.compare>["changes"][number];

// A base or direction resume's state as a tag. Tailored resumes are frozen, so they have none.
export const STATE: Record<Row["state"], { label: string; tone: StatusTone } | null> = {
  upToDate: { label: "Up to date", tone: "good" },
  changed: { label: "Changed since it was written", tone: "caution" },
  review: { label: "New version to keep or discard", tone: "info" },
  unknown: { label: "Written before changes were listed", tone: "neutral" },
  notWritten: null,
};

export const toUpdate = (r: Row) => r.state === "changed" || r.state === "review" || r.state === "unknown";

// What an action does, where it shows in more than one place (the item's header, its ⋯ menu, the list, the bottom bar).
export const EXPLAIN = {
  write: (r: Pick<Row, "directionId" | "name">) => `Writes your ${r.directionId ? `${r.name} resume` : "base resume"} from your stories and approved record.`,
  startOver: "Trashes every version of this resume, so the next one is written from your stories and approved record alone, as if it were new: no lines, pins, hidden lines or order carry over. Its tailored resumes and your layout settings stay.",
  writeAgain: "Composes a new summary and resume from your stories, in the chosen voice. An optional note steers the writing. You keep or discard the draft; this version and its manual words stay in History. Pins, hidden lines and order carry by the passages they rest on, not by copying old wording.",
  updateAll: "Writes a new version of each one, to keep or discard. The ones you have stay until you keep a new one.",
  addNew: "Writes lines only for what you added or reworded since, to add one by one. The rest stays as it is.",
  tailorAgain: "Tailors a new resume to this posting from your stories and approved record, with an optional note on what should change. This one stays as it was written.",
  keep: "Makes the new version this resume. The one before stays in History.",
  discard: "Leaves the resume as it is. The new version goes.",
  closeCompare: "Shows this resume on its own again.",
  layout: "Length, voice, Highlights, titles, folds, and the projects, education and skills on it.",
  tailoredLayout: "Highlights, titles, folds, and the projects, education and skills on it.",
  history: "Every version, what changed in each, and Restore.",
  revise: "Revise the whole resume through a conversation; every draft waits for you to compare, keep or discard.",
  posting: "The posting and how your record meets it.",
  inGoals: "Opens this direction in Goals.",
  open: "Opens this resume.",
  useAgain: "Puts this note back in Write again.",
  voiceExample: "Writes one passage of your stories at every voice, beside the passage, to compare them.",
};
export const FREE_UNDO = "Free · Undo with U";

// Write again's note: examples that fill the field, and the line on what it's written from.
export const WRITE_AGAIN = {
  resume: ["Lead with results", "Stronger verbs", "Shorter summary"],
  tailored: ["Use the posting’s words", "Shorter", "Lead with results"],
  line: "Written from your stories and approved record. You keep or discard the new version.",
  tailoredLine: "Written from your stories, your approved record and this posting. This one stays as it is.",
};

// Voice (Layout): how strongly resumes, cover letters and outreach frame their facts. The facts stay as written.
export const VOICES = {
  plain: { label: "Plain", line: "Says what you did, then what came of it." },
  confident: { label: "Confident", line: "Opens with what changed because of you, in active, specific words." },
} as const satisfies Record<Voice, { label: string; line: string }>;
export const VOICE_ORDER: Voice[] = ["plain", "confident"];
export const VOICE_ABOUT = "Voice changes how your facts are framed on resumes, cover letters and outreach. Your facts stay as written.";
export const VOICE_HONESTY = "Check the claims against your stories at either level. Watch for changes to numbers, estimates, titles and who led the work.";

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "Sep 28"; with `year`, "Sep 28, 2026".
export const day = (at: number, year = false) => {
  const d = new Date(at);
  return `${MONTH[d.getMonth()]} ${d.getDate()}${year ? `, ${d.getFullYear()}` : ""}`;
};
// "Sep 28, 10:24 AM".
export const dayTime = (at: number) => `${day(at)}, ${new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;

// A tailored resume's name in the list: "Product Manager, Cold Chain Planning, Meridian Coldchain".
export const tailoredName = (t: { title: string; company: string | null }) => (t.company ? `${t.title}, ${t.company}` : t.title);

// The address of one resume: "base", a direction's id, or a tailored resume's id.
export const resumeHref = (key: string) => `/resumes?resume=${encodeURIComponent(key)}`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What a version kept from the one before it: "1 pin, 1 hidden line and your order".
export function keptWords(k: { pins: number; hidden: number; order: boolean }) {
  const parts = [...(k.pins ? [plural(k.pins, "pin")] : []), ...(k.hidden ? [plural(k.hidden, "hidden line")] : []), ...(k.order ? ["your order"] : [])];
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
}
