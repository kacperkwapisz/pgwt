import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { currentPlatform, LATEST } from "./binaries.ts";
import { createSandbox, type UpJson } from "./cli.test-utils.ts";
import type { Check, DoctorReport } from "./doctor.ts";

const sandbox = createSandbox();

afterAll(() => sandbox.cleanup());

async function doctor(cwd: string, extraEnv: Record<string, string> = {}) {
  const result = await sandbox.run(cwd, ["doctor", "--json"], extraEnv);

  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- SAFETY: the test names the shape pgwt doctor --json prints and asserts on its fields
  return { code: result.code, report: JSON.parse(result.stdout) as DoctorReport };
}

const named = (report: DoctorReport, name: string) => report.checks.filter((check) => check.name === name);
const statuses = (checks: Check[]) => checks.map((check) => check.status);

describe("doctor", () => {
  test("a fresh worktree on a machine with the binaries passes", async () => {
    const repo = sandbox.repo("doctor-fresh");
    const { code, report } = await doctor(repo);

    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    expect(statuses(named(report, "platform"))).toEqual(["ok"]);
    expect(named(report, "binaries")[0]?.message).toContain("matches the pinned one");
    expect(named(report, "instance")[0]?.message).toContain("pgwt up creates one");
  });

  test("data from another major fails with the reset fix and exit 1", async () => {
    const repo = sandbox.repo("doctor-major");

    await sandbox.json(repo, ["up"]);
    await sandbox.run(repo, ["down"]);
    await Bun.write(`${repo}/pgwt.toml`, 'version = "18"\n');
    const { code, report } = await doctor(repo);

    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(named(report, "instance")[0]).toMatchObject({ status: "fail", code: "major_version_mismatch" });
    expect(named(report, "instance")[0]?.fix).toContain("pgwt reset");
  });

  test("a stale postmaster.pid and a port taken by another program are warnings", async () => {
    const repo = sandbox.repo("doctor-stale");
    const { id, port } = await sandbox.json<UpJson>(repo, ["up"]);

    await sandbox.run(repo, ["down"]);
    const gone = Bun.spawnSync(["true"]).pid;

    writeFileSync(path.join(sandbox.env.PGWT_DATA_DIR, "instances", id, "data", "postmaster.pid"), `${gone}\n/data\n0\n${port}\n\n\n\nready\n`);

    const squatter = Bun.listen({
      hostname: "127.0.0.1",
      port,
      socket: {
        data: (socket) => {
          socket.end();
        },
      },
    });

    try {
      const { code, report } = await doctor(repo);
      const instance = named(report, "instance");

      expect(code).toBe(0);
      expect(statuses(instance)).toEqual(["warn", "warn"]);
      expect(instance[0]?.message).toContain(`pid ${gone} isn't running`);
      expect(instance[1]?.message).toContain(`Port ${port} is used by another program`);
    } finally {
      squatter.stop(true);
    }
  });

  test("a running server without an idle watcher is a warning", async () => {
    const repo = sandbox.repo("doctor-watcher");

    await sandbox.json(repo, ["up"]);
    const { report } = await doctor(repo, { PGWT_NO_WATCH: "" });

    expect(named(report, "instance")[0]?.message).toContain("Running on port");
    expect(named(report, "watcher")[0]).toMatchObject({ status: "warn" });
  });

  test("templates that aren't built or whose files changed are warnings", async () => {
    const repo = sandbox.repo("doctor-templates");

    await Bun.write(`${repo}/schema.sql`, "create table a (id int);\n");
    await Bun.write(`${repo}/pgwt.toml`, 'template = "later"\n\n[templates.seeded]\ncommand = "true"\nfiles = ["schema.sql"]\n\n[templates.later]\ncommand = "true"\n');
    await sandbox.json(repo, ["template", "build", "seeded"]);
    await Bun.write(`${repo}/schema.sql`, "create table b (id int);\n");
    const { code, report } = await doctor(repo);
    const templates = named(report, "template");

    expect(code).toBe(0);
    expect(templates.find((check) => check.message.includes("seeded"))).toMatchObject({ status: "warn", fix: "pgwt template build seeded" });
    expect(templates.find((check) => check.message.includes("later"))).toMatchObject({ status: "warn", code: "template_missing" });
  });

  test("cached binaries that don't match their pinned checksum fail; missing ones are a warning", async () => {
    const repo = sandbox.repo("doctor-binaries");
    const version = LATEST.get("17") ?? "";
    const cache = path.join(sandbox.root, "doctor-cache");
    const missing = await doctor(repo, { PGWT_CACHE_DIR: cache });

    expect(named(missing.report, "binaries")[0]).toMatchObject({ status: "warn", fix: `pgwt install ${version}` });
    const dir = path.join(cache, version, currentPlatform());

    mkdirSync(path.join(dir, "bin"), { recursive: true });
    writeFileSync(path.join(dir, "bin", "postgres"), `#!/bin/sh\necho "postgres (PostgreSQL) ${version}"\n`);
    chmodSync(path.join(dir, "bin", "postgres"), 0o755);
    writeFileSync(path.join(dir, ".pgwt-sha256"), `${"0".repeat(64)}\n`);
    const tampered = await doctor(repo, { PGWT_CACHE_DIR: cache });

    expect(tampered.code).toBe(1);
    expect(named(tampered.report, "binaries")[0]).toMatchObject({ status: "fail", code: "checksum_mismatch" });
  });

  test("an invalid config fails, and the other checks still run", async () => {
    const repo = sandbox.repo("doctor-config");

    await Bun.write(`${repo}/pgwt.toml`, 'idle_timeout = "soon"\n');
    const { code, report } = await doctor(repo);

    expect(code).toBe(1);
    expect(named(report, "config")[0]).toMatchObject({ status: "fail", code: "config_invalid" });
    expect(statuses(named(report, "data_dir"))).toEqual(["ok"]);
  });
});
