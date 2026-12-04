import { SERVER_COMMANDS, type CommandInput } from "./commands.ts";
import { describeError, PgwtError } from "./errors.ts";
import { MAINTENANCE_COMMANDS } from "./maintenance.ts";
import { log, print } from "./output.ts";
import type { Env } from "./paths.ts";
import { VERSION } from "./version.ts";

const HELP = `pgwt ${VERSION}: one native Postgres server per git worktree

Usage: pgwt <command> [options]

  up                     Start this worktree's server (creating it on first use); prints its URL
  url [--db NAME]        Print the URL, starting the server if needed
  env [--dotenv]         Print DATABASE_URL and PG* variables: eval "$(pgwt env)"
  exec -- <command>      Start the server, run a command with DATABASE_URL set, leave the server running
  psql [args]            Run psql (from your PATH) against this worktree's server
  down [--all]           Stop this worktree's server (--all: every server)
  rm [--yes]             Stop this worktree's server and delete its data (asks first unless --yes)
  reset [--from NAME]    Throw the data away and start again, from a template or initdb
  status                 Every pgwt server on this machine: worktree, port, state, RAM, disk
  logs [--lines N]       The end of this worktree's Postgres log
  doctor                 Check binaries, tools, disk and this worktree's server; says how to fix each problem
  gc [--yes]             Remove data of deleted worktrees and superseded templates
  template build NAME [--files GLOB]... [--force] [-- <command>]
                         Run a command against a fresh server and keep its data as template NAME
  template list [--all]  Templates of this repository (--all: every repository)
  template rm NAME [--key KEY]
  install [VERSION]      Download Postgres (17, 18 or a full version) and initdb once, starting nothing

Options: --json (machine-readable output on every command), --help, --version
Errors: with --json, {"error": "...", "code": "..."} on stdout. Exit codes: 1 other, 2 usage or config,
  3 Postgres or psql missing, 4 port or server start, 5 download or checksum, 6 template, 7 data from another
  Postgres major (run pgwt reset)
Config: pgwt.toml in the worktree root. Docs: https://github.com/kacperkwapisz/pgwt`;

const COMMANDS = new Map([...SERVER_COMMANDS, ...MAINTENANCE_COMMANDS]);

/** Runs the pgwt command line with `argv` (without the program name); resolves to the exit code. */
export async function main(argv: string[], env: Env, cwd: string) {
  const split = argv.indexOf("--");
  const args = split === -1 ? argv : argv.slice(0, split);
  const rest = split === -1 ? [] : argv.slice(split + 1);
  const command = args.find((arg) => !arg.startsWith("-")) ?? "help";
  const json = args.includes("--json");

  if (args.includes("--version") || command === "version") {
    print(json, { version: VERSION }, VERSION);

    return 0;
  }

  if (args.includes("--help") || command === "help") {
    process.stdout.write(`${HELP}\n`);

    return 0;
  }

  const handler = COMMANDS.get(command);
  const input: CommandInput = { args: args.slice(args.indexOf(command) + 1), rest, json, env, cwd };

  try {
    if (!handler) throw new PgwtError("unknown_command", `Unknown command ${command}. Run pgwt --help for the list.`);

    return await handler(input);
  } catch (cause) {
    const { json: error, exitCode } = describeError(cause);

    if (json) process.stdout.write(`${JSON.stringify(error)}\n`);
    else log(error.error);

    return exitCode;
  }
}

// oxlint-disable-next-line node/no-process-env, node/no-top-level-await -- the entry point hands the environment to every command and waits for it
if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env, process.cwd());
