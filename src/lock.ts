import { closeSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";

import { PgwtError } from "./errors.ts";
import { tryLock, unlock } from "./native.ts";

const POLL_MS = 20;

/** Options for `withLock`. */
export type LockOptions = {
  timeoutMs?: number;
  onWait?: () => void;
};

/**
 * Runs `work` while holding an exclusive `flock` on `file`, waiting up to `timeoutMs` for another process to let go.
 * The kernel drops the lock when the process exits, so a crash never leaves a stale lock behind.
 */
export async function withLock<T>(file: string, work: () => Promise<T> | T, options: LockOptions = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, "a");
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  let told = false;

  try {
    while (!tryLock(fd)) {
      if (Date.now() > deadline) throw new PgwtError("lock_timeout", `Another pgwt is still holding ${file}; try again, or look for a stuck pgwt process`);

      if (!told) {
        options.onWait?.();
        told = true;
      }

      await Bun.sleep(POLL_MS);
    }

    try {
      return await work();
    } finally {
      unlock(fd);
    }
  } finally {
    closeSync(fd);
  }
}

/** Takes `file`'s lock if nobody holds it and keeps it until the process exits; null when someone else holds it. */
export function holdLock(file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, "a");

  if (tryLock(fd)) return fd;
  closeSync(fd);

  return null;
}

/** True when some process holds `file`'s lock right now. */
export function isLocked(file: string) {
  const fd = holdLock(file);

  if (fd === null) return true;
  unlock(fd);
  closeSync(fd);

  return false;
}
