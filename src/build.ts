import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ensureBase } from "./base.ts";
import { ensureBinaries, majorOf } from "./binaries.ts";
import { cloneDir } from "./clone.ts";
import { renderSettings, type TemplateSpec } from "./config.ts";
import type { Context } from "./context.ts";
import { PgwtError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { socketDirFor } from "./paths.ts";
import { ephemeralPort } from "./ports.ts";
import { connectionUrl, ensureDatabase, prepareData, randomPassword, setPassword, startServer, stopServer, type Connection } from "./server.ts";
import { readTemplate, repoTemplatesDir, templateKey, type StoredTemplate, type TemplateMeta } from "./templates.ts";

/** A command to run with a server's variables set; a string runs through `sh -c`. */
export type RunRequest = { command: string | string[]; cwd: string; env: Record<string, string | undefined> };

/** Runs a command with its stdout sent to stderr (so `--json` output stays clean); resolves to its exit code. */
export function runCommand(request: RunRequest) {
  const [file = "sh", ...args] = Array.isArray(request.command) ? request.command : ["sh", "-c", request.command];
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const child = spawn(file, args, { cwd: request.cwd, env: request.env, stdio: ["inherit", process.stderr, "inherit"] });

  child.once("error", reject);
  child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));

  return promise;
}

/** The variables a command run against a server gets: `DATABASE_URL` (and the config's other names) and libpq's `PG*`. */
export function connectionEnv(connection: Connection, names: string[]) {
  const url = connectionUrl(connection);

  return {
    ...Object.fromEntries(names.map((name) => [name, url])),
    PGHOST: "127.0.0.1",
    PGPORT: String(connection.port),
    PGUSER: connection.user,
    PGPASSWORD: connection.password,
    PGDATABASE: connection.database,
  };
}

/** What `buildTemplate` builds. */
export type BuildRequest = { name: string; spec: TemplateSpec; force: boolean };

/** The result of `buildTemplate`: the stored template, and whether it was built now or already up to date. */
export type BuildResult = { template: StoredTemplate; built: boolean };

async function buildIn(context: Context, request: BuildRequest, staging: string) {
  const { env, worktree, config, log } = context;
  const startedAt = performance.now();
  const binaries = await ensureBinaries(config.version, env, log);
  const dataDir = path.join(staging, "data");
  const connection = { port: await ephemeralPort(), user: config.user, password: randomPassword(), database: config.database };
  const pins = { port: connection.port, socketDir: socketDirFor(staging, connection.port), dataDir, major: majorOf(binaries.version) };
  const { command } = request.spec;

  cloneDir(await ensureBase(context, binaries), dataDir);
  writeFileSync(path.join(dataDir, "pgwt.conf"), renderSettings(config, pins));
  prepareData({ dataDir, socketDir: pins.socketDir, log });
  setPassword({ bin: binaries.bin, dataDir, user: connection.user, password: connection.password, env });
  await startServer({ bin: binaries.bin, dataDir, logFile: path.join(staging, "postgres.log"), pins });
  await ensureDatabase(connection);
  log(`Building template ${request.name}: ${Array.isArray(command) ? command.join(" ") : command}`);
  const code = await runCommand({ command, cwd: worktree.root, env: { ...env, ...connectionEnv(connection, config.env), PGWT_TEMPLATE: request.name } });

  if (code !== 0) throw new PgwtError("template_command_failed", `The template command exited with code ${code}; template ${request.name} wasn't stored`);
  await stopServer(dataDir);

  return {
    name: request.name,
    key: "",
    repoId: worktree.repoId,
    repoRoot: worktree.repoRoot,
    command,
    files: request.spec.files,
    version: binaries.version,
    user: config.user,
    database: config.database,
    createdAt: new Date().toISOString(),
    buildMs: Math.round(performance.now() - startedAt),
  } satisfies TemplateMeta;
}

/**
 * Builds a template: a fresh server in a staging folder, the command run against it with `DATABASE_URL` set, a clean
 * stop, then the data folder moved into place under its key. An existing template with the same key is kept unless
 * `force`. A failing command stores nothing.
 */
export function buildTemplate(context: Context, request: BuildRequest) {
  const key = templateKey(context, request.name, request.spec);
  const nameDir = path.join(repoTemplatesDir(context.env, context.worktree.repoId), request.name);
  const finalDir = path.join(nameDir, key);

  return withLock(`${nameDir}.lock`, async () => {
    const existing = readTemplate(finalDir);

    if (existing && !request.force) return { template: existing, built: false } satisfies BuildResult;
    const staging = path.join(nameDir, `.build-${key}-${process.pid}`);

    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });

    try {
      const meta: TemplateMeta = { ...(await buildIn(context, request, staging)), key };

      rmSync(finalDir, { recursive: true, force: true });
      mkdirSync(finalDir, { recursive: true });
      renameSync(path.join(staging, "data"), path.join(finalDir, "data"));
      writeFileSync(path.join(finalDir, "template.json"), `${JSON.stringify(meta, null, 2)}\n`);

      return { template: { ...meta, dir: finalDir, dataDir: path.join(finalDir, "data") }, built: true } satisfies BuildResult;
    } finally {
      await stopServer(path.join(staging, "data")).catch(() => false);
      rmSync(staging, { recursive: true, force: true });
    }
  }, { onWait: () => context.log(`Waiting for another pgwt to finish building template ${request.name}`) });
}
