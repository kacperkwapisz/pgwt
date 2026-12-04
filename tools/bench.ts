import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { z } from "zod";


const root = path.resolve(import.meta.dirname, "..");
const binary = path.resolve(process.argv[2] ?? path.join(root, "dist", `pgwt-${process.platform}-${process.arch}`));
const rounds = Number(process.env.BENCH_ROUNDS ?? 5);
const home = mkdtempSync(path.join(os.homedir(), ".pgwt-bench-"));
const env = { PATH: process.env.PATH ?? "", HOME: home, PGWT_NO_WATCH: "1" };
const load = () => os.loadavg()[0]?.toFixed(0) ?? "?";
const loads: string[] = [];

function pgwt(cwd: string, args: string[], extra: Record<string, string> = {}) {
  const started = performance.now();
  const run = spawnSync(binary, args, { cwd, env: { ...env, ...extra }, encoding: "utf8" });
  const ms = performance.now() - started;

  if (run.status !== 0) throw new Error(`pgwt ${args.join(" ")} failed: ${run.stderr}`);

  return { ms, stdout: run.stdout, stderr: run.stderr };
}

function project(name: string) {
  const dir = path.join(home, "code", name);

  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });

  return dir;
}

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

const range = (values: number[]) => `${Math.min(...values).toFixed(0)}–${Math.max(...values).toFixed(0)}`;
const rows: string[][] = [];

function record(what: string, values: number[], how: { unit: string; method: string }) {
  const { unit, method } = how;

  loads.push(load());
  rows.push([what, unit === "ms" ? `${median(values).toFixed(0)} ms` : `${median(values).toFixed(1)} ${unit}`, `${values.length}`, unit === "ms" ? `${range(values)} ms` : values.map((value) => value.toFixed(1)).join(", "), method]);
}

const Status = z.array(z.object({ id: z.string(), running: z.boolean(), pid: z.number().nullable(), rssBytes: z.number(), diskBytes: z.number() }));

function footprintMb(pid: number) {
  const tree = spawnSync("sh", ["-c", `pgrep -P ${pid}; echo ${pid}`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  const out = spawnSync("footprint", ["--noCategories", "-f", "bytes", ...tree.flatMap((child) => ["-p", child])], { encoding: "utf8" }).stdout;
  const summary = /Summary Footprint: (?<bytes>\d+) B/u.exec(out)?.groups?.bytes;
  const bytes = summary ? Number(summary) : [...out.matchAll(/ Footprint: (?<bytes>\d+) B/gu)].reduce((sum, match) => sum + Number(match.groups?.bytes), 0);

  return bytes / 1024 / 1024;
}

function idleMemory(count: number) {
  const dirs = Array.from({ length: count }, (_, index) => project(`idle-${count}-${index}`));

  for (const dir of dirs) pgwt(dir, ["up"]);
  spawnSync("sleep", ["15"]);
  const status = Status.parse(JSON.parse(pgwt(dirs[0] ?? home, ["status", "--json"]).stdout)).filter((row) => row.running);
  const rss = status.reduce((sum, row) => sum + row.rssBytes, 0) / 1024 / 1024;
  const footprint = process.platform === "darwin" ? status.reduce((sum, row) => sum + footprintMb(row.pid ?? 0), 0) : Number.NaN;

  for (const dir of dirs) pgwt(dir, ["down"]);

  return { rss, footprint, running: status.length };
}

try {
  const cache = path.join(home, ".cache", "pgwt");
  const first = project("first");

  rmSync(cache, { recursive: true, force: true });
  const download = pgwt(first, ["install", "17"]).ms;

  record("Download and unpack Postgres 17 (once per version), then initdb once", [download], { unit: "ms", method: "`pgwt install 17` with an empty cache" });
  rmSync(path.join(cache, "base"), { recursive: true, force: true });
  const cold = pgwt(first, ["up"]).ms;

  record("First `up` on a machine: initdb, then start", [cold], { unit: "ms", method: "`pgwt up`, binaries cached, no base yet" });
  pgwt(first, ["down"]);

  const fresh = Array.from({ length: rounds }, (_, index) => {
    const dir = project(`fresh-${index}`);
    const { ms } = pgwt(dir, ["up"]);

    pgwt(dir, ["down"]);

    return ms;
  });

  record("New worktree: clone the cached initdb, start", fresh, { unit: "ms", method: "`pgwt up` in a new git repo" });

  const warm = Array.from({ length: rounds }, () => {
    const { ms } = pgwt(first, ["up"]);

    pgwt(first, ["down"]);

    return ms;
  });

  record("Warm start: data exists, server stopped", warm, { unit: "ms", method: "`pgwt up` after `pgwt down`" });
  pgwt(first, ["up"]);
  const running = Array.from({ length: rounds }, () => pgwt(first, ["url"]).ms);

  record("`url` while the server runs", running, { unit: "ms", method: "`pgwt url`" });

  const stops = Array.from({ length: rounds }, () => {
    pgwt(first, ["up"]);

    return pgwt(first, ["down"]).ms;
  });

  record("Stop", stops, { unit: "ms", method: "`pgwt down` (SIGINT, fast shutdown)" });

  const seeded = project("seeded");
  const seed = "create extension pg_trgm; create table items (id bigint primary key, name text); insert into items select g, md5(g::text) from generate_series(1, 2000000) g; create index on items using gin (name gin_trgm_ops);";
  const psql = Bun.which("psql") ?? "psql";
  const build = pgwt(seeded, ["template", "build", "big", "--", psql, "-q", "-v", "ON_ERROR_STOP=1", "-c", seed]).ms;

  record("Build a 2M-row template (initdb clone, seed, stop)", [build], { unit: "ms", method: "`pgwt template build big -- psql -c …`" });
  const templateDirs = readdirSync(path.join(home, ".local", "share", "pgwt", "templates"), { recursive: true }).find((entry) => String(entry).endsWith("template.json"));
  const templateData = path.join(home, ".local", "share", "pgwt", "templates", path.dirname(String(templateDirs ?? "")), "data");
  const templateMb = Number(spawnSync("du", ["-sk", templateData], { encoding: "utf8" }).stdout.split(/\s/u)[0]) / 1024;
  const fromTemplate = Array.from({ length: rounds }, () => pgwt(seeded, ["reset", "--from", "big"]).ms);

  record(`Reset from that template (${templateMb.toFixed(0)} MB): stop, clone, start`, fromTemplate, { unit: "ms", method: "`pgwt reset --from big`" });
  pgwt(seeded, ["down"]);

  const clones = Array.from({ length: rounds }, (_, index) => {
    const target = path.join(home, `clone-${index}`);
    const out = spawnSync(process.execPath, ["-e", `const { cloneDir } = await import(${JSON.stringify(path.join(root, "src", "clone.ts"))}); const t = performance.now(); const m = cloneDir(${JSON.stringify(templateData)}, ${JSON.stringify(target)}); console.log(JSON.stringify({ ms: performance.now() - t, m }));`], { encoding: "utf8" }).stdout;
    const parsed = z.object({ ms: z.number(), m: z.string() }).parse(JSON.parse(out));

    rmSync(target, { recursive: true, force: true });

    return parsed.ms;
  });

  record(`Clone the ${templateMb.toFixed(0)} MB template's data folder`, clones, { unit: "ms", method: "`cloneDir()` (one `clonefile(2)` on macOS)" });

  const copyWith = (args: string[]) =>
    Array.from({ length: Math.min(rounds, 3) }, (_, index) => {
      const target = path.join(home, `copy-${index}`);
      const started = performance.now();

      spawnSync("cp", [...args, templateData, target]);
      const ms = performance.now() - started;

      rmSync(target, { recursive: true, force: true });

      return ms;
    });

  record("For comparison: `cp -c -R` (clones file by file)", copyWith(["-c", "-R"]), { unit: "ms", method: "`cp -c -R`" });
  record("For comparison: `cp -R` (copies the bytes)", copyWith(["-R"]), { unit: "ms", method: "`cp -R`" });

  const one = idleMemory(1);
  const five = idleMemory(5);

  record("Idle RAM, 1 server (RSS of the postmaster and its children)", [one.rss], { unit: "MB", method: "`pgwt status` RSS, 15 s after start" });
  record("Idle RAM, 5 servers (sum)", [five.rss], { unit: "MB", method: "same, 5 worktrees" });

  if (process.platform === "darwin") {
    record("Idle RAM, 1 server (phys_footprint, what Activity Monitor shows)", [one.footprint], { unit: "MB", method: "`footprint -p` per process" });
    record("Idle RAM, 5 servers (phys_footprint sum)", [five.footprint], { unit: "MB", method: "same, 5 worktrees" });
  }

  pgwt(first, ["up"]);
  const watcher = Bun.spawn([binary, "watch"], { env: { ...env, PGWT_NO_WATCH: "" }, stdio: ["ignore", "ignore", "ignore"] });

  spawnSync("sleep", ["5"]);
  const watcherMb = Number(spawnSync("ps", ["-o", "rss=", "-p", String(watcher.pid)], { encoding: "utf8" }).stdout.trim()) / 1024;

  watcher.kill();
  pgwt(first, ["down"]);
  record("The idle watcher (one per machine while any server runs)", [watcherMb], { unit: "MB", method: "RSS of `pgwt watch`, 5 s after start" });
  const status = Status.parse(JSON.parse(pgwt(first, ["status", "--json"]).stdout));
  const freshDisk = status.find((row) => row.id.startsWith("fresh-0"))?.diskBytes ?? 0;

  record("Disk per new worktree, as `du` counts it (a clone shares these blocks)", [freshDisk / 1024 / 1024], { unit: "MB", method: "`pgwt status` (du -sk of the instance)" });
  record("Postgres binaries on disk, per version", [Number(spawnSync("du", ["-sk", path.join(cache, readdirSync(cache).find((entry) => /^\d/u.test(entry)) ?? "")], { encoding: "utf8" }).stdout.split(/\s/u)[0]) / 1024], { unit: "MB", method: "du -sk ~/.cache/pgwt/<version>" });
  record("pgwt binary", [readFileSync(binary).length / 1024 / 1024], { unit: "MB", method: "the compiled executable" });
} finally {
  spawnSync(binary, ["down", "--all"], { env, stdio: "ignore" });

  if (existsSync(home)) rmSync(home, { recursive: true, force: true });
}

const cpu = os.cpus()[0]?.model ?? "?";

console.log(`Measured ${new Date().toISOString()} on ${cpu} (${os.cpus().length} cores), ${os.type()} ${os.release()}, ${rounds} rounds, 1-minute load ${Math.min(...loads.map(Number))}–${Math.max(...loads.map(Number))}\n`);

console.log("| What | Median | n | Spread | How |\n|---|---:|---:|---|---|");

for (const row of rows) console.log(`| ${row.join(" | ")} |`);
