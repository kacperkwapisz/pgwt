import { describe, expect, test } from "bun:test";
import { createServer } from "node:net";

import { allocatePort, candidatePorts, ephemeralPort, isPortFree, PORT_RANGE, preferredPort } from "./ports.ts";

const listenOn = (port: number) => {
  const server = createServer();
  const { promise, resolve } = Promise.withResolvers<() => Promise<null>>();

  server.listen({ host: "127.0.0.1", port }, () =>
    resolve(() => {
      const closed = Promise.withResolvers<null>();

      server.close(() => closed.resolve(null));

      return closed.promise;
    }),
  );

  return promise;
};

describe("ports", () => {
  test("a worktree's preferred port is stable and inside the range", () => {
    const port = preferredPort("app-1234abcd");

    expect(port).toBe(preferredPort("app-1234abcd"));
    expect(port).toBeGreaterThanOrEqual(PORT_RANGE.first);
    expect(port).toBeLessThan(PORT_RANGE.first + PORT_RANGE.size);
  });

  test("candidates start at the preferred port and cover the range once", () => {
    const candidates = candidatePorts("app-1234abcd");

    expect(candidates[0]).toBe(preferredPort("app-1234abcd"));
    expect(new Set(candidates).size).toBe(PORT_RANGE.size);
  });

  test("allocation skips ports other instances recorded", async () => {
    const id = "skip-recorded";
    const [first, second] = candidatePorts(id);
    const port = await allocatePort(id, new Set([first ?? 0]));

    expect(port).not.toBe(first);
    expect(port === second || !(await isPortFree(second ?? 0))).toBe(true);
  });

  test("allocation skips a port another program listens on", async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `busy-${index}`);
    const free = await Promise.all(ids.map((candidate) => isPortFree(preferredPort(candidate))));
    const id = ids[free.indexOf(true)] ?? "busy-0";
    const busy = preferredPort(id);
    const close = await listenOn(busy);

    try {
      expect(await isPortFree(busy)).toBe(false);
      expect(await allocatePort(id, new Set())).not.toBe(busy);
    } finally {
      await close();
    }

    expect(await isPortFree(busy)).toBe(true);
  });

  test("the kernel hands out an ephemeral port that is free", async () => {
    expect(await isPortFree(await ephemeralPort())).toBe(true);
  });

});
