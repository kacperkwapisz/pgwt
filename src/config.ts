import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { PgwtError } from "./errors.ts";
import type { Env } from "./paths.ts";
import { hasControlCharacter, settingProblem } from "./settings.ts";

/** Config file names pgwt looks for in the worktree root, in this order. */
export const CONFIG_FILES = ["pgwt.toml", ".pgwt.toml", ".pgwt.json"];


const DURATION = /^(?<amount>\d+(?:\.\d+)?)\s*(?<unit>ms|s|m|h)?$/u;

const UNIT_MS = new Map([
  ["ms", 1],
  ["s", 1000],
  ["m", 60_000],
  ["h", 3_600_000],
]);

/** Milliseconds in a duration such as `15m`, `90s`, `1h` or `0` (a bare number is minutes). */
export function parseDuration(text: string) {
  const match = DURATION.exec(text.trim());

  if (!match?.groups) throw new PgwtError("config_invalid", `"${text}" isn't a duration; write it like 15m, 90s, 1h or 0`);

  return Math.round(Number(match.groups.amount) * (UNIT_MS.get(match.groups.unit ?? "m") ?? 60_000));
}

const Duration = z.union([z.number().nonnegative(), z.string()]).transform((value, context) => {
  try {
    return parseDuration(String(value));
  } catch (cause) {
    context.addIssue({ code: "custom", message: cause instanceof Error ? cause.message : String(cause) });

    return z.NEVER;
  }
});

const Name = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/iu, "use letters, digits, dashes and underscores");
const Identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/u, "use lowercase letters, digits and underscores");
const Version = z.union([z.number().int(), z.string()]).transform(String).pipe(z.string().regex(/^\d+(?:\.\d+\.\d+)?$/u, "use a major version like 17 or a full one like 17.12.0"));
const Setting = z.union([z.string(), z.number(), z.boolean()]);

const Settings = z.record(z.string().regex(/^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?$/u, "use a setting name such as work_mem or pg_stat_statements.track"), Setting).superRefine((settings, context) => {
  for (const [name, value] of Object.entries(settings)) {
    const problem = settingProblem(name, value);

    if (problem) context.addIssue({ code: "custom", path: [name], message: `pgwt doesn't allow ${name}: ${problem}` });
  }
});

const SettingOrGroup = z.union([Setting.transform((value) => new Map([["", value]])), z.record(z.string(), Setting).transform((group) => new Map(Object.entries(group)))]);

const DottedSettings = z
  .record(z.string(), SettingOrGroup)
  .transform((raw) => Object.fromEntries(Object.entries(raw).flatMap(([name, values]) => [...values].map(([inner, value]) => [inner ? `${name}.${inner}` : name, value]))))
  .pipe(Settings);

const Command = z.union([z.string().min(1), z.array(z.string()).min(1)]);

const Template = z.strictObject({
  command: Command,
  files: z.array(z.string()).default([]),
});

/** What a `pgwt.toml` or `.pgwt.json` may contain. */
export const ConfigFile = z.strictObject({
  version: Version.default("17"),
  port: z.number().int().min(1024).max(65_535).optional(),
  database: Identifier.default("postgres"),
  user: Identifier.default("postgres"),
  password: z.string().min(1).refine((password) => !hasControlCharacter(password), "a password can't hold a line break or another control character").optional(),
  locale: z.string().default("C"),
  idle_timeout: Duration.default(15 * 60_000),
  template: Name.optional(),
  env: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/u)).min(1).default(["DATABASE_URL"]),
  settings: DottedSettings.default({}),
  templates: z.record(Name, Template).default({}),
});

/** A parsed config, with defaults filled in and environment overrides applied. */
export type Config = z.output<typeof ConfigFile> & { file: string | null };

/** A template's command and the files whose contents decide when it's out of date. */
export type TemplateSpec = z.output<typeof Template>;

/** The only address a pgwt server listens on, whatever its config or `ALTER SYSTEM` say. */
export const LISTEN_ADDRESS = "127.0.0.1";

/** Postgres settings every pgwt server starts with. `settings` in the config overrides any of them. */
export const DEFAULT_SETTINGS = {
  max_connections: 100,
  shared_buffers: "16MB",
  fsync: "off",
  synchronous_commit: "off",
  full_page_writes: "off",
  wal_level: "minimal",
  max_wal_senders: 0,
  max_wal_size: "64MB",
  min_wal_size: "32MB",
  autovacuum: "off",
  timezone: "UTC",
  log_timezone: "UTC",
} satisfies Record<string, string | number>;

function readConfigFile(file: string) {
  const text = readFileSync(file, "utf8");

  try {
    return file.endsWith(".json") ? JSON.parse(text) : Bun.TOML.parse(text);
  } catch (cause) {
    throw new PgwtError("config_invalid", `${file} doesn't parse: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** The config of a worktree: its config file (if any), defaults, then `PGWT_PG_VERSION`, `PGWT_PORT` and `PGWT_IDLE_TIMEOUT`. */
export function loadConfig(root: string, env: Env) {
  const file = CONFIG_FILES.map((name) => path.join(root, name)).find((candidate) => existsSync(candidate)) ?? null;
  const raw = file ? readConfigFile(file) : {};
  const parsed = ConfigFile.safeParse(raw);

  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top level)"}: ${issue.message}`);

    throw new PgwtError("config_invalid", `${file ?? "config"} isn't valid:\n  ${issues.join("\n  ")}`);
  }

  const config: Config = { ...parsed.data, file };

  if (env.PGWT_PG_VERSION) config.version = Version.parse(env.PGWT_PG_VERSION);

  if (env.PGWT_PORT) config.port = z.coerce.number().int().min(1024).max(65_535).parse(env.PGWT_PORT);

  if (env.PGWT_IDLE_TIMEOUT) config.idle_timeout = parseDuration(env.PGWT_IDLE_TIMEOUT);

  return config;
}

/** A setting's value as `postgresql.conf` writes it. */
export function quoteSetting(value: string | number | boolean) {
  if (value === true) return "on";

  if (value === false) return "off";

  return `'${String(value).replaceAll("\\", String.raw`\\`).replaceAll("'", "''")}'`;
}

/** Where and how one server runs: what `pinnedSettings` fixes for it. */
export type Pins = { port: number; socketDir: string; dataDir: string; major: number };

/**
 * The settings pgwt fixes for every server, whatever `postgresql.conf`, `postgresql.auto.conf` or a client say: the
 * listen address, port and socket folder, a socket only this user opens, no WAL archiving, pgwt's own `pg_hba.conf`,
 * and on Postgres 17 and later no `ALTER SYSTEM`. They go in `pgwt.conf` and on the server's command line, which
 * outranks every config file.
 */
export function pinnedSettings(pins: Pins) {
  const pinned: [string, string | number][] = [
    ["listen_addresses", LISTEN_ADDRESS],
    ["port", pins.port],
    ["unix_socket_directories", pins.socketDir],
    ["unix_socket_permissions", "0700"],
    ["archive_mode", "off"],
    ["hba_file", path.join(pins.dataDir, "pg_hba.conf")],
  ];

  if (pins.major >= 17) pinned.push(["allow_alter_system", "off"]);

  return pinned;
}

/**
 * The `pgwt.conf` that a server's `postgresql.conf` includes: defaults, the config's settings (checked against the
 * allow-list in `settings.ts`), then `pinnedSettings`.
 */
export function renderSettings(config: Config, pins: Pins) {
  const merged = new Map<string, string | number | boolean>([...Object.entries(DEFAULT_SETTINGS), ...Object.entries(config.settings), ...pinnedSettings(pins)]);

  const lines = [...merged].map(([key, value]) => `${key} = ${quoteSetting(value)}`);

  return `# Written by pgwt on every start. Change settings in pgwt.toml instead.\n${lines.join("\n")}\n`;
}
