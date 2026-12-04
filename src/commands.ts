import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { ensureBase } from "./base.ts";
import { currentPlatform, ensureBinaries, resolveVersion, warmUp } from "./binaries.ts";
import { connectionEnv } from "./build.ts";
import { createContext, type Context } from "./context.ts";
import { down, reset, up, type UpResult } from "./instance.ts";
import { connectionOf, instancePaths, listInstances } from "./meta.ts";
import { describeUp, log, print, shellQuote, statusTable, upJson } from "./output.ts";
import type { Env } from "./paths.ts";
import { connectionUrl } from "./server.ts";
import { statusAll } from "./stats.ts";
import { ensureWatcher, watch } from "./watch.ts";

/** What a command gets: its arguments, the words after `--`, `--json`, the environment and the folder it runs in. */
export type CommandInput = { args: string[]; rest: string[]; json: boolean; env: Env; cwd: string };

/** A command; resolves to the process exit code. */
export type Command = (input: CommandInput) => Promise<number> | number;

const contextOf = (input: CommandInput) => createContext(input.cwd, input.env, log);

async function upAndWatch(context: Context) {
  const result = await up(context);
  const note = describeUp(result);

  if (note) log(note);
  ensureWatcher(context.env);

  return result;
}

function runChild(child: string[], env: Env) {
  const [file, ...args] = child;

  if (!file) throw new Error("Give a command after --, e.g. pgwt exec -- bun test");

  return Bun.spawn([file, ...args], { env, stdio: ["inherit", "inherit", "inherit"] }).exited;
}

const childEnv = (input: CommandInput, result: UpResult, names: string[]) => ({ ...input.env, ...connectionEnv(connectionOf(result.meta), names) });

const upCommand: Command = async (input) => {
  const result = await upAndWatch(contextOf(input));

  print(input.json, upJson(result), result.url);

  return 0;
};

const urlCommand: Command = async (input) => {
  const { values } = parseArgs({ args: input.args, options: { db: { type: "string" }, json: { type: "boolean" } } });
  const result = await upAndWatch(contextOf(input));
  const url = values.db ? connectionUrl({ ...connectionOf(result.meta), database: values.db }) : result.url;

  print(input.json, { ...upJson(result), url }, url);

  return 0;
};

const envCommand: Command = async (input) => {
  const { values } = parseArgs({ args: input.args, options: { dotenv: { type: "boolean" }, name: { type: "string", multiple: true }, json: { type: "boolean" } } });
  const context = contextOf(input);
  const result = await upAndWatch(context);
  const vars = connectionEnv(connectionOf(result.meta), values.name ?? context.config.env);
  const text = Object.entries(vars).map(([name, value]) => (values.dotenv ? `${name}=${value}` : `export ${name}=${shellQuote(value)}`));

  print(input.json, vars, text.join("\n"));

  return 0;
};

const execCommand: Command = async (input) => {
  const context = contextOf(input);
  const result = await upAndWatch(context);

  return runChild(input.rest, childEnv(input, result, context.config.env));
};

const psqlCommand: Command = async (input) => {
  const psql = Bun.which("psql", { PATH: input.env.PATH ?? "" });

  if (!psql) throw new Error("psql isn't on your PATH. pgwt's Postgres download has only the server; install the client with brew install libpq (macOS) or apt install postgresql-client (Debian, Ubuntu)");
  const result = await upAndWatch(contextOf(input));

  return runChild([psql, ...input.args.filter((arg) => arg !== "--json"), ...input.rest], childEnv(input, result, []));
};

const downCommand: Command = async (input) => {
  if (input.args.includes("--all")) {
    const stopped = [];

    for (const meta of listInstances(input.env)) if (await down(input.env, meta.id)) stopped.push(meta.id);
    print(input.json, { stopped }, stopped.length > 0 ? `Stopped ${stopped.join(", ")}` : "No server was running");

    return 0;
  }

  const { id } = contextOf(input).worktree;
  const stopped = await down(input.env, id);

  print(input.json, { id, stopped }, stopped ? `Stopped ${id}` : "This worktree's server wasn't running");

  return 0;
};

const resetCommand: Command = async (input) => {
  const { values } = parseArgs({ args: input.args, options: { from: { type: "string" }, json: { type: "boolean" } } });
  const result = await reset(contextOf(input), values.from ?? null);

  log(describeUp(result) ?? "");
  ensureWatcher(input.env);
  print(input.json, upJson(result), result.url);

  return 0;
};

const logsCommand: Command = (input) => {
  const { values } = parseArgs({ args: input.args, options: { lines: { type: "string" }, json: { type: "boolean" } } });
  const file = instancePaths(input.env, contextOf(input).worktree.id).log;
  const lines = existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").slice(-Number(values.lines ?? 40)) : [];

  print(input.json, { file, lines }, lines.length > 0 ? lines.join("\n") : `No log yet at ${file}`);

  return 0;
};

function currentId(input: CommandInput) {
  try {
    return contextOf(input).worktree.id;
  } catch {
    return null;
  }
}

const statusCommand: Command = (input) => {
  const rows = statusAll(input.env);
  const current = currentId(input);

  print(input.json, rows.map(({ password: _password, ...row }) => ({ ...row, current: row.id === current })), statusTable(rows, current));

  return 0;
};

const installCommand: Command = async (input) => {
  const context = contextOf(input);
  const spec = input.args.find((arg) => !arg.startsWith("-")) ?? context.config.version;
  const binaries = await ensureBinaries(resolveVersion(spec), input.env, log);

  warmUp(binaries);
  await ensureBase({ ...context, config: { ...context.config, version: binaries.version } }, binaries);
  print(input.json, { ...binaries, platform: currentPlatform() }, `Postgres ${binaries.version} is in ${path.dirname(binaries.bin)}`);

  return 0;
};

const watchCommand: Command = async (input) => {
  await watch(input.env);

  return 0;
};

/** The commands that work on one worktree's server, and the machine-wide ones that need no config. */
export const SERVER_COMMANDS = new Map<string, Command>([
  ["up", upCommand],
  ["url", urlCommand],
  ["env", envCommand],
  ["exec", execCommand],
  ["psql", psqlCommand],
  ["down", downCommand],
  ["reset", resetCommand],
  ["logs", logsCommand],
  ["status", statusCommand],
  ["install", installCommand],
  ["watch", watchCommand],
]);
