import { likesOf } from "./discovery";
import { compareVersions } from "./releases";
import { VERSION } from "./version";
import { newer, NEWER_FORMAT, WRONG_FILE } from "./exportRules";
import { TASTE_CHARS, TASTE_LIMIT } from "./tasteRules";
import { CARRIED, type Row } from "./workspaceCopy";

// The file Settings, Your data exports and imports (yourData.ts, yourDataRun.ts): careerbot-export.json, at the top of
// the export's ZIP beside readable copies (readableExport.ts) and the workspace's stored files. Documented for people
// in content/docs/using/your-data.mdx; a change to what it holds updates that page.
//
//   { format, careerbotVersion, exportedAt, workspace, outside, files, tables }
//
// format: this file's own version, raised whenever a row from an older CareerBot would no longer go in as it is (a
// field renamed, made required or reshaped), with a migration that brings the older file forward (MIGRATIONS).
// careerbotVersion: the CareerBot that exported it. workspace: the search's own settings. outside: ids its rows name
// that it doesn't carry (work that hadn't finished), with their tables. files: stored files by id, and where each is in
// the ZIP. tables: every carried table's rows (workspaceCopy.CARRIED), oldest first, with their ids as they were.

export const FORMAT = 3;
export const DATA_FILE = "careerbot-export.json";

export type WorkspaceAbout = { _id: string; name: string; began: number; setupHidden?: boolean; setupSkipped?: ("drive" | "apollo" | "people" | "seeds")[]; toursOffered?: string[] };
export type FileAbout = { path: string; contentType?: string; bytes: number };
export type ExportFile = {
  format: number;
  careerbotVersion: string;
  exportedAt: string;
  workspace: WorkspaceAbout;
  outside: Record<string, string>;
  files: Record<string, FileAbout>;
  tables: Record<string, Row[]>;
};

type Loose = Record<string, unknown>;
// Each brings a file of format n (its key) to n + 1.
export const MIGRATIONS: Record<number, (file: Loose) => Loose> = {
  // 1 → 2: Search settings' seed and named websites became Companies you like (discovery.likesOf).
  // 2 → 3: Companies you like became one list, every one added to their companies: each like's `add` goes, and one
  // that was only added keeps finding more like it off (discovery.likesOf).
  1: (f) => likesForward(f, ({ seeds: _seeds, named: _named, ...rest }) => rest),
  2: (f) => likesForward(f, (row) => row),
};

// The file with each discovery row's likes as discovery.likesOf reads them, `keep` choosing what else of the row stays.
function likesForward(f: Loose, keep: (row: Loose) => Loose): Loose {
  const tables = (f.tables ?? {}) as Record<string, Loose[]>;
  if (!Array.isArray(tables.discovery)) return f;
  const discovery = tables.discovery.map((row) => ({ ...keep(row), likes: likesOf({ resolved: [], ...row } as Parameters<typeof likesOf>[0]) }));
  return { ...f, tables: { ...tables, discovery } };
}

// Why a file can't be imported, in words for the person importing it.
export class Refusal extends Error {}

const isObject = (x: unknown): x is Loose => !!x && typeof x === "object" && !Array.isArray(x);

// The file as this copy's format, from its text: refused when it isn't an export, comes from a newer CareerBot or a
// newer format, or is older than any migration reaches; an older format is brought forward one step at a time.
export function readExport(text: string, here = { format: FORMAT, version: VERSION }, migrations = MIGRATIONS): { file: ExportFile; from: number } {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Refusal(WRONG_FILE);
  }
  if (!isObject(file) || typeof file.format !== "number" || !Number.isInteger(file.format) || typeof file.careerbotVersion !== "string") throw new Refusal(WRONG_FILE);
  if (compareVersions(file.careerbotVersion, here.version) > 0) throw new Refusal(newer(file.careerbotVersion, here.version));
  if (file.format > here.format) throw new Refusal(NEWER_FORMAT);
  let f: Loose = file;
  for (let n = file.format; n < here.format; n++) {
    const step = migrations[n];
    if (!step) throw new Refusal(`This file is from CareerBot ${file.careerbotVersion}, too old for this copy to read.`);
    f = { ...step(f), format: n + 1 };
  }
  const { workspace, tables, outside, files, exportedAt } = f;
  if (!isObject(workspace) || typeof workspace._id !== "string" || typeof workspace.name !== "string" || typeof workspace.began !== "number") throw new Refusal(WRONG_FILE);
  if (!isObject(tables) || !isObject(outside) || !isObject(files) || typeof exportedAt !== "string") throw new Refusal(WRONG_FILE);
  for (const [table, rows] of Object.entries(tables)) {
    if (!CARRIED.includes(table) || !Array.isArray(rows)) throw new Refusal(WRONG_FILE);
    if (table === "tastePreferences" && (rows.length > TASTE_LIMIT || rows.some((p) => typeof p?.text !== "string" || !p.text.trim() || p.text.length > TASTE_CHARS))) {
      throw new Refusal("This file exceeds the limits for writing preferences.");
    }
    for (const r of rows) if (!isObject(r) || typeof r._id !== "string" || typeof r._creationTime !== "number") throw new Refusal(WRONG_FILE);
  }
  checkHistory(tables as Record<string, Row[]>);
  return { file: f as ExportFile, from: file.format };
}

// Export reads different tables in different transactions. Never publish (or accept) only half a move to pages.
export function checkHistory(tables: Record<string, Row[]>) {
  const incomplete = "This copy is missing part of its history. Export it again when changes have finished saving.";
  const counts = new Map<unknown, number>();
  const add = (id: unknown, n: number) => counts.set(id, (counts.get(id) ?? 0) + n);
  const check = (id: string, expected: unknown) => {
    if ((counts.get(id) ?? 0) !== (expected ?? 0)) throw new Refusal(incomplete);
    counts.delete(id);
  };
  const list = (x: unknown): unknown[] => {
    if (!Array.isArray(x)) throw new Refusal(WRONG_FILE);
    return x;
  };
  for (const row of tables.resumeEdits ?? []) add(row.resumeId, list(row.edits).length);
  for (const row of tables.resumes ?? []) check(row._id, row.archivedEdits);
  for (const row of tables.rubricPages ?? []) add(row.runId, list(row.rows).length);
  for (const row of tables.rubricRuns ?? []) check(row._id, row.archivedRows);
  for (const row of tables.comparisonOutputs ?? []) add(row.comparisonId, 1);
  for (const row of tables.comparisons ?? []) check(row._id, (list(row.contenders) as Loose[]).filter((x) => x?.storedOutput).length);
  for (const row of tables.pursuitEvents ?? []) add(row.pursuitId, list(row.entries).length);
  for (const row of tables.pursuits ?? []) check(row._id, row.eventCount);
  for (const row of tables.pursuitMaterials ?? []) add(row.sent ? `sent:${row.pursuitId}` : row.pursuitId, row.sent ? 1 : list(row.answers).length);
  for (const row of tables.pursuits ?? []) {
    check(row._id, row.answerCount);
    check(`sent:${row._id}`, (row.sent as Loose | undefined)?.separate);
  }
  if (counts.size) throw new Refusal(incomplete);
}

// How much of each kind a file holds, as the import's preview lists it.
const KINDS: [string, string[]][] = [
  ["Stories", ["narratives"]],
  ["Writing preferences", ["tastePreferences"]],
  ["Record items", ["items"]],
  ["Companies", ["companies"]],
  ["Roles", ["postings"]],
  ["Pursuits", ["pursuits"]],
  ["People", ["contacts"]],
  ["Resumes", ["resumes"]],
  ["Cover letters", ["letters"]],
  ["Follow-ups", ["followUps"]],
  ["Notes", ["notes"]],
];
export const countsOf = (tables: Record<string, Row[]>) =>
  KINDS.map(([kind, of]) => ({ kind, n: of.reduce((n, t) => n + (tables[t]?.length ?? 0), 0) })).filter((c) => c.n > 0);

// What an import would leave out because it points to something the file doesn't hold, by kind as the preview lists
// it: whole rows (workspaceCopy.copyRows' left), and parts of rows that go in without them (its dropped, as
// "table.field…"). Essential, so a file that would lose it is refused: a row of a kind a person sees (KINDS), text in
// one of those (droppedText: a note naming a row), and unfinished resume or fact rewrites with the person's
// guidance and decisions. The rest (links CareerBot keeps, spending, counts, its own work) can be left out
// once they say so.
export type Omission = { kind: string; n: number; essential: boolean };
export const OTHER_HISTORY = "Other history";
const HISTORY: Record<string, string> = {
  pursuitPostings: "Saved pursuit postings",
  pursuitEvents: "Pursuit timelines", pursuitMaterials: "Application materials", resumeEdits: "Wording history",
  comparisonOutputs: "Model comparisons", rubricPages: "Rubric comparisons",
};
const kindOf = (table: string) => HISTORY[table] ?? KINDS.find(([, of]) => of.includes(table))?.[0];
const AUTHORED_PARTS: [string, string][] = [
  ["resumes.additions", "Resume lines you were going through (Add what’s new)"],
  ["resumes.partDraft", "Summary or bullet wording you were reviewing"],
  ["items.data.suggestion", "Fact wording you were reviewing"],
];
export function omissionsOf(left: { table: string }[], dropped: string[] = [], droppedText: string[] = []): Omission[] {
  const out = new Map<string, Omission>();
  const add = (kind: string, essential: boolean) => {
    const o = out.get(kind) ?? { kind, n: 0, essential };
    o.n++;
    out.set(kind, o);
  };
  for (const { table } of left) {
    const kind = kindOf(table);
    add(kind ?? OTHER_HISTORY, !!kind);
  }
  const text = new Set(droppedText);
  for (const at of dropped) {
    const table = at.split(".")[0];
    const kind = kindOf(table);
    const authored = AUTHORED_PARTS.find(([prefix]) => at === prefix || at.startsWith(`${prefix}.`));
    if (authored) add(authored[1], true);
    else if (text.has(at) && kind) add(`Text in ${kind.toLowerCase()}`, true);
    else add(kind ? `Links in ${kind.toLowerCase()}` : OTHER_HISTORY, false);
  }
  return [...out.values()];
}
export const lostEssential = (omitted: Omission[]) =>
  `Some of this file can’t come in whole: ${omitted
    .filter((o) => o.essential)
    .map((o) => `${o.kind} (${o.n})`)
    .join(", ")} point to things that aren’t in it, and would be lost. Export it again from the copy it came from.`;

// What an export or import says it's on, for each table.
export const STEPS: Record<string, string> = {
  narratives: "Stories",
  narrativeVersions: "Stories",
  items: "Record",
  profiles: "Settings",
  aiDefaults: "Settings",
  aiSettings: "Settings",
  budgets: "Settings",
  discovery: "Settings",
  reminderSettings: "Settings",
  resumeSettings: "Settings",
  companies: "Companies",
  postings: "Roles",
  postingTexts: "Roles",
  postingCrawls: "Roles",
  roleRanks: "Roles",
  pursuits: "Pursuits",
  contacts: "People",
  pursuitMessages: "Pursuits",
  pursuitPostings: "Pursuits",
  letters: "Cover letters",
  followUps: "Follow-ups",
  lineUpdates: "Resumes",
  resumes: "Resumes",
  resumeMessages: "Resumes",
  styleReferences: "Resumes",
  tastePreferences: "Taste",
  notes: "Notes",
  jobs: "History",
  usage: "Spending",
  aiSpend: "Spending",
  spendTotals: "Spending",
  tallies: "Reports",
  comparisons: "Model comparisons",
  rubricRuns: "Model comparisons",
  ...HISTORY,
};

// The export's file name: careerbot-export-2026-10-06.zip.
export const zipName = (at: number) => `careerbot-export-${new Date(at).toISOString().slice(0, 10)}.zip`;
