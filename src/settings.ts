/**
 * The Postgres settings a `pgwt.toml` may set: memory, connections, timeouts, time zone and locale formatting, logging
 * verbosity, the planner, write-ahead log sizing and the GUCs of the extensions in `SAFE_PRELOAD`. Nothing here runs a
 * command, opens a listener, loads a library outside `SAFE_PRELOAD` or names a file. `src/README.md` › Settings says why.
 */
export const ALLOWED_SETTINGS = new Set([
  "max_connections",
  "superuser_reserved_connections",
  "reserved_connections",
  "shared_buffers",
  "work_mem",
  "maintenance_work_mem",
  "autovacuum_work_mem",
  "logical_decoding_work_mem",
  "temp_buffers",
  "hash_mem_multiplier",
  "effective_cache_size",
  "huge_pages",
  "max_locks_per_transaction",
  "max_pred_locks_per_transaction",
  "max_prepared_transactions",
  "max_worker_processes",
  "max_parallel_workers",
  "max_parallel_workers_per_gather",
  "max_parallel_maintenance_workers",
  "statement_timeout",
  "lock_timeout",
  "idle_in_transaction_session_timeout",
  "idle_session_timeout",
  "transaction_timeout",
  "deadlock_timeout",
  "timezone",
  "log_timezone",
  "datestyle",
  "intervalstyle",
  "extra_float_digits",
  "client_encoding",
  "lc_messages",
  "lc_monetary",
  "lc_numeric",
  "lc_time",
  "default_text_search_config",
  "default_transaction_isolation",
  "default_transaction_read_only",
  "standard_conforming_strings",
  "bytea_output",
  "client_min_messages",
  "log_min_messages",
  "log_min_error_statement",
  "log_min_duration_statement",
  "log_min_duration_sample",
  "log_statement_sample_rate",
  "log_statement",
  "log_duration",
  "log_connections",
  "log_disconnections",
  "log_lock_waits",
  "log_temp_files",
  "log_checkpoints",
  "log_autovacuum_min_duration",
  "log_error_verbosity",
  "log_line_prefix",
  "log_parameter_max_length",
  "log_parameter_max_length_on_error",
  "track_activities",
  "track_counts",
  "track_io_timing",
  "track_functions",
  "track_activity_query_size",
  "compute_query_id",
  "fsync",
  "synchronous_commit",
  "full_page_writes",
  "wal_level",
  "wal_buffers",
  "max_wal_size",
  "min_wal_size",
  "max_wal_senders",
  "max_replication_slots",
  "checkpoint_timeout",
  "checkpoint_completion_target",
  "autovacuum",
  "autovacuum_naptime",
  "autovacuum_max_workers",
  "autovacuum_vacuum_scale_factor",
  "autovacuum_analyze_scale_factor",
  "random_page_cost",
  "seq_page_cost",
  "cpu_tuple_cost",
  "effective_io_concurrency",
  "default_statistics_target",
  "jit",
  "plan_cache_mode",
  "shared_preload_libraries",
]);

const PLANNER_SWITCH = /^enable_[a-z_]+$/u;

/** The libraries `shared_preload_libraries` may load: contrib modules that only observe queries. */
export const SAFE_PRELOAD = ["pg_stat_statements", "auto_explain"] as const;

const EXTENSION_PREFIXES = new Set<string>([...SAFE_PRELOAD, "plpgsql", "pg_trgm"]);

// oxlint-disable-next-line no-control-regex -- a setting's value must not hold a line break or other control character, which postgresql.conf can't quote
const CONTROL = /[\u0000-\u001F\u007F]/u;

/** True when `text` holds a line break or another control character, which neither `postgresql.conf` nor pgwt's own files can hold. */
export function hasControlCharacter(text: string) {
  return CONTROL.test(text);
}

/** Why a setting is refused, or null when a config may set it to this value. */
export function settingProblem(name: string, value: string | number | boolean) {
  if (CONTROL.test(String(value))) return `${name}'s value has a line break or another control character`;

  if (name === "listen_addresses") return "pgwt servers always listen on 127.0.0.1 only";

  if (name === "port" || name === "unix_socket_directories") return "pgwt picks the port and socket folder itself (use port at the top of pgwt.toml)";

  if (name === "shared_preload_libraries") {
    const libraries = String(value).split(",").map((library) => library.trim().replaceAll('"', "")).filter(Boolean);
    const unsafe = libraries.filter((library) => !SAFE_PRELOAD.some((safe) => safe === library));

    return unsafe.length > 0 ? `shared_preload_libraries may only load ${SAFE_PRELOAD.join(" and ")}, not ${unsafe.join(", ")}` : null;
  }

  const [prefix, ...rest] = name.split(".");

  if (rest.length > 0) return prefix && EXTENSION_PREFIXES.has(prefix) ? null : `only settings of ${[...EXTENSION_PREFIXES].join(", ")} may have a dot in their name`;

  if (ALLOWED_SETTINGS.has(name) || PLANNER_SWITCH.test(name)) return null;

  return "it isn't one of the settings pgwt allows (memory, connections, timeouts, time zone, logging, the planner and WAL sizes); settings that run commands, open listeners, load libraries or name files are refused";
}
