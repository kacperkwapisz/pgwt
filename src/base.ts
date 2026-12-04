import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Binaries } from "./binaries.ts";
import type { Context } from "./context.ts";
import { withLock } from "./lock.ts";
import { dataRoot, shortHash } from "./paths.ts";
import { initdb, randomPassword } from "./server.ts";

/**
 * A freshly initialised data folder for this Postgres version, user and locale, made once with `initdb` (in the data
 * folder, which is this user's, not the cache, which only holds verified binaries and may be shared or read-only) and
 * cloned for every new server. Cloning takes about 0.1 s where `initdb` takes 1–2 s, and far longer on a busy disk. Its
 * password is random and forgotten: every server made from it gets its own (`setPassword`).
 */
export async function ensureBase(context: Context, binaries: Binaries) {
  const { user, locale } = context.config;
  const key = shortHash(JSON.stringify({ bin: binaries.bin, version: binaries.version, user, locale }), 12);
  const dir = path.join(dataRoot(context.env), "base", `${binaries.version}-${key}`);
  const dataDir = path.join(dir, "data");
  const marker = path.join(dir, "complete");

  if (existsSync(marker)) return dataDir;

  await withLock(`${dir}.lock`, () => {
    if (existsSync(marker)) return;
    const staging = `${dir}.staging-${process.pid}`;

    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });

    try {
      initdb({ bin: binaries.bin, dataDir: path.join(staging, "data"), user, password: randomPassword(), locale, env: context.env });
      writeFileSync(path.join(staging, "complete"), `${new Date().toISOString()}\n`);
      rmSync(dir, { recursive: true, force: true });
      renameSync(staging, dir);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }, { onWait: () => context.log(`Waiting for another pgwt to finish initdb for Postgres ${binaries.version}`) });

  return dataDir;
}
