import type { UpResult } from "./instance.ts";
import type { InstanceStatus } from "./stats.ts";

/** A value `--json` can print. */
export type Json = string | number | boolean | null | undefined | Json[] | { [key: string]: Json };

/** Prints `data` as JSON with `--json`, else `text`, on stdout. */
export function print(json: boolean, data: Json, text: string) {
  process.stdout.write(json ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`);
}

/** A note on stderr, where it never mixes with output a script reads. */
export function log(line: string) {
  process.stderr.write(`pgwt: ${line}\n`);
}

/** Bytes as megabytes with one decimal. */
export function mb(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

/** The stderr note for `up` and `reset`; null when the server was already running. */
export function describeUp(result: UpResult) {
  const origin = result.meta.origin.startsWith("template:") ? `from ${result.meta.origin.slice(9)}` : "from a fresh initdb";

  if (result.state === "running") return null;

  if (result.state === "created") return `created ${result.meta.id} ${origin} (${result.clone ?? "copy"}) and started it in ${seconds(result.ms)}`;

  return `started ${result.meta.id} in ${seconds(result.ms)}`;
}

/** What `--json` prints for `up`, `url` and `reset`. */
export function upJson(result: UpResult) {
  const { meta } = result;

  return { id: meta.id, worktree: meta.worktree, url: result.url, port: meta.port, state: result.state, ms: result.ms, origin: meta.origin, clone: result.clone, version: meta.version };
}

/** `pgwt status` as a table, the current worktree marked with `*`. */
export function statusTable(rows: InstanceStatus[], currentId: string | null) {
  if (rows.length === 0) return "No pgwt servers on this machine yet. Run pgwt up in a worktree.";
  const header = ["", "WORKTREE", "PORT", "STATE", "RAM", "DISK", "PG"];
  const lines = rows.map((row) => [row.id === currentId ? "*" : "", row.worktreeExists ? row.worktree : `${row.worktree} (deleted)`, String(row.port), row.running ? "running" : "stopped", row.running ? mb(row.rssBytes) : "-", mb(row.diskBytes), row.version]);
  const widths = header.map((title, column) => Math.max(title.length, ...lines.map((line) => (line[column] ?? "").length)));

  return [header, ...lines].map((line) => line.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd()).join("\n");
}

/** A single-quoted shell word. */
export function shellQuote(value: string) {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
