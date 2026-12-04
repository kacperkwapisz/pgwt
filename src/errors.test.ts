import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { currentPlatform, jarUrl } from "./binaries.ts";
import { createSandbox } from "./cli.test-utils.ts";
import { describeError, EXIT_CODES, PgwtError } from "./errors.ts";

const sandbox = createSandbox();

afterAll(() => sandbox.cleanup());

type ErrorJson = { error: string; code: string };

function parseError(stdout: string) {
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- SAFETY: the test names the shape pgwt --json prints for an error and asserts on its fields
  return JSON.parse(stdout) as ErrorJson;
}

describe("error codes", () => {
  test("a PgwtError keeps its code and maps to its exit code", () => {
    expect(describeError(new PgwtError("checksum_mismatch", "bad"))).toEqual({ json: { error: "bad", code: "checksum_mismatch" }, exitCode: 5 });
    expect(describeError(new PgwtError("major_version_mismatch", "reset"))).toEqual({ json: { error: "reset", code: "major_version_mismatch" }, exitCode: 7 });
  });

  test("an error pgwt didn't expect is internal, exit 1", () => {
    expect(describeError(new Error("boom"))).toEqual({ json: { error: "boom", code: "internal" }, exitCode: 1 });
    expect(describeError("text")).toEqual({ json: { error: "text", code: "internal" }, exitCode: 1 });
  });

  test("a mistyped option is a usage error, exit 2", () => {
    const usage = (() => {
      try {
        parseArgs({ args: ["--nope"], options: {} });

        return null;
      } catch (cause) {
        return describeError(cause);
      }
    })();

    expect(usage).toMatchObject({ json: { code: "usage" }, exitCode: 2 });
  });

  test("README's exit code table lists every code under its exit code", () => {
    const readme = readFileSync(path.join(import.meta.dirname, "..", "README.md"), "utf8");
    const rows = [...readme.matchAll(/^\| (?<exit>\d) \| (?<codes>[^|]+) \|/gmu)];
    const documented = Object.fromEntries(rows.flatMap((row) => [...(row.groups?.codes ?? "").matchAll(/`(?<code>[a-z_]+)`/gu)].map((match) => [match.groups?.code ?? "", Number(row.groups?.exit)])));

    expect(documented).toEqual({ ...EXIT_CODES });
  });
});

describe("error codes from real runs", () => {
  test("an unknown command exits 2 with code unknown_command", async () => {
    const result = await sandbox.run(sandbox.root, ["frobnicate", "--json"]);

    expect(result.code).toBe(2);
    expect(parseError(result.stdout)).toEqual({ error: "Unknown command frobnicate. Run pgwt --help for the list.", code: "unknown_command" });
  });

  test("a download whose checksum doesn't match exits 5 with code checksum_mismatch", async () => {
    const artifact = new URL(jarUrl("99.3.0", currentPlatform(), { PGWT_MAVEN_URL: "http://x" })).pathname;
    const files = new Map([[artifact, "not the jar you pinned"], [`${artifact}.sha256`, "0".repeat(64)]]);
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => new Response(files.get(new URL(request.url).pathname) ?? "not found", { status: files.has(new URL(request.url).pathname) ? 200 : 404 }) });

    try {
      const result = await sandbox.run(sandbox.root, ["install", "99.3.0", "--json"], { PGWT_MAVEN_URL: `http://127.0.0.1:${server.port}`, PGWT_CACHE_DIR: path.join(sandbox.root, "cache") });

      expect(result.code).toBe(5);
      expect(parseError(result.stdout).code).toBe("checksum_mismatch");
    } finally {
      await server.stop(true);
    }
  });

});
