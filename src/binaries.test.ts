import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { currentPlatform, ensureBinaries, jarUrl, LATEST, PINNED, PLATFORMS, resolveVersion } from "./binaries.ts";
import { treeHash } from "./verify.ts";
import { makeZip } from "./zip.test-utils.ts";

const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pgwt-binaries-")));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fakeBundle(version: string) {
  const dir = path.join(scratch, `bundle-${version}`);

  mkdirSync(path.join(dir, "bin"), { recursive: true });

  for (const tool of ["initdb", "pg_ctl", "postgres"]) {
    writeFileSync(path.join(dir, "bin", tool), `#!/bin/sh\necho "${tool} (PostgreSQL) ${version}"\n`);
    chmodSync(path.join(dir, "bin", tool), 0o755);
  }

  const archive = path.join(scratch, `bundle-${version}.txz`);

  spawnSync("tar", ["-cJf", archive, "-C", dir, "bin"]);

  return { dir, jar: makeZip({ "META-INF/MANIFEST.MF": new Uint8Array(), "postgres-fake.txz": new Uint8Array(readFileSync(archive)) }) };
}

function serve(files: Map<string, Uint8Array | string>) {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
    const body = files.get(new URL(request.url).pathname);

    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  } });

  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

describe("versions", () => {
  test("every major pgwt resolves to is pinned for every platform", () => {
    for (const full of LATEST.values()) {
      expect([...(PINNED.get(full)?.keys() ?? [])].toSorted()).toEqual([...PLATFORMS].toSorted());
    }
  });

  test("a major resolves to its pinned version; a full version stays; anything else is refused", () => {
    expect(resolveVersion("17")).toBe(LATEST.get("17") ?? "");
    expect(resolveVersion("19.0.0")).toBe("19.0.0");
    expect(() => resolveVersion("12")).toThrow("pins Postgres 17 and 18");
  });

  test("jars come from Maven Central's zonky artifacts", () => {
    expect(jarUrl("17.12.0", "linux-arm64", {})).toBe("https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-linux-arm64v8/17.12.0/embedded-postgres-binaries-linux-arm64v8-17.12.0.jar");
  });
});

describe("downloads", () => {
  test("an unpinned version is checked against the published SHA-256, unpacked once, then reused", async () => {
    const { jar } = fakeBundle("99.1");
    const artifactPath = new URL(jarUrl("99.1.0", currentPlatform(), { PGWT_MAVEN_URL: "http://x" })).pathname;
    const sha = createHash("sha256").update(jar).digest("hex");
    const server = serve(new Map<string, Uint8Array | string>([[artifactPath, jar], [`${artifactPath}.sha256`, sha]]));
    const env = { PGWT_MAVEN_URL: server.url, PGWT_CACHE_DIR: path.join(scratch, "cache-ok") };
    const notes: string[] = [];

    try {
      const binaries = await ensureBinaries("99.1.0", env, (line) => notes.push(line));

      expect(binaries).toMatchObject({ version: "99.1.0", source: "download" });
      expect(existsSync(path.join(binaries.bin, "postgres"))).toBe(true);
      expect(readFileSync(path.join(binaries.bin, "..", ".pgwt-sha256"), "utf8").trim()).toBe(sha);
      expect(notes.join("\n")).toContain("isn't pinned");
    } finally {
      await server.stop();
    }

    const cached = await ensureBinaries("99.1.0", env, (line) => notes.push(line));

    expect(cached.version).toBe("99.1.0");
  });

  test("a download that doesn't match its checksum installs nothing", async () => {
    const { jar } = fakeBundle("99.2");
    const artifactPath = new URL(jarUrl("99.2.0", currentPlatform(), { PGWT_MAVEN_URL: "http://x" })).pathname;
    const server = serve(new Map<string, Uint8Array | string>([[artifactPath, jar], [`${artifactPath}.sha256`, "0".repeat(64)]]));
    const cache = path.join(scratch, "cache-bad");

    try {
      await expect(ensureBinaries("99.2.0", { PGWT_MAVEN_URL: server.url, PGWT_CACHE_DIR: cache }, (line) => line)).rejects.toThrow("doesn't match its checksum");
    } finally {
      await server.stop();
    }

    expect(existsSync(path.join(cache, "99.2.0", currentPlatform(), "bin"))).toBe(false);
  });

  test("a cached build is checked again before every use: a swapped postgres is refused, even with the cache's own record rewritten, and a read-only cache is fine", async () => {
    const { jar } = fakeBundle("99.3");
    const artifactPath = new URL(jarUrl("99.3.0", currentPlatform(), { PGWT_MAVEN_URL: "http://x" })).pathname;
    const server = serve(new Map<string, Uint8Array | string>([[artifactPath, jar], [`${artifactPath}.sha256`, createHash("sha256").update(jar).digest("hex")]]));
    const cache = path.join(scratch, "cache-checked");

    try {
      await ensureBinaries("99.3.0", { PGWT_MAVEN_URL: server.url, PGWT_CACHE_DIR: cache, PGWT_DATA_DIR: path.join(scratch, "data-installer") }, (line) => line);
    } finally {
      await server.stop();
    }

    const target = path.join(cache, "99.3.0", currentPlatform());

    spawnSync("chmod", ["-R", "a-w", target]);

    try {
      const reader = await ensureBinaries("99.3.0", { PGWT_CACHE_DIR: cache, PGWT_DATA_DIR: path.join(scratch, "data-reader") }, (line) => line);

      expect(reader.version).toBe("99.3.0");
    } finally {
      spawnSync("chmod", ["-R", "u+w", target]);
    }

    writeFileSync(path.join(target, "bin", "postgres"), "#!/bin/sh\necho planted\n");
    await expect(ensureBinaries("99.3.0", { PGWT_CACHE_DIR: cache, PGWT_DATA_DIR: path.join(scratch, "data-reader") }, (line) => line)).rejects.toThrow("changed since it was installed");
    writeFileSync(path.join(target, ".pgwt-tree"), `${treeHash(target)}\n`);
    await expect(ensureBinaries("99.3.0", { PGWT_CACHE_DIR: cache, PGWT_DATA_DIR: path.join(scratch, "data-installer") }, (line) => line)).rejects.toThrow("changed since it was installed");
  });

  test("PGWT_PG_BIN needs PGWT_PG_BIN_UNCHECKED=1, then uses your own binaries, reads their version and says they're unchecked", async () => {
    const { dir } = fakeBundle("16.4");
    const lines: string[] = [];

    await expect(ensureBinaries("17", { PGWT_PG_BIN: path.join(dir, "bin") }, (line) => lines.push(line))).rejects.toThrow("set PGWT_PG_BIN_UNCHECKED=1 as well");
    const binaries = await ensureBinaries("17", { PGWT_PG_BIN: path.join(dir, "bin"), PGWT_PG_BIN_UNCHECKED: "1" }, (line) => lines.push(line));

    expect(binaries).toEqual({ bin: path.join(dir, "bin"), version: "16.4", source: "PGWT_PG_BIN" });
    expect(lines).toEqual([`Using unchecked Postgres binaries from PGWT_PG_BIN (${path.join(dir, "bin")}): pgwt checks only its own downloads`]);
  });
});
