// Load test of the scheduled work (`pnpm load:test`): seeds many made-up workspaces into a backend on this machine
// (convex/loadTest.ts: companies, paused and cut-off jobs, Drive connections and cut-off AI calls, as rows only, so
// nothing is called outside the backend), runs each cron's entry point one after another, waits until everything it
// scheduled has finished, and prints for each: how long it took, what ran, the most any one run read and wrote, and
// any errors. The seeded workspaces are deleted at the end (and any left by a run that stopped early, at the start).
//
// Where it runs: only `npx convex dev --local` (CONVEX_DEPLOYMENT local:… or anonymous:…) or a self-hosted backend at
// localhost (CONVEX_SELF_HOSTED_URL). Every cloud deployment is refused, and so are the deployments in
// scripts/refused-deployments.json; the backend's functions refuse too when it isn't on this machine. The backend
// needs this branch's functions (`npx convex dev --local` pushes them).
//
// Flags: --workspaces <n> (default 2000), --keep (leave the seeded workspaces).
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { REFUSED } from "./personas";

const exec = promisify(execFile);
const BIN = join(process.cwd(), "node_modules", ".bin", "convex");
const POLL_MS = 1000;
const WAIT_MS = 30 * 60_000;
// Log lines reach the stream a moment after the run they describe.
const LOG_SETTLE_MS = 3000;

// Each cron's entry point (crons.ts), in the order they run here.
const CRONS: [label: string, fn: string][] = [
  ["pick up interrupted work", "jobs:recoverStuck"],
  ["resume paused work", "jobs:resumePaused"],
  ["check roles at targets", "roles:startAll"],
  ["keep Google Drive in step", "drive:checkAll"],
  ["settle unsure spending", "metering:reconcile"],
];

function fail(message: string): never {
  console.error(`load-test: ${message}`);
  process.exit(1);
}

function flags(argv: string[]) {
  const i = argv.indexOf("--workspaces");
  const workspaces = i >= 0 ? Number(argv[i + 1]) : 2000;
  if (!Number.isInteger(workspaces) || workspaces <= 0) fail("--workspaces must be a whole number above 0.");
  return { workspaces, keep: argv.includes("--keep") };
}

// The backend `convex run` will use, resolved the way the CLI resolves it (the environment, then .env.local), refused
// unless it's on this machine.
function checkDeployment() {
  if (process.env.CONVEX_DEPLOY_KEY?.trim()) fail("CONVEX_DEPLOY_KEY is set: a deploy key points at a cloud deployment. Unset it.");
  const file = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
  const setting = (name: string) => (process.env[name] ?? file.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1])?.replace(/#.*$/, "").trim() || undefined;
  const selfHosted = setting("CONVEX_SELF_HOSTED_URL");
  if (selfHosted) {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(selfHosted).hostname)) fail(`refusing ${selfHosted}: a self-hosted backend must be on localhost.`);
    return selfHosted;
  }
  const named = setting("CONVEX_DEPLOYMENT");
  if (!named) fail("no local backend. Start one with `npx convex dev --local` (or a self-hosted one at localhost), then run again.");
  if (REFUSED.some((r) => named.includes(r)) || !/^(local|anonymous):/.test(named)) fail(`refusing ${named}: the load test runs only on a backend on this machine.`);
  return named;
}

async function run<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    const { stdout } = await exec(BIN, ["run", fn, JSON.stringify(args), "--codegen", "disable", "--typecheck", "disable"], { maxBuffer: 64 * 1024 * 1024 });
    const out = stdout.trim();
    return (out ? JSON.parse(out) : null) as T;
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    const lines = (err.stderr || err.message).trim().split("\n").filter(Boolean);
    throw new Error(`${fn}: ${lines.slice(-4).join(" ")}`);
  }
}

async function sleep(ms: number) {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

// Every page of a paged query, folded.
async function allPages<P extends { cursor: string; done: boolean }>(fn: string, args: Record<string, unknown>, each: (page: P) => void) {
  for (let cursor: string | null = null, done = false; !done; ) {
    const page: P = await run<P>(fn, { ...args, cursor });
    each(page);
    ({ cursor, done } = page);
  }
}

// Waits until every function scheduled since `since` has finished; how many were scheduled.
async function settle(since: number, label: string) {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    let open = 0;
    let made = 0;
    await allPages<{ open: number; made: number; cursor: string; done: boolean }>("loadTest:unfinished", { since }, (p) => ((open += p.open), (made += p.made)));
    if (!open) return made;
    if (Date.now() > until) throw new Error(`${label}: ${open} scheduled functions still unfinished after ${WAIT_MS / 60_000} minutes`);
    await sleep(POLL_MS);
  }
}

// ---- What each function run read and wrote, from the backend's log stream ----

type Execution = {
  kind: string;
  identifier: string;
  udfType: string;
  timestamp: number;
  executionTime: number;
  error?: string | null;
  usageStats: { databaseReadDocuments: number; databaseReadBytes: number; databaseWriteDocuments: number; databaseWriteBytes: number };
};

function watchLogs() {
  const runs: Execution[] = [];
  const child = spawn(BIN, ["logs", "--jsonl"], { stdio: ["ignore", "pipe", "ignore"] });
  let buffered = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffered += chunk.toString();
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as Execution;
        if (entry.kind === "Completion") runs.push(entry);
      } catch {
        // Not a log entry (the CLI's own notices).
      }
    }
  });
  return { runs, stop: () => child.kill() };
}

type Tally = { runs: number; errors: number; maxRead: number; maxReadBytes: number; maxWritten: number; read: number; written: number; maxMs: number; firstError?: string };

function tallyOf(runs: Execution[]) {
  const by = new Map<string, Tally>();
  for (const r of runs) {
    const t = by.get(r.identifier) ?? { runs: 0, errors: 0, maxRead: 0, maxReadBytes: 0, maxWritten: 0, read: 0, written: 0, maxMs: 0 };
    const u = r.usageStats;
    t.runs++;
    if (r.error) {
      t.errors++;
      t.firstError ??= r.error.split("\n")[0];
    }
    t.maxRead = Math.max(t.maxRead, u.databaseReadDocuments);
    t.maxReadBytes = Math.max(t.maxReadBytes, u.databaseReadBytes);
    t.maxWritten = Math.max(t.maxWritten, u.databaseWriteDocuments);
    t.read += u.databaseReadDocuments;
    t.written += u.databaseWriteDocuments;
    t.maxMs = Math.max(t.maxMs, r.executionTime * 1000);
    by.set(r.identifier, t);
  }
  return [...by.entries()].sort((a, b) => b[1].runs - a[1].runs);
}

const pad = (s: string | number, n: number) => String(s).padStart(n);

function report(label: string, fn: string, ms: number, scheduled: number, runs: Execution[]) {
  const rows = tallyOf(runs);
  const errors = rows.reduce((n, [, t]) => n + t.errors, 0);
  console.log(`\n${label} (${fn}): ${(ms / 1000).toFixed(1)} s, ${scheduled} scheduled, ${runs.length} runs, ${errors} errors`);
  console.log(`  ${"function".padEnd(34)}${pad("runs", 7)}${pad("docs read", 11)}${pad("most read", 11)}${pad("most KB", 9)}${pad("written", 9)}${pad("most wr.", 9)}${pad("most ms", 9)}${pad("errors", 8)}`);
  for (const [id, t] of rows) {
    console.log(`  ${id.padEnd(34)}${pad(t.runs, 7)}${pad(t.read, 11)}${pad(t.maxRead, 11)}${pad(Math.round(t.maxReadBytes / 1024), 9)}${pad(t.written, 9)}${pad(t.maxWritten, 9)}${pad(Math.round(t.maxMs), 9)}${pad(t.errors, 8)}`);
    if (t.firstError) console.log(`    first error: ${t.firstError}`);
  }
  return errors;
}

async function clear() {
  const since = Date.now();
  await run("loadTest:clear");
  await settle(since, "clearing");
  let left = 0;
  await allPages<{ count: number; cursor: string; done: boolean }>("loadTest:seeded", {}, (p) => (left += p.count));
  if (left) throw new Error(`${left} seeded workspaces are still there after clearing.`);
}

async function main() {
  const opts = flags(process.argv.slice(2));
  const target = checkDeployment();
  console.log(`load-test: ${opts.workspaces} workspaces on ${target}`);
  await clear();
  const logs = watchLogs();
  let errors = 0;
  try {
    const seedStarted = Date.now();
    await run("loadTest:seed", { count: opts.workspaces });
    console.log(`seeded in ${((Date.now() - seedStarted) / 1000).toFixed(1)} s`);
    // The log stream skips what came before it was first read.
    await sleep(LOG_SETTLE_MS);
    for (const [label, fn] of CRONS) {
      const since = Date.now();
      await run(fn);
      const scheduled = await settle(since, label);
      const ms = Date.now() - since;
      await sleep(LOG_SETTLE_MS);
      const end = since + ms + 1000;
      errors += report(label, fn, ms, scheduled, logs.runs.filter((r) => r.timestamp * 1000 >= since - 1000 && r.timestamp * 1000 <= end));
    }
    const jobs: Record<string, number> = {};
    let reserved = 0;
    await allPages<{ jobs: Record<string, number>; reserved: number; cursor: string; done: boolean }>("loadTest:outcome", {}, (p) => {
      for (const [k, n] of Object.entries(p.jobs)) jobs[k] = (jobs[k] ?? 0) + n;
      reserved += p.reserved;
    });
    console.log(`\nseeded workspaces' jobs after: ${Object.entries(jobs).sort().map(([k, n]) => `${k} ${n}`).join(", ")}; AI calls still held as cut off: ${reserved}`);
  } finally {
    logs.stop();
    if (!opts.keep) await clear();
  }
  console.log(errors ? `\nload-test: ${errors} function errors` : "\nload-test: no function errors");
  if (errors) process.exit(1);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
