/**
 * Every error code pgwt reports and the exit code it maps to. Codes are stable: scripts and agents branch on them, so
 * a code is never renamed, only added. README.md lists the same table.
 */
export const EXIT_CODES = {
  internal: 1,
  lock_timeout: 1,
  copy_failed: 1,
  unknown_command: 2,
  usage: 2,
  config_invalid: 2,
  confirmation_required: 2,
  platform_unsupported: 3,
  version_unsupported: 3,
  binaries_invalid: 3,
  psql_missing: 3,
  port_taken: 4,
  ports_exhausted: 4,
  initdb_failed: 4,
  start_failed: 4,
  stop_failed: 4,
  download_failed: 5,
  checksum_mismatch: 5,
  unpack_failed: 5,
  template_missing: 6,
  template_version_mismatch: 6,
  template_command_failed: 6,
  major_version_mismatch: 7,
} as const;

/** One of the codes in `EXIT_CODES`. */
export type ErrorCode = keyof typeof EXIT_CODES;

/** An error pgwt expects and explains: its message is for people, its `code` for scripts. */
export class PgwtError extends Error {
  public readonly code: ErrorCode;

  public constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PgwtError";
    this.code = code;
  }
}

/** What `--json` prints for an error. */
export type ErrorJson = { error: string; code: ErrorCode };

function codeOf(cause: unknown) {
  if (cause instanceof PgwtError) return cause.code;

  if (cause instanceof Error && "code" in cause && String(cause.code).startsWith("ERR_PARSE_ARGS")) return "usage";

  return "internal";
}

/** The message, code and exit code for anything a command threw; a mistyped option counts as a usage error. */
export function describeError(cause: unknown) {
  const code: ErrorCode = codeOf(cause);
  const json: ErrorJson = { error: cause instanceof Error ? cause.message : String(cause), code };

  return { json, exitCode: EXIT_CODES[code] };
}
