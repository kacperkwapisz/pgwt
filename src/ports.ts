import { createServer } from "node:net";

import { z } from "zod";

import { PgwtError } from "./errors.ts";
import { shortHash } from "./paths.ts";

/** Ports pgwt hands out: 55000–58999, away from 5432 and the usual dev-server ports. */
export const PORT_RANGE = { first: 55_000, size: 4000 };

/** The port a worktree id hashes to; the first one `allocatePort` tries. */
export function preferredPort(id: string) {
  return PORT_RANGE.first + (Number.parseInt(shortHash(id, 8), 16) % PORT_RANGE.size);
}

/** Every port in the range, starting at the id's preferred port and wrapping around. */
export function candidatePorts(id: string) {
  const start = preferredPort(id) - PORT_RANGE.first;

  return Array.from({ length: PORT_RANGE.size }, (_, offset) => PORT_RANGE.first + ((start + offset) % PORT_RANGE.size));
}

/** True when nothing listens on 127.0.0.1:`port`. */
export function isPortFree(port: number) {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const server = createServer();

  server.once("error", () => resolve(false));
  server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(() => resolve(true)));

  return promise;
}

/**
 * The worktree's port: the first candidate that no other pgwt instance has recorded (`taken`) and that is free on
 * 127.0.0.1, so two worktrees never share a port even while one of them is stopped.
 */
export async function allocatePort(id: string, taken: ReadonlySet<number>) {
  for (const port of candidatePorts(id)) {
    if (!taken.has(port) && (await isPortFree(port))) return port;
  }

  throw new PgwtError("ports_exhausted", `Every port from ${PORT_RANGE.first} to ${PORT_RANGE.first + PORT_RANGE.size - 1} is in use; remove old instances with pgwt gc`);
}

/** A port the kernel picks as free right now, for short-lived servers such as template builds. */
export function ephemeralPort() {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const server = createServer();

  server.once("error", reject);
  server.listen({ host: "127.0.0.1", port: 0 }, () => {
    const { port } = z.object({ port: z.number() }).parse(server.address());

    server.close(() => resolve(port));
  });

  return promise;
}
