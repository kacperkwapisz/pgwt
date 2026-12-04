import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PgwtError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { cacheRoot, type Env } from "./paths.ts";
import { fingerprint, treeHash, treeRecord, verifyBuild, writeStamp } from "./verify.ts";
import { readZipEntry } from "./zip.ts";

/** Platforms pgwt has Postgres builds for, as `<os>-<arch>`. */
export const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"] as const;

/** One of `PLATFORMS`. */
export type Platform = (typeof PLATFORMS)[number];

const MAVEN_ARCH = new Map<Platform, string>([
  ["darwin-arm64", "darwin-arm64v8"],
  ["darwin-x64", "darwin-amd64"],
  ["linux-x64", "linux-amd64"],
  ["linux-arm64", "linux-arm64v8"],
]);

/**
 * SHA-256 of each `embedded-postgres-binaries` jar pgwt ships with, checked against Maven Central's own `.sha256`
 * files when they were added. A download that doesn't match is refused.
 */
export const PINNED = new Map<string, Map<Platform, string>>([
  [
    "17.12.0",
    new Map<Platform, string>([
      ["darwin-arm64", "31fcf0b329fa909e050c1bc615bdb0fd6180add1043c2612f5acd5a086449c0b"],
      ["darwin-x64", "aa639f96ffc1358a6191364835d93a8739289cee01d95ff1eab54ffe365625a8"],
      ["linux-x64", "7a8951dc117490f2d4161600836c8b1055306aff86e0a472aad55457651e5cbd"],
      ["linux-arm64", "b1b880df7027b711852b6fb64d8ceb4d149e1d02bc5fc7665b6af881c64d0fdc"],
    ]),
  ],
  [
    "18.7.0",
    new Map<Platform, string>([
      ["darwin-arm64", "42b3812af4fd991ba3b06378590069b082a5912c77ee35b54b25800fcfc52af1"],
      ["darwin-x64", "b30057b89dcf6d9c45b22d1f9acddd1a0c8999193d00e7fad8058b6863c6620b"],
      ["linux-x64", "10a1954a80519c634b59a9c452c3a4c5ea24c409fa0a65ba28b76f36157edecc"],
      ["linux-arm64", "762b7e43792918748e1e19c027f3ea2b294e8574c58a110faeef0e239affac0f"],
    ]),
  ],
]);

/**
 * The `treeHash` of each pinned jar once unpacked: what pgwt checks the cached build against before every start
 * (`verifyBuild`). `bun tools/tree-hashes.ts` prints these from the jars in `PINNED`.
 */
export const PINNED_TREES = new Map<string, Map<Platform, string>>([
  [
    "17.12.0",
    new Map<Platform, string>([
      ["darwin-arm64", "a32a2e6c598e94c596644eb1938e7002e3afbf95b95a1b5a3db9c8098655c549"],
      ["darwin-x64", "a32a2e6c598e94c596644eb1938e7002e3afbf95b95a1b5a3db9c8098655c549"],
      ["linux-x64", "56e14bf9ba9e3c577ba02a867daf1c2627ff84265f840f5fca91a566da35d6ea"],
      ["linux-arm64", "5b4fafa36f7919c0e634bed8de1f61294f077998a44743f8fc571faa901a3cf0"],
    ]),
  ],
  [
    "18.7.0",
    new Map<Platform, string>([
      ["darwin-arm64", "8cbe0e79d6d07780eb18bbb7c6dbc53198fa0029ac1b9318bab396504eb93235"],
      ["darwin-x64", "8cbe0e79d6d07780eb18bbb7c6dbc53198fa0029ac1b9318bab396504eb93235"],
      ["linux-x64", "8e4cfb13ce8e9d18dd2def091e11403bb4182cfdc974c234d98902ddba940665"],
      ["linux-arm64", "48b4c232944401d91a408784f06ae7fd700d3bbf7f669b96a909bc65fe35b9d8"],
    ]),
  ],
]);

/** The full version a major version resolves to. */
export const LATEST = new Map([
  ["17", "17.12.0"],
  ["18", "18.7.0"],
]);

/** This machine's platform, or an error naming the ones pgwt supports. */
export function currentPlatform() {
  const name = `${process.platform}-${process.arch}`;
  const platform = PLATFORMS.find((candidate) => candidate === name);

  if (!platform) throw new PgwtError("platform_unsupported", `pgwt has no Postgres build for ${name}; it supports ${PLATFORMS.join(", ")}. Set PGWT_PG_BIN to a folder with initdb, pg_ctl and postgres to use your own.`);

  return platform;
}

/** `17` → `17.12.0`; a full version stays as it is. */
export function resolveVersion(spec: string) {
  if (/^\d+\.\d+\.\d+$/u.test(spec)) return spec;
  const full = LATEST.get(spec);

  if (!full) throw new PgwtError("version_unsupported", `pgwt pins Postgres ${[...LATEST.keys()].join(" and ")}; for another major, set version to a full one like 19.0.0 (checked against Maven Central's checksum)`);

  return full;
}

/** The Maven Central URL of the zonky jar for a version and platform. */
export function jarUrl(version: string, platform: Platform, env: Env) {
  const artifact = `embedded-postgres-binaries-${MAVEN_ARCH.get(platform) ?? platform}`;
  const base = env.PGWT_MAVEN_URL ?? "https://repo1.maven.org/maven2";

  return `${base}/io/zonky/test/postgres/${artifact}/${version}/${artifact}-${version}.jar`;
}

/** Where a downloaded Postgres version is cached: `<cache root>/<version>/<platform>`, with `bin`, `lib` and `share`. */
export function binariesDir(version: string, platform: Platform, env: Env) {
  return path.join(cacheRoot(env), version, platform);
}

/** Postgres server binaries: the folder holding `initdb`, `pg_ctl` and `postgres`, and their version. */
export type Binaries = { bin: string; version: string; source: "download" | "PGWT_PG_BIN" };

/** The version `postgres --version` reports in `bin`. */
export function postgresVersion(bin: string) {
  const run = spawnSync(path.join(bin, "postgres"), ["--version"], { encoding: "utf8" });
  const match = /\(PostgreSQL\)\s+(?<version>\d+(?:\.\d+)*)/u.exec(run.stdout);

  if (run.status !== 0 || !match?.groups?.version) throw new PgwtError("binaries_invalid", `${path.join(bin, "postgres")} --version failed: ${run.stderr.trim() || run.stdout.trim()}`);

  return match.groups.version;
}

/** The major version of a Postgres version string (`17.12.0` → 17, `9.6.24` → 9). */
export function majorOf(version: string) {
  return Number(version.split(".")[0]);
}

/** One build to download and unpack into `target`; `tree` is the `treeHash` it must unpack to, when pinned. */
export type DownloadJob = { version: string; platform: Platform; target: string; env: Env; log: (line: string) => void; tree: string | undefined };

async function expectedChecksum(job: DownloadJob, url: string) {
  const { version, platform, log } = job;
  const pinned = PINNED.get(version)?.get(platform);

  if (pinned) return pinned;
  log(`Postgres ${version} isn't pinned in this pgwt; checking it against Maven Central's published SHA-256 instead`);
  const response = await fetch(`${url}.sha256`);

  if (!response.ok) throw new PgwtError("download_failed", `No Postgres ${version} build for ${platform} on Maven Central (${response.status} for ${url}.sha256)`);

  return (await response.text()).trim().split(/\s+/u)[0] ?? "";
}

/**
 * Downloads a build, checks the jar's SHA-256, unpacks it, checks the unpacked tree against `job.tree` when given,
 * records both hashes (`.pgwt-sha256`, `.pgwt-tree`) and moves it into `target`. Answers the tree's hash.
 */
export async function download(job: DownloadJob) {
  const { version, platform, target, env, log } = job;
  const url = jarUrl(version, platform, env);
  const expected = await expectedChecksum(job, url);

  log(`Downloading Postgres ${version} for ${platform} from Maven Central (once per version)`);
  const response = await fetch(url);

  if (!response.ok) throw new PgwtError("download_failed", `Couldn't download ${url}: ${response.status} ${response.statusText}`);
  const jar = new Uint8Array(await response.arrayBuffer());
  const actual = createHash("sha256").update(jar).digest("hex");

  if (actual !== expected) throw new PgwtError("checksum_mismatch", `The download of Postgres ${version} for ${platform} doesn't match its checksum (expected ${expected}, got ${actual}); nothing was installed`);
  const staging = `${target}.partial-${process.pid}`;
  const archive = `${staging}.txz`;

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  writeFileSync(archive, readZipEntry(jar, ".txz"));

  try {
    const untar = spawnSync("tar", ["-xJf", archive, "-C", staging], { encoding: "utf8" });

    if (untar.status !== 0) throw new PgwtError("unpack_failed", `Couldn't unpack Postgres: tar needs xz (apt install xz-utils, dnf install xz). ${untar.stderr.trim()}`);
    rmSync(archive, { force: true });
    const tree = treeHash(staging);

    if (job.tree && tree !== job.tree) throw new PgwtError("checksum_mismatch", `Postgres ${version} for ${platform} unpacked to files that don't match the pinned tree (expected ${job.tree}, got ${tree}); nothing was installed`);
    writeFileSync(path.join(staging, ".pgwt-sha256"), `${actual}\n`);
    writeFileSync(path.join(staging, ".pgwt-tree"), `${tree}\n`);
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
    writeStamp(env, `${version}-${platform}`, { tree, fingerprint: fingerprint(target) });
    mkdirSync(path.dirname(treeRecord(env, `${version}-${platform}`)), { recursive: true });
    writeFileSync(treeRecord(env, `${version}-${platform}`), `${tree}\n`);

    return tree;
  } finally {
    rmSync(archive, { force: true });
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Which cached build to check, and where to say how. */
export type BuildCheck = { version: string; platform: Platform; env: Env; log: (line: string) => void };

function expectedTree({ version, platform, target, env, log }: BuildCheck & { target: string }) {
  const pinned = PINNED_TREES.get(version)?.get(platform);

  if (pinned) return pinned;
  const own = treeRecord(env, `${version}-${platform}`);

  if (existsSync(own)) return readFileSync(own, "utf8").trim();
  const recorded = path.join(target, ".pgwt-tree");

  if (!existsSync(recorded)) throw new PgwtError("binaries_invalid", `The cached Postgres ${version} in ${target} has no record of its files, so pgwt can't check it; delete that folder and run pgwt install ${version} again`);
  log(`Postgres ${version} isn't pinned and wasn't unpacked with this data folder, so pgwt checks it against the cache's own record, which anyone who can write the cache can change`);

  return readFileSync(recorded, "utf8").trim();
}

/**
 * Checks the cached build of `version` against its pinned tree before anything runs it (`verifyBuild`). An unpinned
 * version is checked against the tree this data folder noted when it unpacked it, else, with a note in the log,
 * against the `.pgwt-tree` in the cache, which only says what was unpacked.
 */
export function verifyCached(check: BuildCheck) {
  const { version, platform, env } = check;
  const target = binariesDir(version, platform, env);

  return verifyBuild({ root: target, build: `${version}-${platform}`, tree: expectedTree({ ...check, target }), env, label: `Postgres ${version}` });
}

/**
 * Postgres binaries for `spec` (a major or full version): `PGWT_PG_BIN` when set together with
 * `PGWT_PG_BIN_UNCHECKED=1` (nothing checks those, and pgwt says so every time), else the cached download in
 * `~/.cache/pgwt/<version>/<platform>`, downloaded and checked on first use and checked again before every use
 * (`verifyBuild`: against `PINNED_TREES`, or for a version pgwt doesn't pin, against the tree recorded at install).
 */
export async function ensureBinaries(spec: string, env: Env, log: (line: string) => void) {
  if (env.PGWT_PG_BIN) {
    const bin = path.resolve(env.PGWT_PG_BIN);

    if (env.PGWT_PG_BIN_UNCHECKED !== "1") throw new PgwtError("binaries_invalid", `PGWT_PG_BIN is ${bin}, which pgwt can't check against a pinned build. If you trust it, set PGWT_PG_BIN_UNCHECKED=1 as well; otherwise unset PGWT_PG_BIN to use pgwt's checked builds`);
    log(`Using unchecked Postgres binaries from PGWT_PG_BIN (${bin}): pgwt checks only its own downloads`);

    for (const tool of ["initdb", "pg_ctl", "postgres"]) {
      if (!existsSync(path.join(bin, tool))) throw new PgwtError("binaries_invalid", `PGWT_PG_BIN is ${bin}, which has no ${tool}`);
    }

    return { bin, version: postgresVersion(bin), source: "PGWT_PG_BIN" } satisfies Binaries;
  }

  const version = resolveVersion(spec);
  const platform = currentPlatform();
  const target = binariesDir(version, platform, env);
  const complete = () => existsSync(path.join(target, ".pgwt-sha256"));

  if (!complete()) {
    await withLock(`${target}.lock`, async () => {
      if (!complete()) await download({ version, platform, target, env, log, tree: PINNED_TREES.get(version)?.get(platform) });
    }, { timeoutMs: 600_000, onWait: () => log(`Waiting for another pgwt to finish downloading Postgres ${version}`) });
  }

  verifyCached({ version, platform, env, log });

  const bin = path.join(target, "bin");

  return { bin, version, source: "download" } satisfies Binaries;
}

/** Runs each binary once with `--version`, so the first real start doesn't pay for the OS scanning new binaries. */
export function warmUp(binaries: Binaries) {
  for (const tool of ["initdb", "pg_ctl"]) spawnSync(path.join(binaries.bin, tool), ["--version"]);

  return postgresVersion(binaries.bin);
}

/** The SHA-256 recorded when a cached download was installed, or null. */
export function installedChecksum(version: string, env: Env) {
  const file = path.join(binariesDir(version, currentPlatform(), env), ".pgwt-sha256");

  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
}
