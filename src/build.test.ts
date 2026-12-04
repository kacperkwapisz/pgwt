import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { createSandbox, withSql, type UpJson } from "./cli.test-utils.ts";

const sandbox = createSandbox();

afterAll(() => sandbox.cleanup());

const sqlCommand = (statements: string) => [process.execPath, "-e", `await Bun.sql.unsafe(${JSON.stringify(statements)}); await Bun.sql.close();`];

type TemplateJson = { name: string; key: string; built: boolean; version: string };

const expectedClone = process.platform === "darwin" ? ["clonefile"] : ["reflink", "copy"];

describe("templates", () => {
  test("build runs the command against a fresh server; reset --from clones it", async () => {
    const repo = sandbox.repo("tpl");
    const built = await sandbox.json<TemplateJson>(repo, ["template", "build", "seeded", "--", ...sqlCommand("create extension pg_trgm; create table seeded (id int); insert into seeded select generate_series(1, 1000)")]);

    expect(built.built).toBe(true);
    const again = await sandbox.json<TemplateJson>(repo, ["template", "build", "seeded", "--", ...sqlCommand("create extension pg_trgm; create table seeded (id int); insert into seeded select generate_series(1, 1000)")]);

    expect(again).toMatchObject({ built: false, key: built.key });
    const reset = await sandbox.json<UpJson>(repo, ["reset", "--from", "seeded"]);

    expect(reset.origin).toBe(`template:seeded@${built.key}`);
    expect(expectedClone).toContain(reset.clone ?? "none");
    expect(await withSql(reset.url, async (sql) => (await sql`select count(*)::int as rows from seeded`)[0])).toEqual({ rows: 1000 });

    const list = await sandbox.json<TemplateJson[]>(repo, ["template", "list"]);

    expect(list.map((row) => row.name)).toEqual(["seeded"]);
  });

  test("a template named in pgwt.toml seeds new worktrees, and says when its files changed", async () => {
    const repo = sandbox.repo("configured");

    writeFileSync(path.join(repo, "schema.sql"), "create table things (id int);\n");
    writeFileSync(path.join(repo, "pgwt.toml"), `template = "base"\n\n[templates.base]\ncommand = ${JSON.stringify(sqlCommand("create table things (id int)"))}\nfiles = ["schema.sql"]\n`);
    const built = await sandbox.json<TemplateJson>(repo, ["template", "build", "base"]);
    const fresh = await sandbox.json<UpJson>(repo, ["up"]);

    expect(fresh).toMatchObject({ state: "created", origin: `template:base@${built.key}` });
    expect(await withSql(fresh.url, async (sql) => (await sql`select count(*)::int as rows from things`)[0])).toEqual({ rows: 0 });

    writeFileSync(path.join(repo, "schema.sql"), "create table things (id int, name text);\n");
    const stale = await sandbox.run(repo, ["reset", "--json"]);

    expect(stale.code).toBe(0);
    expect(stale.stderr).toContain("Template base is out of date");
  });

  test("a failing command stores nothing", async () => {
    const repo = sandbox.repo("broken");
    const failed = await sandbox.run(repo, ["template", "build", "broken", "--", "sh", "-c", "exit 4"]);

    expect(failed.code).toBe(6);
    expect(failed.stderr).toContain("exited with code 4");
    expect(await sandbox.json<TemplateJson[]>(repo, ["template", "list"])).toEqual([]);
  });

  test("rm removes a template", async () => {
    const repo = sandbox.repo("removable");

    await sandbox.json<TemplateJson>(repo, ["template", "build", "gone", "--", "true"]);
    const removed = await sandbox.json<{ removed: string[] }>(repo, ["template", "rm", "gone"]);

    expect(removed.removed).toHaveLength(1);
    expect(await sandbox.json<TemplateJson[]>(repo, ["template", "list"])).toEqual([]);
  });
});
