import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

import { createSandbox, withSql, type UpJson } from "./cli.test-utils.ts";

const sandbox = createSandbox();

afterAll(() => sandbox.cleanup());

type StatusJson = { id: string; running: boolean; worktreeExists: boolean }[];

type GcJson = { removed: string[]; candidates: string[] };

describe("gc", () => {
  test("lists the data of deleted worktrees, and removes it with --yes", async () => {
    const repo = sandbox.repo("gc-main");
    const doomed = sandbox.worktree(repo, "gc-doomed");
    const kept = await sandbox.json<UpJson>(repo, ["up"]);
    const gone = await sandbox.json<UpJson>(doomed, ["up"]);

    rmSync(doomed, { recursive: true, force: true });
    const dryRun = await sandbox.json<GcJson>(repo, ["gc"]);

    expect(dryRun.removed).toEqual([]);
    expect(dryRun.candidates.join("\n")).toContain(gone.id);
    expect(dryRun.candidates.join("\n")).not.toContain(kept.id);

    const removed = await sandbox.json<GcJson>(repo, ["gc", "--yes"]);

    expect(removed.removed.join("\n")).toContain(gone.id);
    const status = await sandbox.json<StatusJson>(repo, ["status"]);

    expect(status.map((row) => row.id)).toContain(kept.id);
    expect(status.map((row) => row.id)).not.toContain(gone.id);
  });

  test("removes templates superseded by a newer build of the same name", async () => {
    const repo = sandbox.repo("gc-templates");

    await sandbox.json(repo, ["template", "build", "t", "--", "true"]);
    await sandbox.json(repo, ["template", "build", "t", "--", "sh", "-c", "true"]);
    const removed = await sandbox.json<GcJson>(repo, ["gc", "--yes"]);

    expect(removed.removed.filter((line) => line.startsWith("template t@"))).toHaveLength(1);
    expect(await sandbox.json<unknown[]>(repo, ["template", "list"])).toHaveLength(1);
  });
});

type RmJson = { id: string; removed: boolean };

describe("rm", () => {
  test("refuses without --yes when there's no terminal to ask in, and keeps the server", async () => {
    const repo = sandbox.repo("rm-refused");
    const { id } = await sandbox.json<UpJson>(repo, ["up"]);
    const result = await sandbox.run(repo, ["rm", "--json"]);

    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ code: "confirmation_required" });
    const status = await sandbox.json<StatusJson>(repo, ["status"]);

    expect(status.find((row) => row.id === id)?.running).toBe(true);
  });

  test("--yes stops the server and deletes its data and lock; a second call removes nothing", async () => {
    const repo = sandbox.repo("rm-yes");
    const { id, url } = await sandbox.json<UpJson>(repo, ["up"]);
    const removed = await sandbox.json<RmJson>(repo, ["rm", "--yes"]);

    expect(removed).toEqual({ id, removed: true });
    expect(existsSync(path.join(sandbox.env.PGWT_DATA_DIR, "instances", id))).toBe(false);
    expect(existsSync(path.join(sandbox.env.PGWT_DATA_DIR, "locks", `${id}.lock`))).toBe(false);
    expect((await sandbox.json<StatusJson>(repo, ["status"])).map((row) => row.id)).not.toContain(id);
    await expect(withSql(url, (sql) => sql`select 1`)).rejects.toThrow();
    expect(await sandbox.json<RmJson>(repo, ["rm", "--yes"])).toEqual({ id, removed: false });
    expect(await sandbox.json<RmJson>(repo, ["rm"])).toEqual({ id, removed: false });
  });
});

describe("errors", () => {
  test("--json reports an error as JSON with its code, and a missing template exits 6", async () => {
    const repo = sandbox.repo("errors");
    const result = await sandbox.run(repo, ["reset", "--from", "missing", "--json"]);

    expect(result.code).toBe(6);
    expect(JSON.parse(result.stdout)).toEqual({ error: "No template named missing for this repository yet; build it with pgwt template build missing", code: "template_missing" });
  });

  test("a config error names the file and the field", async () => {
    const repo = sandbox.repo("bad-config");

    await Bun.write(`${repo}/pgwt.toml`, "idle_timeout = \"soon\"\n");
    const result = await sandbox.run(repo, ["up"]);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("pgwt.toml isn't valid");
    expect(result.stderr).toContain("idle_timeout");
  });
});
