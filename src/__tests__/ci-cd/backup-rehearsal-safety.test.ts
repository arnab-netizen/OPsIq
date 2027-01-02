import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CLUSTER_PROOF_SQL,
  PRODUCTION_BACKUP_ROLE,
  RehearsalSafetyError,
  confirmDisposableCluster,
  createRehearsalObjects,
  newRehearsalNames,
  newState,
  planCleanup,
  classifyServerAddress,
  resolveLoopbackConnection,
  roleScriptFor,
  type Env,
  type Queryable,
} from "@/__tests__/test-helpers/rehearsal-safety";

const OK: Env = { TEST_WITH_DB: "true", DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5433/ci?schema=public" };
const withEnv = (o: Record<string, string | undefined>): Env => ({ ...OK, ...o });
const refused = (env: Env) => expect(() => resolveLoopbackConnection(env)).toThrow(RehearsalSafetyError);

describe("loopback validation is exact (the original /^(localhost|127\\.|\\[?::1\\]?$)/ was badly anchored)", () => {
  it("accepts only the exact loopback hosts and returns the connection parts", () => {
    expect(resolveLoopbackConnection(OK)).toEqual({ host: "127.0.0.1", port: "5433", user: "postgres", password: "pw" });
    expect(resolveLoopbackConnection(withEnv({ DATABASE_URL: "postgresql://u:p@localhost/db" })).port).toBe("5432");
    expect(resolveLoopbackConnection(withEnv({ DATABASE_URL: "postgres://u:p@[::1]:5432/db" })).host).toBe("localhost");
  });

  it.each([
    ["localhost prefix of an attacker domain", "postgresql://u:p@localhost.evil.example/db"],
    ["127. prefix of an attacker domain", "postgresql://u:p@127.evil.example/db"],
    ["dotted-quad prefix of an attacker domain", "postgresql://u:p@127.0.0.1.evil.example/db"],
    ["loopback only as userinfo", "postgresql://localhost:pw@evil.example/db"],
    ["loopback in the path", "postgresql://u:p@evil.example/127.0.0.1"],
    ["::1 prefix of a name", "postgresql://u:p@[::1]evil.example/db"],
    ["a non-loopback 127-lookalike", "postgresql://u:p@128.0.0.1/db"],
    ["an 127.x address that is not 127.0.0.1", "postgresql://u:p@127.0.0.2/db"],
    ["percent-encoded loopback name", "postgresql://u:p@%6cocalhost/db"],
    ["host query override", "postgresql://u:p@localhost/db?host=evil.example"],
    ["hostaddr query override", "postgresql://u:p@localhost/db?hostaddr=10.0.0.5"],
    ["unix-socket override", "postgresql://u:p@localhost/db?host=/cloudsql/project:region:inst"],
    ["upper-case override key", "postgresql://u:p@localhost/db?HOST=evil.example"],
    ["socket: scheme", "socket://u:p@localhost/db"],
    ["http scheme", "http://u:p@localhost/db"],
    ["unparseable", "not a url"],
    ["bare host", "localhost"],
  ])("refuses %s", (_label, url) => refused(withEnv({ DATABASE_URL: url })));

  it("refuses when no explicit DATABASE_URL exists: no fallback to TEST_DATABASE_URL or DATABASE_URL_TEST", () => {
    refused({ TEST_WITH_DB: "true", TEST_DATABASE_URL: "postgresql://postgres@127.0.0.1:5433/ci" });
    refused({ TEST_WITH_DB: "true", DATABASE_URL_TEST: "postgresql://postgres@127.0.0.1:5433/ci" });
    refused(withEnv({ DATABASE_URL: "   " }));
    refused({ TEST_WITH_DB: "true" });
  });

  it("checks EVERY database variable: a remote value cannot ride along in a sibling variable", () => {
    refused(withEnv({ TEST_DATABASE_URL: "postgresql://u:p@db.example.com/prod" }));
    refused(withEnv({ DATABASE_URL_TEST: "postgresql://u:p@ep-x.neon.tech/neondb" }));
    refused(withEnv({ TEST_DATABASE_URL: "postgresql://u:p@localhost.evil.example/db" }));
  });

  it("requires all variables to name ONE cluster (same host and port)", () => {
    refused(withEnv({ TEST_DATABASE_URL: "postgresql://postgres@127.0.0.1:5999/ci" }));
    refused(withEnv({ DATABASE_URL_TEST: "postgresql://postgres@localhost:5433/ci" }));
    expect(resolveLoopbackConnection(withEnv({ TEST_DATABASE_URL: "postgresql://postgres@127.0.0.1:5433/other" })).port).toBe("5433");
  });

  it("refuses the remote-test opt-in, any production authorization, and a non-DB run", () => {
    refused(withEnv({ OPSIQ_ALLOW_REMOTE_TEST_DB: "true" }));
    refused(withEnv({ OPSIQ_ALLOW_REMOTE_TEST_DB: "false" }));
    refused(withEnv({ OPSIQ_DB_TARGET: "production" }));
    refused(withEnv({ OPSIQ_ALLOW_PRODUCTION_DB_COMMAND: "true" }));
    refused(withEnv({ TEST_WITH_DB: undefined }));
    refused(withEnv({ TEST_WITH_DB: "false" }));
  });

  it("never echoes the URL, host, user or password in a refusal", () => {
    for (const url of ["postgresql://secretuser:hunter2pw@localhost.evil.example/prod", "postgresql://secretuser:hunter2pw@localhost/db?host=evil.example"]) {
      try {
        resolveLoopbackConnection(withEnv({ DATABASE_URL: url }));
        throw new Error("expected a refusal");
      } catch (e) {
        expect((e as Error).message).not.toMatch(/secretuser|hunter2pw|evil|localhost|prod/);
      }
    }
  });
});

const fakeServer = (row: Record<string, unknown> | "throw" | "empty"): Queryable & { sql: string[] } => {
  const sql: string[] = [];
  return {
    sql,
    async query(q: string) {
      sql.push(q);
      if (row === "throw") throw new Error("connection detail host=secret");
      return { rows: row === "empty" ? [] : [row] };
    },
  };
};
const LOCAL_ROW = { server_addr: "127.0.0.1/32", endpoint_id: null, project_id: null, branch_id: null };

describe("the connected cluster must be PROVEN disposable, not just addressed as loopback", () => {
  it("accepts a loopback-addressed server with no managed identity", async () => {
    const s = fakeServer(LOCAL_ROW);
    await expect(confirmDisposableCluster(s)).resolves.toBeUndefined();
    expect(s.sql).toEqual([CLUSTER_PROOF_SQL]);
    await expect(confirmDisposableCluster(fakeServer({ ...LOCAL_ROW, server_addr: "::1/128" }))).resolves.toBeUndefined();
    // CI topology: a throwaway service container published on localhost answers from its Docker bridge address.
    await expect(confirmDisposableCluster(fakeServer({ ...LOCAL_ROW, server_addr: "172.18.0.2/32" }))).resolves.toBeUndefined();
    await expect(confirmDisposableCluster(fakeServer({ ...LOCAL_ROW, endpoint_id: "" }))).resolves.toBeUndefined();
  });
  it.each([
    ["a unix socket or proxy (NULL server address)", { ...LOCAL_ROW, server_addr: null }],
    ["a 10/8 server address (typical VPC-hosted database)", { ...LOCAL_ROW, server_addr: "10.0.0.5/32" }],
    ["a 192.168/16 server address", { ...LOCAL_ROW, server_addr: "192.168.1.10/32" }],
    ["a public server address", { ...LOCAL_ROW, server_addr: "34.120.5.9/32" }],
    ["an address just below the Docker bridge range", { ...LOCAL_ROW, server_addr: "172.15.255.255/32" }],
    ["an address just above the Docker bridge range", { ...LOCAL_ROW, server_addr: "172.32.0.1/32" }],
    ["an IPv6 public address", { ...LOCAL_ROW, server_addr: "2001:db8::1/128" }],
    ["a non-string address", { ...LOCAL_ROW, server_addr: 2130706433 }],
    ["a loopback-lookalike address", { ...LOCAL_ROW, server_addr: "127.0.0.1.evil/32" }],
    ["a Neon endpoint identity", { ...LOCAL_ROW, endpoint_id: "ep-empty-sky-ay1e6c27" }],
    ["a Neon project identity", { ...LOCAL_ROW, project_id: "patient-lake-61323111" }],
    ["a Neon branch identity", { ...LOCAL_ROW, branch_id: "br-purple-boat-ayjn6zl6" }],
  ])("refuses %s", async (_l, row) => {
    await expect(confirmDisposableCluster(fakeServer(row))).rejects.toThrow(RehearsalSafetyError);
  });
  it("fails closed when the identity is unreadable or absent, without leaking the driver error", async () => {
    await expect(confirmDisposableCluster(fakeServer("throw"))).rejects.toThrow(/could not be read/);
    await expect(confirmDisposableCluster(fakeServer("throw"))).rejects.not.toThrow(/secret/);
    await expect(confirmDisposableCluster(fakeServer("empty"))).rejects.toThrow(RehearsalSafetyError);
  });
});

describe("classifyServerAddress is strict", () => {
  it.each([
    ["127.0.0.1/32", "loopback"], ["127.255.255.254", "loopback"], ["::1/128", "loopback"],
    ["172.16.0.1/32", "container-bridge"], ["172.17.0.2/32", "container-bridge"], ["172.31.255.254/32", "container-bridge"],
    ["172.15.0.1", "refused"], ["172.32.0.1", "refused"], ["10.1.2.3", "refused"], ["192.168.0.1", "refused"], ["8.8.8.8", "refused"],
    ["127.0.0.1.evil", "refused"], ["172.18.0.2.evil", "refused"], ["172.018.0.2", "refused"], ["256.1.1.1", "refused"], ["127.0.0", "refused"],
    ["::ffff:10.0.0.5", "refused"], ["fe80::1", "refused"], ["", "refused"], ["localhost", "refused"],
  ])("%s -> %s", (addr, want) => expect(classifyServerAddress(addr)).toBe(want));
  it("refuses null, undefined and non-strings", () => {
    for (const v of [null, undefined, 1, {}, []]) expect(classifyServerAddress(v)).toBe("refused");
  });
});

describe("the shared opsiq_backup role can never be used, altered or dropped", () => {
  const SCRIPT = readFileSync(resolve(process.cwd(), "scripts/backup/opsiq-backup-role.sql"), "utf8");

  it("per-run names can never equal or resemble the production role, and are validated strictly", () => {
    const n = newRehearsalNames("0123abcd");
    expect(n).toEqual({ runId: "0123abcd", role: "opsiq_bkp_t_0123abcd", srcDb: "opsiq_rto_src_0123abcd", dstDb: "opsiq_rto_dst_0123abcd" });
    expect(n.role).not.toBe(PRODUCTION_BACKUP_ROLE);
    for (const bad of ["", "XYZ", "0123ABCD", "0123abc", "0123abcde", "0123abc;", "a b c d ", "backup"]) expect(() => newRehearsalNames(bad)).toThrow(RehearsalSafetyError);
    expect(newRehearsalNames().role).toMatch(/^opsiq_bkp_t_[0-9a-f]{8}$/);
  });

  it("applies the production role script with ONLY the identifier substituted, leaving no reference to opsiq_backup", () => {
    const out = roleScriptFor(SCRIPT, "opsiq_bkp_t_0123abcd");
    expect(out).not.toContain(PRODUCTION_BACKUP_ROLE);
    expect(out).toContain("CREATE ROLE opsiq_bkp_t_0123abcd LOGIN NOSUPERUSER");
    expect(out).toContain("GRANT pg_read_all_data TO opsiq_bkp_t_0123abcd");
    expect(out.split("opsiq_bkp_t_0123abcd").join(PRODUCTION_BACKUP_ROLE)).toBe(SCRIPT);
  });

  it("refuses a rehearsal role that is the production role, an unrecognised role, or a script that is not the role script", () => {
    expect(() => roleScriptFor(SCRIPT, PRODUCTION_BACKUP_ROLE)).toThrow(RehearsalSafetyError);
    expect(() => roleScriptFor(SCRIPT, "postgres")).toThrow(RehearsalSafetyError);
    expect(() => roleScriptFor(SCRIPT, "opsiq_bkp_t_0123abcd; DROP ROLE x")).toThrow(RehearsalSafetyError);
    expect(() => roleScriptFor("SELECT 1;", "opsiq_bkp_t_0123abcd")).toThrow(/unrecognised/);
    expect(() => roleScriptFor(`${SCRIPT}\n-- opsiq_bkp_t_0123abcd`, "opsiq_bkp_t_0123abcd")).toThrow(RehearsalSafetyError);
  });

  it("the committed role script really does name the role in its statements (so the substitution is exercised)", () => {
    expect(SCRIPT).toMatch(/CREATE ROLE opsiq_backup/);
    expect(SCRIPT).toMatch(/ALTER ROLE opsiq_backup/);
  });
});

const recorder = (existing: { roles?: string[]; dbs?: string[] } = {}) => {
  const sql: string[] = [];
  const q: Queryable = {
    async query(text: string) {
      sql.push(text);
      if (text.includes("FROM pg_database")) return { rows: (existing.dbs ?? []).map((d) => ({ d })) };
      if (text.includes("FROM pg_roles")) return { rows: (existing.roles ?? []).map((r) => ({ r })) };
      return { rows: [] };
    },
  };
  return { q, sql };
};

describe("setup creates only what is absent; cleanup can only name what this run created (including after failed setup)", () => {
  const names = newRehearsalNames("0123abcd");

  it("creates both databases and marks each as created only after its CREATE succeeded", async () => {
    const { q, sql } = recorder();
    const st = newState(names);
    await createRehearsalObjects(q, st);
    expect(st.created).toEqual({ srcDb: true, dstDb: true, role: false });
    expect(sql.filter((s) => s.startsWith("CREATE"))).toEqual([`CREATE DATABASE "opsiq_rto_src_0123abcd"`, `CREATE DATABASE "opsiq_rto_dst_0123abcd"`]);
    expect(sql.join("\n")).not.toMatch(/DROP|IF EXISTS|opsiq_backup/);
  });

  it("a name collision (pre-existing database or role) is refused BEFORE anything is created, and nothing is marked created", async () => {
    for (const existing of [{ dbs: [names.srcDb] }, { dbs: [names.dstDb] }, { roles: [names.role] }]) {
      const { q, sql } = recorder(existing);
      const st = newState(names);
      await expect(createRehearsalObjects(q, st)).rejects.toThrow(RehearsalSafetyError);
      expect(st.created).toEqual({ srcDb: false, dstDb: false, role: false });
      expect(sql.some((s) => /^(CREATE|DROP|ALTER)/.test(s))).toBe(false);
      expect(planCleanup(st)).toEqual([]);
    }
  });

  it("a failure halfway (second CREATE fails) leaves only the first database marked, so cleanup drops only that", async () => {
    const st = newState(names);
    let creates = 0;
    const failing: Queryable = {
      async query(text: string) {
        if (text.startsWith("CREATE DATABASE") && ++creates === 2) throw new Error("boom");
        return { rows: [] };
      },
    };
    await expect(createRehearsalObjects(failing, st)).rejects.toThrow("boom");
    expect(st.created).toEqual({ srcDb: true, dstDb: false, role: false });
    expect(planCleanup(st)).toEqual([{ scope: "maintenance", sql: `DROP DATABASE "opsiq_rto_src_0123abcd"` }]);
  });

  it("cleanup generates NO role statement unless this run created the per-run role, and never names opsiq_backup", () => {
    const none = newState(names);
    expect(planCleanup(none)).toEqual([]);
    const withDbs = newState(names);
    withDbs.created.srcDb = withDbs.created.dstDb = true;
    expect(planCleanup(withDbs).map((s) => s.sql).join("\n")).not.toMatch(/ROLE|OWNED/);
    const all = newState(names);
    all.created = { srcDb: true, dstDb: true, role: true };
    const plan = planCleanup(all);
    expect(plan.map((s) => s.sql)).toEqual([`DROP OWNED BY "opsiq_bkp_t_0123abcd"`, `DROP ROLE "opsiq_bkp_t_0123abcd"`, `DROP DATABASE "opsiq_rto_src_0123abcd"`, `DROP DATABASE "opsiq_rto_dst_0123abcd"`]);
    expect(JSON.stringify(plan)).not.toMatch(/opsiq_backup/);
  });

  it("a tampered state that names the production role, a production database or an injected name cannot produce any statement", () => {
    const base = newRehearsalNames("0123abcd");
    for (const bad of [
      { ...base, role: PRODUCTION_BACKUP_ROLE },
      { ...base, role: "postgres" },
      { ...base, role: 'opsiq_bkp_t_0123abcd"; DROP ROLE "opsiq_backup' },
      { ...base, srcDb: "postgres" },
      { ...base, srcDb: "opsiq" },
      { ...base, dstDb: 'opsiq_rto_dst_0123abcd"; DROP DATABASE "production' },
    ]) {
      const st = newState(base);
      st.names = bad;
      st.created = { srcDb: true, dstDb: true, role: true };
      expect(() => planCleanup(st)).toThrow(RehearsalSafetyError);
      expect(() => createRehearsalObjects(recorder().q, st)).rejects.toThrow(RehearsalSafetyError);
    }
  });
});

describe("the rehearsal test itself uses the safety contract and cannot regress to the original defects", () => {
  const SRC = readFileSync(resolve(process.cwd(), "src/__tests__/ci-cd/backup-recovery-timed-rehearsal.db.test.ts"), "utf8");
  const code = SRC.split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
  it("has no hand-rolled hostname regex, no DATABASE_URL fallback, no IF EXISTS drop and no reference to the shared role in SQL", () => {
    expect(code).not.toMatch(/localhost\|127/);
    expect(code).not.toMatch(/TEST_DATABASE_URL/);
    expect(code).not.toMatch(/IF EXISTS/);
    expect(code).not.toMatch(/DROP ROLE|DROP OWNED/);
    expect(code).not.toMatch(/ALTER ROLE opsiq_backup|ROLE \$\{PRODUCTION_BACKUP_ROLE\}/);
    expect(code).toMatch(/resolveLoopbackConnection\(process\.env\)/);
    expect(code).toMatch(/confirmDisposableCluster/);
    expect(code).toMatch(/planCleanup\(STATE\)/);
  });
  it("proves the shared role fingerprint is unchanged and runs the proof and the checks before any create", () => {
    expect(code).toMatch(/productionRoleFingerprint/);
    const at = (needle: string) => {
      const i = code.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const proof = at("async (c) => confirmDisposableCluster(c)");
    const fingerprintBefore = at("productionRoleBefore = await productionRoleFingerprint()");
    const create = at("async (c) => createRehearsalObjects(c, STATE)");
    const roleScript = at("roleScriptFor(readFileSync");
    expect(proof).toBeLessThan(create);
    expect(fingerprintBefore).toBeLessThan(create);
    expect(roleScript).toBeGreaterThan(create);
  });
});
