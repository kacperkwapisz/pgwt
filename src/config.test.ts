import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_SETTINGS, loadConfig, parseDuration, quoteSetting, renderSettings } from "./config.ts";

const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pgwt-config-")));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const folderWith = (name: string, file: string, text: string) => {
  const dir = path.join(scratch, name);

  Bun.spawnSync(["mkdir", "-p", dir]);
  writeFileSync(path.join(dir, file), text);

  return dir;
};

describe("parseDuration", () => {
  test.each([
    ["15m", 900_000],
    ["90s", 90_000],
    ["1h", 3_600_000],
    ["500ms", 500],
    ["0", 0],
    ["2", 120_000],
    ["1.5m", 90_000],
  ])("%p is %p ms", (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });

  test("rejects anything else", () => {
    expect(() => parseDuration("soon")).toThrow("isn't a duration");
  });
});

describe("loadConfig", () => {
  test("defaults without a config file", () => {
    const config = loadConfig(scratch, {});

    expect(config).toMatchObject({ file: null, version: "17", database: "postgres", user: "postgres", password: "postgres", locale: "C", idle_timeout: 900_000, env: ["DATABASE_URL"], settings: {}, templates: {} });
  });

  test("reads pgwt.toml", () => {
    const dir = folderWith("toml", "pgwt.toml", 'version = 18\ndatabase = "app"\nidle_timeout = "5m"\ntemplate = "seeded"\nenv = ["DATABASE_URL", "TEST_DATABASE_URL"]\n\n[settings]\nshared_buffers = "32MB"\nlog_statement = "all"\n\n[templates.seeded]\ncommand = "bun run db:migrate"\nfiles = ["drizzle"]\n');

    expect(loadConfig(dir, {})).toMatchObject({
      file: path.join(dir, "pgwt.toml"),
      version: "18",
      database: "app",
      idle_timeout: 300_000,
      template: "seeded",
      env: ["DATABASE_URL", "TEST_DATABASE_URL"],
      settings: { shared_buffers: "32MB", log_statement: "all" },
      templates: { seeded: { command: "bun run db:migrate", files: ["drizzle"] } },
    });
  });

  test("reads .pgwt.json", () => {
    const dir = folderWith("json", ".pgwt.json", JSON.stringify({ port: 55_432, templates: { t: { command: ["bun", "seed.ts"] } } }));

    expect(loadConfig(dir, {})).toMatchObject({ port: 55_432, templates: { t: { command: ["bun", "seed.ts"], files: [] } } });
  });

  test("environment variables override the file", () => {
    const dir = folderWith("env", "pgwt.toml", "version = 17\nport = 55001\n");

    expect(loadConfig(dir, { PGWT_PG_VERSION: "18", PGWT_PORT: "55002", PGWT_IDLE_TIMEOUT: "0" })).toMatchObject({ version: "18", port: 55_002, idle_timeout: 0 });
  });

  test("an unknown key or a bad value names the file and the field", () => {
    const dir = folderWith("bad", "pgwt.toml", 'versoin = 17\ndatabase = "My-App"\n');

    expect(() => loadConfig(dir, {})).toThrow(/pgwt\.toml isn't valid:[\s\S]*database[\s\S]*versoin/u);
  });

  test("a file that doesn't parse says so", () => {
    const dir = folderWith("broken", "pgwt.toml", "version = = 17\n");

    expect(() => loadConfig(dir, {})).toThrow("doesn't parse");
  });
});

describe("settings", () => {
  test("values are quoted the way postgresql.conf reads them", () => {
    expect(quoteSetting(true)).toBe("on");
    expect(quoteSetting(false)).toBe("off");
    expect(quoteSetting(100)).toBe("'100'");
    expect(quoteSetting("it's")).toBe("'it''s'");
  });

  test("pgwt.conf has the dev defaults, the config's overrides, and the port and socket last", () => {
    const config = { ...loadConfig(scratch, {}), settings: { shared_buffers: "64MB", log_min_duration_statement: 0 } };
    const text = renderSettings(config, 55_123, "/run/pgwt");

    for (const key of Object.keys(DEFAULT_SETTINGS)) expect(text).toContain(`\n${key} = `);
    expect(text).toContain("shared_buffers = '64MB'");
    expect(text).not.toContain("shared_buffers = '16MB'");
    expect(text).toContain("fsync = 'off'");
    expect(text).toContain("timezone = 'UTC'");
    expect(text).toContain("log_min_duration_statement = '0'");
    expect(text.trimEnd().split("\n").slice(-2)).toEqual(["port = '55123'", "unix_socket_directories = '/run/pgwt'"]);
  });
});
