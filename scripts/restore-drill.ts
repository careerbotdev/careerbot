// The restore drill (docs/OPERATIONS.md, "Backups and restore"): shows that a backup of a deployment can really be put
// back. It exports the deployment the owner names, its data and stored files, imports that snapshot into a backend on
// this machine, exports that backend again and compares each table's row count, and the stored files, with the
// snapshot's. It reads from the named deployment only; nothing is ever written to a cloud deployment.
//
//   pnpm restore:drill --from <deployment> --to http://127.0.0.1:<port>
//   pnpm restore:drill --snapshot <file.zip> --to http://127.0.0.1:<port>
//
// --from: a Convex deployment's name (production's, say), reached the way the Convex CLI reaches it: logged in with
//   `npx convex login`, or with CONVEX_DEPLOY_KEY when it's that deployment's own key. Or the address of a backend on
//   this machine, with its admin key in RESTORE_FROM_ADMIN_KEY.
// --snapshot: drill a snapshot already downloaded (a scheduled backup from Convex's dashboard) instead of exporting.
// --to: a backend on this machine only (localhost, 127.0.0.1 or [::1]), with its admin key in RESTORE_TO_ADMIN_KEY. A
//   cloud address or a deployment name is refused. Everything in it is replaced; one that already has tables is
//   refused unless --wipe is given.
// --keep: keep the snapshot afterwards (it's written to a new folder in the system's temporary folder and, since it
//   holds people's data, deleted at the end otherwise).
//
// Snapshots are unpacked with the system's `unzip` into that folder to be counted.

import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const BIN = join(process.cwd(), "node_modules", ".bin", "convex");
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
// The snapshot's own list of its tables, not a table.
const LISTING = "_tables";
// Stored files, as Convex's snapshots name them.
const STORAGE = "_storage";

function fail(message: string): never {
  console.error(`restore:drill: ${message}`);
  process.exit(1);
}

// The address of a backend on this machine, or why it isn't one.
export function localBackend(value: string): { url: string } | { refused: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { refused: `${value} isn't an address. The drill imports only into a backend on this machine, like http://127.0.0.1:3210.` };
  }
  if (!/^https?:$/.test(url.protocol) || !LOCAL_HOSTS.includes(url.hostname)) return { refused: `${value} isn't on this machine. The drill never imports into a cloud deployment.` };
  return { url: url.origin };
}

// How many rows each table of an unpacked snapshot holds (tables and components by their folder, `_storage` the stored
// files' records), and how many stored files it carries.
export type Counts = { tables: Record<string, number>; files: number };

export function countsOf(dir: string): Counts {
  const tables: Record<string, number> = {};
  let files = 0;
  for (const path of readdirSync(dir, { recursive: true, encoding: "utf8" }).map((p) => p.split("\\").join("/")).sort()) {
    const m = /^(.*)\/documents\.jsonl$/.exec(path);
    if (m && m[1] !== LISTING) tables[m[1]] = readFileSync(join(dir, path), "utf8").split("\n").filter((line) => line.trim()).length;
    else if (path.startsWith(`${STORAGE}/`) && !path.endsWith(".jsonl")) files++;
  }
  return { tables, files };
}

async function unpacked(zip: string, dir: string) {
  await exec("unzip", ["-q", "-o", zip, "-d", dir], { maxBuffer: 64 * 1024 * 1024 });
  return countsOf(dir);
}

// Each table's count before and after, and whether they all match.
export function compare(before: Counts, after: Counts) {
  const names = [...new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])].sort();
  const rows = names.map((table) => ({ table, before: before.tables[table] ?? 0, after: after.tables[table] ?? 0 }));
  rows.push({ table: "(stored files)", before: before.files, after: after.files });
  return { rows, ok: rows.every((r) => r.before === r.after) };
}

type Target = { deployment: string } | { url: string; adminKey: string };

// The Convex CLI's environment for one backend: a backend on this machine by its address and admin key (with
// CONVEX_DEPLOYMENT emptied, so .env.local's deployment isn't used), a named one by --deployment, or by a deploy key
// that's its own.
function cli(target: Target) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["CONVEX_SELF_HOSTED_URL", "CONVEX_SELF_HOSTED_ADMIN_KEY", "RESTORE_FROM_ADMIN_KEY", "RESTORE_TO_ADMIN_KEY"]) delete env[k];
  if ("url" in target) {
    delete env.CONVEX_DEPLOY_KEY;
    return { env: { ...env, CONVEX_DEPLOYMENT: "", CONVEX_SELF_HOSTED_URL: target.url, CONVEX_SELF_HOSTED_ADMIN_KEY: target.adminKey }, flags: [] };
  }
  const key = env.CONVEX_DEPLOY_KEY?.trim();
  if (key && key.split("|")[0].split(":")[1] === target.deployment) return { env, flags: [] };
  delete env.CONVEX_DEPLOY_KEY;
  return { env, flags: ["--deployment", target.deployment] };
}

// Runs the Convex CLI against a backend; what it printed, on either stream (it says some things on stderr).
async function convex(target: Target, args: string[]) {
  const { env, flags } = cli(target);
  const { stdout, stderr } = await exec(BIN, [...args, ...flags], { env, maxBuffer: 64 * 1024 * 1024 });
  return `${stdout}\n${stderr}`;
}

async function exportTo(target: Target, path: string) {
  await convex(target, ["export", "--include-file-storage", "--path", path]);
}

function flags(argv: string[]) {
  const value = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return { from: value("from"), snapshot: value("snapshot"), to: value("to"), wipe: argv.includes("--wipe"), keep: argv.includes("--keep") };
}

async function main() {
  const f = flags(process.argv.slice(2));
  if (!f.to || (!f.from && !f.snapshot) || (f.from && f.snapshot)) fail("usage: pnpm restore:drill (--from <deployment or local address> | --snapshot <file.zip>) --to http://127.0.0.1:<port> [--wipe] [--keep]");
  const local = localBackend(f.to);
  if ("refused" in local) fail(`refusing ${local.refused}`);
  const toKey = process.env.RESTORE_TO_ADMIN_KEY?.trim();
  if (!toKey) fail("set RESTORE_TO_ADMIN_KEY to the admin key of the backend at --to.");
  const target: Target = { url: local.url, adminKey: toKey };

  let source: Target | undefined;
  if (f.from && /^https?:/.test(f.from)) {
    const from = localBackend(f.from);
    if ("refused" in from) fail(`refusing ${from.refused} Name a cloud deployment by its name instead.`);
    const fromKey = process.env.RESTORE_FROM_ADMIN_KEY?.trim();
    if (!fromKey) fail("set RESTORE_FROM_ADMIN_KEY to the admin key of the backend at --from.");
    if (from.url === target.url) fail("--from and --to are the same backend.");
    source = { url: from.url, adminKey: fromKey };
  } else if (f.from) source = { deployment: f.from };

  const tables = await convex(target, ["data"]);
  if (!/no tables/i.test(tables) && !f.wipe) fail(`the backend at ${target.url} already has tables, and the drill replaces everything in it. Give --wipe if that's fine.`);

  const dir = mkdtempSync(join(tmpdir(), "careerbot-restore-drill-"));
  const snapshotPath = f.snapshot ?? join(dir, "snapshot.zip");
  let ok = false;
  try {
    const started = Date.now();
    if (source) {
      console.log(`Exporting ${"url" in source ? source.url : source.deployment}, data and stored files…`);
      await exportTo(source, snapshotPath);
    }
    const before = await unpacked(snapshotPath, join(dir, "snapshot"));
    const kb = (readFileSync(snapshotPath).length / 1024).toFixed(0);
    console.log(`Snapshot: ${Object.keys(before.tables).length} tables, ${Object.values(before.tables).reduce((a, b) => a + b, 0)} rows, ${before.files} stored files (${kb} KB).`);

    console.log(`Importing into ${target.url}, replacing everything in it…`);
    await convex(target, ["import", "--replace-all", "-y", snapshotPath]);

    console.log(`Exporting ${target.url} again to compare…`);
    await exportTo(target, join(dir, "restored.zip"));
    const after = await unpacked(join(dir, "restored.zip"), join(dir, "restored"));
    const result = compare(before, after);
    ok = result.ok;
    const width = Math.max(...result.rows.map((r) => r.table.length));
    console.log(`  ${"table".padEnd(width)}  snapshot  restored`);
    for (const r of result.rows) console.log(`  ${r.table.padEnd(width)}  ${String(r.before).padStart(8)}  ${String(r.after).padStart(8)}${r.before === r.after ? "" : "  differs"}`);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (ok) console.log(`restore:drill: every table and stored file came back (${result.rows.length - 1} tables, ${seconds}s).`);
    else console.error(`restore:drill: the restored backend differs from the snapshot (${seconds}s).`);
    if (f.keep && !f.snapshot) console.log(`The snapshot is kept at ${snapshotPath}. It holds people's data: delete it when you're done.`);
  } finally {
    if (f.keep && !f.snapshot) for (const p of ["snapshot", "restored", "restored.zip"]) rmSync(join(dir, p), { recursive: true, force: true });
    else rmSync(dir, { recursive: true, force: true });
  }
  if (!ok) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => fail(e instanceof Error ? (e as Error & { stderr?: string }).stderr?.trim() || e.message : String(e)));
