/**
 * Safety contract for the timed synthetic recovery rehearsal (backup-recovery-timed-rehearsal.db.test.ts).
 *
 * Defects this replaces (independent inspection, lines 41-112 of the original test):
 *  1. The loopback check was a single badly anchored regex, /^(localhost|127\.|\[?::1\]?$)/: the `$` bound only the last
 *     alternative, so `localhost.evil.example`, `127.evil.example` and `localhost@...` style hosts passed; it also read
 *     only DATABASE_URL (falling back to TEST_DATABASE_URL), ignored a `host`/`hostaddr` override and non-postgres
 *     schemes, and never checked the sibling variables.
 *  2. The cluster was never confirmed to be disposable: only the URL text was looked at.
 *  3. `opsiq_backup` is a CLUSTER-WIDE role name. The test ran the role script (which ALTERs an existing role), set its
 *     password, and on cleanup ran DROP OWNED BY / DROP ROLE on it, so a pre-existing opsiq_backup role would have been
 *     modified and then deleted, including after a failed setup.
 *
 * Contract now: exact-host loopback via the repository test-database guard for EVERY database variable, no fallback,
 * no remote opt-in, a connected-server proof, a per-run unique role and databases that are created (never reused,
 * never DROP IF EXISTS), and a cleanup plan that can only name objects this run created.
 */
import { randomBytes } from "node:crypto";
import { TEST_DATABASE_VARIABLES, isLoopbackDatabaseUrl } from "@/infra/test-database-guard";
import { DATABASE_IDENTITY_SQL } from "@/infra/production-db-identity";

export class RehearsalSafetyError extends Error {
  constructor(message: string) {
    super(`[rehearsal-safety] REFUSED: ${message}`);
    this.name = "RehearsalSafetyError";
  }
}

export type Env = Readonly<Record<string, string | undefined>>;

/** The production role name the role script defines. It is NEVER used, altered or dropped by the rehearsal. */
export const PRODUCTION_BACKUP_ROLE = "opsiq_backup";

const RUN_ID = /^[0-9a-f]{8}$/;
const ROLE_NAME = /^opsiq_bkp_t_[0-9a-f]{8}$/;
const SRC_DB_NAME = /^opsiq_rto_src_[0-9a-f]{8}$/;
const DST_DB_NAME = /^opsiq_rto_dst_[0-9a-f]{8}$/;

export interface RehearsalNames {
  runId: string;
  role: string;
  srcDb: string;
  dstDb: string;
}

export function newRehearsalNames(runId: string = randomBytes(4).toString("hex")): RehearsalNames {
  if (!RUN_ID.test(runId)) throw new RehearsalSafetyError("run id must be exactly 8 lowercase hex characters");
  return { runId, role: `opsiq_bkp_t_${runId}`, srcDb: `opsiq_rto_src_${runId}`, dstDb: `opsiq_rto_dst_${runId}` };
}

function assertNames(n: RehearsalNames): void {
  if (!ROLE_NAME.test(n.role) || n.role === PRODUCTION_BACKUP_ROLE) throw new RehearsalSafetyError("role name is not a per-run rehearsal role");
  if (!SRC_DB_NAME.test(n.srcDb) || !DST_DB_NAME.test(n.dstDb)) throw new RehearsalSafetyError("database names are not per-run rehearsal databases");
}

export interface LoopbackConnection {
  host: string;
  port: string;
  user: string;
  password: string;
}

/**
 * Requires an explicit DATABASE_URL and validates EVERY database variable present with the repository guard's
 * exact-hostname loopback rule. No fallback between variables, no remote test opt-in, no production authorization.
 * All variables present must agree on host and port (one cluster). Messages never contain the URL, host or password.
 */
export function resolveLoopbackConnection(env: Env): LoopbackConnection {
  if (env.TEST_WITH_DB !== "true") throw new RehearsalSafetyError("TEST_WITH_DB=true is required");
  if (env.OPSIQ_ALLOW_REMOTE_TEST_DB !== undefined && env.OPSIQ_ALLOW_REMOTE_TEST_DB !== "") throw new RehearsalSafetyError("OPSIQ_ALLOW_REMOTE_TEST_DB must not be set for the rehearsal");
  if (env.OPSIQ_DB_TARGET === "production" || env.OPSIQ_ALLOW_PRODUCTION_DB_COMMAND === "true") throw new RehearsalSafetyError("a production database authorization is set");
  const primary = env.DATABASE_URL?.trim();
  if (!primary) throw new RehearsalSafetyError("an explicit DATABASE_URL is required (no fallback to another variable)");
  const seen = new Set<string>();
  let chosen: URL | undefined;
  for (const name of TEST_DATABASE_VARIABLES) {
    const value = env[name]?.trim();
    if (!value) continue;
    if (!isLoopbackDatabaseUrl(value)) throw new RehearsalSafetyError(`${name} is not an exact loopback postgres URL`);
    const u = new URL(value);
    seen.add(`${u.hostname.toLowerCase()}:${u.port || "5432"}`);
    if (name === "DATABASE_URL") chosen = u;
  }
  if (seen.size !== 1 || !chosen) throw new RehearsalSafetyError("database variables do not all name the same loopback cluster");
  const host = chosen.hostname.toLowerCase();
  return { host: host === "::1" || host === "[::1]" ? "localhost" : host, port: chosen.port || "5432", user: decodeURIComponent(chosen.username), password: decodeURIComponent(chosen.password) };
}

/** Minimal query surface so the proof is testable without a server. */
export interface Queryable {
  query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export const CLUSTER_PROOF_SQL = `SELECT inet_server_addr()::text AS server_addr, ${DATABASE_IDENTITY_SQL.replace(/^SELECT /, "")}`;

const octets = (a: string): number[] | null => {
  const m = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(a);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
};

/**
 * Where the SERVER says the connection arrived (not where the client dialled). The client URL is already restricted to
 * loopback, so the server is either on this host (loopback) or is a throwaway container published on a loopback port, in
 * which case it answers from a Docker bridge address (172.16.0.0/12, e.g. a CI service container). Everything else is
 * refused: a NULL address (unix socket or proxy), public addresses, 10/8 and 192.168/16 (typical VPC-hosted databases)
 * and anything unparseable.
 */
export function classifyServerAddress(addr: unknown): "loopback" | "container-bridge" | "refused" {
  if (typeof addr !== "string") return "refused";
  const a = addr.split("/")[0]!;
  if (a === "::1") return "loopback";
  const o = octets(a);
  if (!o) return "refused";
  if (o[0] === 127) return "loopback";
  if (o[0] === 172 && o[1]! >= 16 && o[1]! <= 31) return "container-bridge";
  return "refused";
}

/**
 * Connected-server proof, run before anything is created: the server must answer from a loopback or local-container
 * address (see classifyServerAddress; a unix socket or proxy reports NULL and is refused), and must report NO Neon
 * endpoint, project or branch identity (a managed/production-capable cluster is refused). Fails closed on any unreadable
 * answer. LIMIT (stated, not hidden): server-side signals cannot distinguish a throwaway container from a tunnel that
 * forwards a loopback port to a non-managed server inside 172.16.0.0/12; that residual case is excluded only by the
 * exact-loopback URL rule, the repository guard (no remote opt-in, no production flag) and the per-run-object design,
 * which never touches an existing role or database.
 */
export async function confirmDisposableCluster(client: Queryable): Promise<void> {
  let row: Record<string, unknown> | undefined;
  try {
    row = (await client.query(CLUSTER_PROOF_SQL)).rows[0];
  } catch {
    throw new RehearsalSafetyError("the connected server identity could not be read");
  }
  if (!row) throw new RehearsalSafetyError("the connected server returned no identity row");
  if (classifyServerAddress(row.server_addr) === "refused") throw new RehearsalSafetyError("the connected server is neither on this host (loopback) nor a local container (172.16.0.0/12)");
  for (const k of ["endpoint_id", "project_id", "branch_id"] as const) {
    const v = row[k];
    if (v !== null && v !== undefined && String(v).trim() !== "") throw new RehearsalSafetyError("the connected cluster reports a managed (Neon) identity and is not a disposable local cluster");
  }
}

/**
 * The role script names the production role in identifiers and comments. The rehearsal applies the SAME script with that
 * one identifier substituted by the per-run role, so the shared opsiq_backup role is never touched. Refuses a rewrite that
 * is not a pure identifier substitution (the reverse substitution must reproduce the original byte for byte).
 */
export function roleScriptFor(original: string, role: string): string {
  if (!ROLE_NAME.test(role)) throw new RehearsalSafetyError("role name is not a per-run rehearsal role");
  if (!original.includes(PRODUCTION_BACKUP_ROLE)) throw new RehearsalSafetyError("role script does not name the production role; refusing to run an unrecognised script");
  if (original.includes(role)) throw new RehearsalSafetyError("role script already contains the rehearsal role name");
  const out = original.split(PRODUCTION_BACKUP_ROLE).join(role);
  if (out.split(role).join(PRODUCTION_BACKUP_ROLE) !== original) throw new RehearsalSafetyError("role script rewrite is not a pure identifier substitution");
  return out;
}

/** Tracks only what THIS run created. Flags are set immediately after each successful create, never before. */
export interface RehearsalState {
  names: RehearsalNames;
  created: { srcDb: boolean; dstDb: boolean; role: boolean };
}

export const newState = (names: RehearsalNames): RehearsalState => ({ names, created: { srcDb: false, dstDb: false, role: false } });

const qIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Refuses to create anything that already exists (a collision is a failure, never a reuse or an overwrite). */
export async function createRehearsalObjects(admin: Queryable, state: RehearsalState): Promise<void> {
  assertNames(state.names);
  const exists = async (sql: string) => (await admin.query(sql)).rows.length > 0;
  const n = state.names;
  if (await exists(`SELECT 1 FROM pg_database WHERE datname IN ('${n.srcDb}','${n.dstDb}')`)) throw new RehearsalSafetyError("a rehearsal database name already exists");
  if (await exists(`SELECT 1 FROM pg_roles WHERE rolname = '${n.role}'`)) throw new RehearsalSafetyError("the rehearsal role name already exists");
  await admin.query(`CREATE DATABASE ${qIdent(n.srcDb)}`);
  state.created.srcDb = true;
  await admin.query(`CREATE DATABASE ${qIdent(n.dstDb)}`);
  state.created.dstDb = true;
}

export type CleanupStep = { sql: string; scope: "maintenance" | "src" };

/**
 * The ONLY statements cleanup may run: each one names an object this run created (state flag set) whose name passes the
 * per-run pattern. Nothing is generated for an object the run did not create, so a failed or partial setup, or a
 * pre-existing role or database, produces no statement. Any state naming a non-rehearsal object throws.
 */
export function planCleanup(state: RehearsalState): CleanupStep[] {
  assertNames(state.names);
  const n = state.names;
  const steps: CleanupStep[] = [];
  if (state.created.role) {
    steps.push({ scope: "src", sql: `DROP OWNED BY ${qIdent(n.role)}` });
    steps.push({ scope: "maintenance", sql: `DROP ROLE ${qIdent(n.role)}` });
  }
  if (state.created.srcDb) steps.push({ scope: "maintenance", sql: `DROP DATABASE ${qIdent(n.srcDb)}` });
  if (state.created.dstDb) steps.push({ scope: "maintenance", sql: `DROP DATABASE ${qIdent(n.dstDb)}` });
  return steps;
}

/** Fingerprint of a role, used to prove a pre-existing role was not modified. */
export const ROLE_FINGERPRINT_SQL = (role: string) =>
  `SELECT r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls, r.rolconnlimit, ` +
  `r.rolvaliduntil::text AS valid_until, CASE WHEN has_table_privilege('pg_authid', 'SELECT') THEN coalesce((SELECT a.rolpassword FROM pg_authid a WHERE a.oid = r.oid), '') ELSE 'unreadable' END AS pw_hash, coalesce(array_to_string(s.setconfig, ','), '') AS cfg, ` +
  `(SELECT coalesce(string_agg(m.roleid::regrole::text, ',' ORDER BY m.roleid::regrole::text), '') FROM pg_auth_members m WHERE m.member = r.oid) AS memberof ` +
  `FROM pg_roles r LEFT JOIN pg_db_role_setting s ON s.setrole = r.oid AND s.setdatabase = 0 WHERE r.rolname = '${role.replace(/'/g, "''")}'`;
