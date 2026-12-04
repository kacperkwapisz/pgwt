import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";

import { concurrently, type ConcurrentlyCommandInput } from "concurrently";
import { z } from "zod";

import { GIT_REPOSITORY_VARIABLES } from "./git-env.ts";

// WARNING: the tasks below must never see a git hook's GIT_DIR, or a test's `git init` in a temporary folder writes into this repository instead (tools/git-env.ts).
for (const name of GIT_REPOSITORY_VARIABLES) Reflect.deleteProperty(process.env, name);

const root = path.resolve(import.meta.dirname, "..");
const STEPS = ["lint", "typecheck", "test"];
const args = process.argv.slice(2);
const wantsChanged = args.includes("--changed");
const requested = args.filter((arg) => !arg.startsWith("--"));
const steps = requested.length > 0 ? requested : STEPS;
const unknown = steps.filter((step) => !STEPS.includes(step));

if (unknown.length > 0) {
  console.error(`Unknown step ${unknown.join(", ")}; use lint, typecheck or test`);
  process.exit(2);
}

const Dependencies = z.record(z.string(), z.string()).default({});

const Checks = z
  .object({
    baseBranch: z.string().default("main"),
    heavy: z.record(z.string(), z.number()).default({}),
    runtimeInputs: z.record(z.string(), z.array(z.string())).default({}),
    rerunEverything: z.array(z.string()).default([]),
  })
  .prefault({});

const Manifest = z.object({
  name: z.string().optional(),
  workspaces: z.array(z.string()).optional(),
  scripts: z.record(z.string(), z.string()).default({}),
  dependencies: Dependencies,
  devDependencies: Dependencies,
  checks: Checks,
});

const Bunfig = z.object({ test: z.object({ preload: z.array(z.string()).default([]) }).prefault({}) });

const readManifest = (dir: string) => Manifest.parse(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")));
const rootManifest = readManifest(root);
const config = rootManifest.checks;
const cores = availableParallelism();
const heavyShare = new Map(Object.entries(config.heavy));
const workers = process.env.TEST_WORKERS;
const onlyTests = (process.env.CHECK_TESTS ?? "").split(",").filter(Boolean);
const processes = process.env.CHECK_PROCESSES ?? String(Math.max(2, Math.floor(cores / 3)));
const junit = process.env.CHECK_JUNIT ? path.resolve(process.env.CHECK_JUNIT) : null;

const git = (gitArgs: string[]) => execFileSync("git", gitArgs, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const inside = (file: string, dir: string) => dir === root || path.join(root, file).startsWith(`${dir}${path.sep}`);

function preloads(dir: string, script: string) {
  const fromScript = [...script.matchAll(/--preload[= ](?<file>\S+)/gu)].map((match) => match.groups?.file ?? "");
  const bunfig = path.join(dir, "bunfig.toml");
  const fromBunfig = existsSync(bunfig) ? Bunfig.parse(Bun.TOML.parse(readFileSync(bunfig, "utf8"))).test.preload : [];

  return [...fromBunfig, ...fromScript].map((file) => path.relative(root, path.resolve(dir, file)));
}

function entryFor(dir: string) {
  const manifest = readManifest(dir);
  const all = { ...manifest.dependencies, ...manifest.devDependencies };
  const uses = Object.entries(all).filter(([, version]) => version.startsWith("workspace:")).map(([name]) => name);

  return { name: manifest.name ?? path.basename(dir), path: dir, scripts: manifest.scripts, uses, preloads: preloads(dir, manifest.scripts.test ?? "") };
}

const packages = rootManifest.workspaces
  ? rootManifest.workspaces.flatMap((pattern) => globSync(`${pattern}/package.json`, { cwd: root })).toSorted().map((file) => entryFor(path.join(root, path.dirname(file))))
  : [entryFor(root)];

type Entry = (typeof packages)[number];

const RERUN_EVERYTHING = [/(?:^|\/)package\.json$/u, /^bun\.lock$/u, /^\.bun-version$/u, /(?:^|\/)bunfig\.toml$/u, /(?:^|\/)tsconfig[^/]*\.json$/u, /^tools\//u, /^\.github\//u];
const extraRerun = config.rerunEverything.map((pattern) => new Bun.Glob(pattern));
const IMPORTED = /\.(?:ts|tsx|mts|cts)$/u;
const SPAWNED = /^scripts\//u;
const PROSE = /\.md$/u;

function since() {
  const base = process.env.CHECK_SINCE ?? config.baseBranch;

  try {
    return execFileSync("git", ["merge-base", "HEAD", base], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().slice(0, 12);
  } catch {
    console.log(`No merge base with ${base} (a first push, or set CHECK_SINCE to a branch or commit): checking everything`);

    return "";
  }
}

const changedSince = wantsChanged ? since() : "";
const changed = changedSince !== "";
const changedFiles = changedSince ? [...git(["diff", "--name-only", changedSince]), ...git(["ls-files", "--others", "--exclude-standard"])] : [];
const everything = changedFiles.find((file) => RERUN_EVERYTHING.some((pattern) => pattern.test(file)) || extraRerun.some((glob) => glob.match(file)));
const byName = new Map(packages.map((entry) => [entry.name, entry]));

function dependencies(name: string, seen = new Set<string>()) {
  for (const used of byName.get(name)?.uses ?? []) {
    if (!seen.has(used)) {
      seen.add(used);
      dependencies(used, seen);
    }
  }

  return seen;
}

const dependencyDirs = (entry: Entry) => [...dependencies(entry.name)].flatMap((name) => byName.get(name)?.path ?? []);

function touches(entry: Entry) {
  if (everything) return true;
  const dirs = [entry.path, ...dependencyDirs(entry)];

  return changedFiles.some((file) => !PROSE.test(file) && dirs.some((dir) => inside(file, dir)));
}

function unimported(entry: Entry) {
  return changedFiles.find((file) => {
    if (!inside(file, entry.path) || PROSE.test(file)) return false;
    const own = path.relative(entry.path, path.join(root, file));

    return !IMPORTED.test(own) || SPAWNED.test(own);
  });
}

function fullRunReason(entry: Entry) {
  if (everything) return everything;
  const inputs = [...(config.runtimeInputs[entry.name] ?? []), ...entry.preloads].map((input) => path.join(root, input));
  const runtime = changedFiles.find((file) => inputs.some((input) => path.join(root, file).startsWith(input)));

  if (runtime) return runtime;

  return unimported(entry) ?? changedFiles.find((file) => !PROSE.test(file) && dependencyDirs(entry).some((dir) => inside(file, dir))) ?? null;
}

const reasons: string[] = [];
const reportName = (entry: Entry) => (entry.path === root ? "root" : path.relative(root, entry.path).replaceAll(path.sep, "-"));

function withReports(script: string, entry: Entry) {
  if (!junit) return script;
  let count = 0;

  return script.replaceAll("bun test", () => `bun test --reporter=junit --reporter-outfile=${path.join(junit, `${reportName(entry)}-${(count += 1)}.xml`)}`);
}

function testCommand(entry: Entry) {
  const script = entry.scripts.test ?? "";

  if (!changed) return withReports(script, entry);
  const reason = fullRunReason(entry);

  if (reason) {
    reasons.push(`${entry.name}: every test (${reason} changed)`);

    return withReports(script, entry);
  }

  return script.replaceAll("bun test", `bun test --changed=${changedSince}`);
}

type Task = Extract<ConcurrentlyCommandInput, object> & { name: string };

const binPath = (entry: Entry) => [path.join(entry.path, "node_modules", ".bin"), path.join(root, "node_modules", ".bin"), process.env.PATH ?? ""].join(path.delimiter);
const ownScript = (entry: Entry, script: string) => entry.path !== root || !(entry.scripts[script] ?? "").includes("tools/check.ts");
const light: Task[] = [];
const heavy: Task[] = [];

if (steps.includes("lint")) light.push({ name: "lint", command: "bun run lint", cwd: root });

if (junit) mkdirSync(junit, { recursive: true });

const toolsConfig = path.join(root, "tools", "tsconfig.json");

if (steps.includes("typecheck") && existsSync(toolsConfig) && (!changed || everything)) light.push({ name: "typecheck tools", command: `bun tools/typecheck.ts ${toolsConfig}`, cwd: root });

for (const entry of packages) {
  if (steps.includes("typecheck") && entry.scripts.typecheck && ownScript(entry, "typecheck") && (!changed || touches(entry))) {
    light.push({ name: `typecheck ${entry.name}`, command: "bun run typecheck", cwd: entry.path });
  }

  const reachable = !changed || touches(entry) || fullRunReason(entry) !== null;
  const wanted = onlyTests.length === 0 || onlyTests.includes(entry.name);

  if (steps.includes("test") && entry.scripts.test && ownScript(entry, "test") && reachable && wanted) {
    const share = heavyShare.get(entry.name);
    const env = { TEST_WORKERS: workers ?? String(Math.min(share ?? 2, cores)), PATH: binPath(entry) };
    const task = { name: `test ${entry.name}`, command: testCommand(entry), cwd: entry.path, env };

    if (share) heavy.push(task);
    else light.push(task);
  }
}

const order = [...heavyShare.keys()];

heavy.sort((a, b) => order.indexOf(a.name.slice(5)) - order.indexOf(b.name.slice(5)));

const scope = changed ? ` (typechecks and tests narrowed to changes since ${changedSince})` : "";

console.log(`Running ${light.length} light tasks ${processes} at a time, then ${heavy.length} heavy test suites one at a time on ${cores} cores${scope}`);

for (const reason of reasons) console.log(`  ${reason}`);

function run(commands: Task[], maxProcesses: number | string) {
  const { result } = concurrently(commands, { maxProcesses, group: true, timings: true, prefix: "[{name}]", successCondition: "all" });

  return result.catch((events: Awaited<typeof result>) => events);
}

const closed = [...(light.length > 0 ? await run(light, processes) : []), ...(heavy.length > 0 ? await run(heavy, 1) : [])];

const budgets = new Map(
  (process.env.CHECK_BUDGETS ?? "")
    .split(",")
    .filter(Boolean)
    .map((pair) => {
      const [step = "", seconds = ""] = pair.split("=");

      return [step, Number(seconds)];
    }),
);

const overBudget = closed.flatMap((event) => {
  const budget = budgets.get(event.command.name.split(" ")[0] ?? "");

  return budget !== undefined && event.timings.durationSeconds > budget ? [`${event.command.name} (${event.timings.durationSeconds.toFixed(1)} s, budget ${budget} s)`] : [];
});

const TEST_FILE = /\.test\.tsx?$/u;

function unrunFiles() {
  if (!junit || changed || !steps.includes("test")) return [];
  const ran = new Map<string, number>();

  for (const report of readdirSync(junit)) {
    const entry = packages.find((candidate) => report.startsWith(`${reportName(candidate)}-`));
    const xml = entry ? readFileSync(path.join(junit, report), "utf8") : "";
    const suites = [...xml.matchAll(/<testsuite name="[^"]*" file="(?<file>[^"]+)"/gu)];
    const files = new Set(suites.map((match) => path.relative(root, path.resolve(entry?.path ?? root, match.groups?.file ?? ""))));

    for (const file of files) ran.set(file, (ran.get(file) ?? 0) + 1);
  }

  const tested = packages.filter((entry) => entry.scripts.test?.includes("bun test") && (onlyTests.length === 0 || onlyTests.includes(entry.name)));
  const nested = (file: string) => packages.some((other) => other.path !== root && !tested.includes(other) && inside(file, other.path));
  const expected = git(["ls-files", ...tested.map((entry) => path.relative(root, entry.path) || ".")]).filter((file) => TEST_FILE.test(file) && !nested(file));
  const missing = expected.flatMap((file) => (ran.has(file) ? [] : [`${file} (never ran)`]));
  const twice = [...ran].flatMap(([file, times]) => (times > 1 ? [`${file} (ran twice)`] : []));

  if (missing.length === 0 && twice.length === 0) console.log(`\nEvery one of the ${expected.length} test files ran once`);

  return [...missing, ...twice];
}

const unrun = unrunFiles();
const failed = [...closed.flatMap((event) => (event.exitCode === 0 ? [] : [event.command.name])), ...overBudget, ...unrun];

if (failed.length > 0) {
  console.error(`\nFailed (${failed.length}): ${failed.join(", ")}`);
  process.exit(1);
}

console.log(`\nAll ${closed.length} tasks passed`);
