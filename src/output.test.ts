import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { describeUp, mb, shellQuote, statusTable } from "./output.ts";
import type { InstanceStatus } from "./stats.ts";
import { VERSION } from "./version.ts";

const meta = { id: "app-12345678", worktree: "/code/app", repoRoot: "/code/app", repoId: "app-12345678", port: 55_001, version: "17.12.0", user: "postgres", password: "postgres", database: "postgres", idleTimeoutMs: 900_000, createdAt: "2026-12-04T00:00:00.000Z", origin: "template:seeded@abc" };

describe("output", () => {
  test("shellQuote survives single quotes", () => {
    expect(shellQuote("it's")).toBe(String.raw`'it'\''s'`);
  });

  test("mb rounds to one decimal", () => {
    expect(mb(18_874_368)).toBe("18.0 MB");
  });

  test("describeUp says how the server came up, and nothing when it already ran", () => {
    expect(describeUp({ meta, url: "", state: "created", ms: 250, clone: "clonefile" })).toBe("created app-12345678 from seeded@abc (clonefile) and started it in 0.25 s");
    expect(describeUp({ meta, url: "", state: "started", ms: 110, clone: null })).toBe("started app-12345678 in 0.11 s");
    expect(describeUp({ meta, url: "", state: "running", ms: 3, clone: null })).toBeNull();
  });

  test("status marks the current worktree and deleted ones", () => {
    const row: InstanceStatus = { ...meta, running: true, pid: 1, rssBytes: 18_874_368, diskBytes: 41_943_040, worktreeExists: true, url: "" };
    const gone: InstanceStatus = { ...row, id: "old-1", worktree: "/code/old", running: false, worktreeExists: false };
    const lines = statusTable([row, gone], "app-12345678").split("\n");

    expect(lines[0]).toMatch(/^\s+WORKTREE\s+PORT\s+STATE\s+RAM\s+DISK\s+PG$/u);
    expect(lines[1]).toMatch(/^\* +\/code\/app +55001 +running +18\.0 MB +40\.0 MB +17\.12\.0$/u);
    expect(lines[2]).toContain("/code/old (deleted)");
    expect(statusTable([], null)).toContain("No pgwt servers");
  });

  test("the version matches package.json", () => {
    const manifest = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")));

    expect(VERSION).toBe(manifest.version);
  });
});
