import { afterAll, describe, expect, test } from "bun:test";
import { closeSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { holdLock, isLocked, withLock } from "./lock.ts";

const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pgwt-lock-")));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("locks", () => {
  test("withLock runs one holder at a time and waits for the other", async () => {
    const file = path.join(scratch, "serial.lock");
    const order: string[] = [];
    const first = Promise.withResolvers<null>();
    let waited = false;

    const a = withLock(file, async () => {
      order.push("a start");
      await first.promise;
      order.push("a end");
    });

    const b = withLock(file, () => order.push("b"), { onWait: () => {
      waited = true;
      first.resolve(null);
    } });

    await Promise.all([a, b]);
    expect(waited).toBe(true);
    expect(order).toEqual(["a start", "a end", "b"]);
  });

  test("a held lock is seen from another process, and released when that process exits", async () => {
    const file = path.join(scratch, "process.lock");
    const holder = Bun.spawn([process.execPath, "-e", `const { holdLock } = await import(${JSON.stringify(path.join(import.meta.dirname, "lock.ts"))}); holdLock(${JSON.stringify(file)}); console.log("held"); await Bun.stdin.text();`], { stdin: "pipe", stdout: "pipe" });
    const reader = holder.stdout.getReader();

    expect(new TextDecoder().decode((await reader.read()).value)).toContain("held");
    expect(isLocked(file)).toBe(true);
    expect(holdLock(file)).toBeNull();
    await holder.stdin.end();
    await holder.exited;
    expect(isLocked(file)).toBe(false);
  });

  test("withLock gives up after its timeout", async () => {
    const file = path.join(scratch, "timeout.lock");
    const fd = holdLock(file);

    try {
      await expect(withLock(file, () => "never", { timeoutMs: 50 })).rejects.toThrow("Another pgwt is still holding");
    } finally {
      if (fd !== null) closeSync(fd);
    }
  });
});
