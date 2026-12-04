import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { createSandbox, withSql, type UpJson } from "./cli.test-utils.ts";

const sandbox = createSandbox();

afterAll(() => sandbox.cleanup());

type StatusJson = { id: string; running: boolean }[];

const watchLog = path.join(sandbox.env.PGWT_DATA_DIR ?? "", "watch.log");
const watchStarts = () => (existsSync(watchLog) ? readFileSync(watchLog, "utf8").split("\n").filter((line) => line.includes(" watching (pid")).length : 0);

describe("idle watcher", () => {
  test("stops a server once it has had no clients for its idle timeout, never while one is connected", async () => {
    const repo = sandbox.repo("idle");
    const timing = { PGWT_IDLE_TIMEOUT: "500ms", PGWT_WATCH_INTERVAL: "50ms" };
    const up = await sandbox.json<UpJson>(repo, ["up"], timing);

    const stillServed = await withSql(up.url, async (sql) => {
      const watcher = sandbox.run(repo, ["watch"], timing);
      const [row] = await sql`select pg_sleep(0.8), 'served' as answer`;

      return { watcher, answer: row?.answer };
    });

    expect(stillServed.answer).toBe("served");
    const ended = await stillServed.watcher;

    expect(ended.code).toBe(0);
    const status = await sandbox.json<StatusJson>(repo, ["status"]);

    expect(status.find((row) => row.id === up.id)?.running).toBe(false);
    expect(readFileSync(watchLog, "utf8")).toContain(`stopped ${up.id}`);
  });

  test("a second watcher exits at once while one is running", async () => {
    const repo = sandbox.repo("second-watcher");
    const timing = { PGWT_IDLE_TIMEOUT: "500ms", PGWT_WATCH_INTERVAL: "50ms" };

    await sandbox.json<UpJson>(repo, ["up"], timing);
    const before = watchStarts();
    const runs = await Promise.all([sandbox.run(repo, ["watch"], timing), sandbox.run(repo, ["watch"], timing)]);

    expect(runs.map((run) => run.code)).toEqual([0, 0]);
    expect(watchStarts() - before).toBe(1);
  });
});
