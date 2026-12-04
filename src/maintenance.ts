import { existsSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { buildTemplate } from "./build.ts";
import type { Command, CommandInput } from "./commands.ts";
import { createContext } from "./context.ts";
import { doctorText, runDoctor } from "./doctor.ts";
import { PgwtError } from "./errors.ts";
import { instancePaths } from "./meta.ts";
import { log, mb, print, statusTable } from "./output.ts";
import { findWorktree } from "./paths.ts";
import { removeInstance, statusAll } from "./stats.ts";
import { listTemplates, removeTemplates, type StoredTemplate } from "./templates.ts";

async function confirm(question: string) {
  if (!process.stdin.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stderr });

  try {
    return /^y(?:es)?$/iu.test(await terminal.question(`${question} [y/N] `));
  } finally {
    terminal.close();
  }
}

function supersededTemplates(templates: StoredTemplate[]) {
  const newest = new Set<string>();

  return templates.filter((template) => {
    const slot = `${template.repoId}/${template.name}`;
    const superseded = newest.has(slot);

    newest.add(slot);

    return superseded || !existsSync(template.repoRoot);
  });
}

const gcCommand: Command = async (input) => {
  const instances = statusAll(input.env).filter((row) => !row.worktreeExists);
  const templates = supersededTemplates(listTemplates(input.env, null));
  const lines = [...instances.map((row) => `instance ${row.id} (${row.worktree}, ${mb(row.diskBytes)})`), ...templates.map((template) => `template ${template.name}@${template.key} (${template.repoRoot}, built ${template.createdAt})`)];

  if (lines.length === 0) {
    print(input.json, { removed: [], candidates: [] }, "Nothing to remove.");

    return 0;
  }

  const listed = lines.join("\n  ");
  const approved = input.args.includes("--yes") || (!input.json && (await confirm(`Remove these?\n  ${listed}\n`)));

  if (!approved) {
    print(input.json, { removed: [], candidates: lines }, `Would remove:\n  ${listed}\nRun pgwt gc --yes to remove them.`);

    return 0;
  }

  for (const row of instances) await removeInstance(input.env, row.id);

  for (const template of templates) rmSync(template.dir, { recursive: true, force: true });
  print(input.json, { removed: lines, candidates: lines }, `Removed:\n  ${listed}`);

  return 0;
};

const rmCommand: Command = async (input) => {
  const { values } = parseArgs({ args: input.args, options: { yes: { type: "boolean" }, json: { type: "boolean" } } });
  const worktree = findWorktree(input.cwd);
  const { id } = worktree;

  if (!existsSync(instancePaths(input.env, id).dir)) {
    print(input.json, { id, removed: false }, "This worktree has no pgwt data to remove.");

    return 0;
  }

  if (!values.yes) {
    if (!process.stdin.isTTY) throw new PgwtError("confirmation_required", `pgwt rm deletes the data of ${id} (${worktree.root}). There's no terminal to ask in, so pass --yes to confirm.`);

    if (!(await confirm(`Stop ${id} (${worktree.root}) and delete its data?`))) {
      print(input.json, { id, removed: false }, "Kept the data.");

      return 0;
    }
  }

  const removed = await removeInstance(input.env, id);

  print(input.json, { id, removed }, removed ? `Removed ${id}: stopped its server and deleted its data.` : "This worktree has no pgwt data to remove.");

  return 0;
};

function currentId(input: CommandInput) {
  try {
    return findWorktree(input.cwd).id;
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

const doctorCommand: Command = async (input) => {
  const report = await runDoctor(input.cwd, input.env);

  print(input.json, report, doctorText(report));

  return report.ok ? 0 : 1;
};

const withoutPassword = ({ password: _password, ...template }: StoredTemplate) => template;

function listCommand(input: CommandInput, all: boolean) {
  const context = createContext(input.cwd, input.env, log);
  const rows = listTemplates(input.env, all ? null : context.worktree.repoId);
  const text = rows.map((row) => `${row.name}@${row.key}  PG ${row.version}  built ${row.createdAt} in ${(row.buildMs / 1000).toFixed(1)} s${all ? `  ${row.repoRoot}` : ""}`);

  print(input.json, rows.map((row) => withoutPassword(row)), rows.length > 0 ? text.join("\n") : "No templates yet. Build one with pgwt template build NAME -- <command>.");

  return 0;
}

const templateCommand: Command = async (input) => {
  const { values, positionals } = parseArgs({ args: input.args, allowPositionals: true, options: { files: { type: "string", multiple: true }, force: { type: "boolean" }, key: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } } });
  const [action, name] = positionals;

  if (action === "list") return listCommand(input, values.all ?? false);

  if (!name) throw new PgwtError("usage", `Name the template: pgwt template ${action ?? "build"} NAME`);
  const context = createContext(input.cwd, input.env, log);

  if (action === "rm") {
    const removed = removeTemplates(context, name, values.key ?? null).map((row) => `${row.name}@${row.key}`);

    print(input.json, { removed }, removed.length > 0 ? `Removed ${removed.join(", ")}` : `No template ${name} to remove`);

    return 0;
  }

  if (action !== "build") throw new PgwtError("usage", `Unknown template command ${action ?? ""}; use build, list or rm`);
  const configured = context.config.templates[name];
  const command = input.rest.length > 0 ? input.rest : configured?.command;

  if (!command) throw new PgwtError("usage", `Template ${name} has no command: give one after --, or add [templates.${name}] to pgwt.toml`);
  const result = await buildTemplate(context, { name, spec: { command, files: values.files ?? configured?.files ?? [] }, force: values.force ?? false });
  const { template } = result;
  const text = result.built ? `Built template ${name}@${template.key} in ${(template.buildMs / 1000).toFixed(1)} s` : `Template ${name}@${template.key} is up to date (pass --force to rebuild)`;

  print(input.json, { ...withoutPassword(template), built: result.built }, text);

  return 0;
};

/** The commands that look after pgwt's data: `status`, `gc`, `rm`, `doctor` and `template`. */
export const MAINTENANCE_COMMANDS = new Map<string, Command>([
  ["status", statusCommand],
  ["gc", gcCommand],
  ["rm", rmCommand],
  ["doctor", doctorCommand],
  ["template", templateCommand],
]);
