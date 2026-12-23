/**
 * R8 completion evidence (see financial-confidentiality-payload.db.test.ts for the original sweep). Distinctive sentinel figures and strings are written into
 * EVERY financial table that holds budgets, supplier terms, strategy, cash-flow/sales/profit inputs, commitments/exposure, approval amounts and learning facts
 * of one business; then every GET route AND every read-like POST route (search/export/report/analysis/learning) is called as the owner (positive control, which
 * also records exactly which tables are reachable through an API payload at all) and as genuinely restricted identities that hold a valid business assignment.
 * No sentinel (raw, cents-to-currency converted, or a derived profit/margin figure) may appear in a restricted identity's payload.
 * Limits (kept in the coverage document, R8 stays OPEN): jsonb columns are not given sentinels (their shape is app-validated); evidence/attachment binaries and
 * background-generated notifications addressed to the owner are not exercised; a table the OWNER cannot reach through any route proves nothing by absence.
 * Run: TEST_WITH_DB=true npx vitest run --maxWorkers 1 src/__tests__/isolation/financial-confidentiality-completion.db.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Client } from "pg";
vi.mock("next/headers", async () => {
  const { cookieHolder } = await import("./two-workspace-fixture");
  return { cookies: async () => ({ get: (n: string) => (n === "opsiq_session" && cookieHolder.token ? { value: cookieHolder.token } : undefined) }) };
});
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import { buildFixture, cookieHolder, addMember, type Fixture, type Identity } from "./two-workspace-fixture";

const TABLES = [
  "owner_financial_snapshots", "owner_cashflow_snapshots", "owner_sales_snapshots", "owner_strategy_snapshots", "owner_operations_snapshots", "owner_marketing_snapshots",
  "owner_supplier_inventory_snapshots", "budget_periods", "budget_lines", "budget_plan_snapshots", "owner_finance_actions", "owner_budget_actions", "owner_approval_requests", "outcome_learning_facts",
];
const TEXT_NAME = /(term|supplier|vendor|plan|note|summary|title|description|rationale|detail|narrative|payment|label|headline)/i;
const TEXT_NOT = /(status|type|kind|currency|role|state|mode|source|method|key|hash|version|code|reason_code)/i;
const API = join(process.cwd(), "src", "app", "api");
const SKIP = /(cron|webhook|logout|stream|sse|events\/stream|qbo\/callback|oauth|health|metrics)/i;
const POST_READLIKE = /(search|export|report|query|summary|aggregate|preview|simulate|analy|forecast|learning|brief|digest|download|pricing|research)/i;
function scan(dir: string, method: "GET" | "POST", out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) scan(p, method, out);
    else if (e === "route.ts" && new RegExp(`export (const|async function) ${method}\\b`).test(readFileSync(p, "utf8"))) out.push(relative(join(process.cwd(), "src"), p).replace(/\.ts$/, ""));
  }
  return out;
}
const GET_ROUTES = scan(API, "GET").filter((r) => !SKIP.test(r));
const POST_ROUTES = scan(API, "POST").filter((r) => !SKIP.test(r) && POST_READLIKE.test(r));

type Needle = { table: string; column: string; value: string; forms: string[] };
const needles: Needle[] = [];
const derived: Needle[] = [];

describe.skipIf(!SHOULD_RUN_DB_TESTS)("[db] R8 completion — all financial tables, GET and POST read-like routes", () => {
  let f: Fixture; let restricted: Identity[];
  async function call(method: "GET" | "POST", rel: string, as: Identity): Promise<{ status: number; text: string }> {
    cookieHolder.token = as.token;
    try {
      const mod = await import(/* @vite-ignore */ `@/${rel}`);
      const params = new Proxy({}, { get: (_t, k) => (typeof k === "string" ? f.bizA : undefined) });
      const url = `http://localhost/${rel.replace(/^app\//, "")}?businessId=${f.bizA}&workspaceId=${f.w1}&q=SENTINEL&query=SENTINEL&format=csv`;
      const init = method === "GET" ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ businessId: f.bizA, workspaceId: f.w1, query: "SENTINEL", q: "SENTINEL", format: "csv", periodStart: "2026-01-01", periodEnd: "2026-01-31" }) };
      const res = await Promise.race([mod[method](new NextRequest(url, init), { params: Promise.resolve(params) }), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000))]) as Response;
      return { status: res.status, text: await res.text() };
    } catch { return { status: 599, text: "" }; }
  }

  async function seedAll() {
    const c = new Client({ connectionString: (process.env.DATABASE_URL ?? "").split("?")[0] });
    await c.connect();
    try {
      await c.query("SET session_replication_role = replica");
      let k = 0;
      for (const table of TABLES) {
        const cols = (await c.query("SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_generated='NEVER' ORDER BY ordinal_position", [table])).rows as { column_name: string; data_type: string; udt_name: string; is_nullable: string; column_default: string | null }[];
        const names = new Set(cols.map((x) => x.column_name));
        const val = (x: (typeof cols)[number]) => {
          if (x.column_name === "workspace_id") return `'${f.w1}'`;
          if (x.column_name === "business_id") return `'${f.bizA}'`;
          if (x.data_type === "uuid") return "gen_random_uuid()";
          if (/timestamp|date/.test(x.data_type)) return "now()";
          if (/int|numeric|double|real/.test(x.data_type)) return "1";
          if (x.data_type === "boolean") return "false";
          if (/json/.test(x.data_type)) return "'{}'::jsonb";
          if (x.data_type === "ARRAY") return "ARRAY[]::text[]";
          if (x.data_type === "USER-DEFINED") return `(SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='${x.udt_name}' ORDER BY enumsortorder LIMIT 1)::"${x.udt_name}"`;
          return `'seed-${randomUUID()}'`;
        };
        const fill = cols.filter((x) => (x.is_nullable === "NO" && x.column_default === null) || x.column_name === "workspace_id" || x.column_name === "business_id");
        const idCol = names.has("id") ? "id" : null;
        const id = randomUUID();
        const list = fill.filter((x) => x.column_name !== idCol).map((x) => `"${x.column_name}"`);
        const vals = fill.filter((x) => x.column_name !== idCol).map(val);
        if (idCol) { list.unshift('"id"'); vals.unshift(`'${id}'`); }
        try { await c.query(`INSERT INTO "${table}" (${list.join(", ")}) VALUES (${vals.join(", ")})`); } catch { continue; }
        for (const x of cols) {
          if (x.column_name === "id" || x.column_name.endsWith("_id") || x.column_name.endsWith("Id")) continue;
          let sentinel: string | null = null;
          if (/int|numeric|double|real/.test(x.data_type)) sentinel = String(731000000 + ++k);
          else if ((x.data_type === "text" || x.data_type === "character varying") && TEXT_NAME.test(x.column_name) && !TEXT_NOT.test(x.column_name)) sentinel = `SENTINEL_${table}_${x.column_name}`;
          if (sentinel === null) continue;
          const where = idCol ? `"id" = '${id}'` : `"workspace_id" = '${f.w1}'`;
          try {
            await c.query(`UPDATE "${table}" SET "${x.column_name}" = $1 WHERE ${where}`, [sentinel]);
            const n = Number(sentinel);
            const forms = Number.isFinite(n) ? [sentinel, (n / 100).toFixed(2), String(n / 100)] : [sentinel];
            needles.push({ table, column: x.column_name, value: sentinel, forms });
          } catch { /* a check constraint or a narrower column type refuses this value: that column simply holds no sentinel */ }
        }
      }
    } finally { await c.end(); }
  }

  beforeAll(async () => {
    f = await buildFixture();
    await seedAll();
    // profit-relevant inputs on the original snapshot, so derived profit/margin figures can be searched for as well
    const rev = 917263.41, cogs = 372819.07, payroll = 827364.52, rent = 463728.96;
    await db.ownerFinancialSnapshot.create({ data: { id: randomUUID(), workspaceId: f.w1, businessId: f.bizA, periodStart: new Date("2026-02-01"), periodEnd: new Date("2026-02-28"), currency: "USD", revenue: rev, costOfGoods: cogs, payroll, rent, cashOnHand: 736455.63, totalDebtOutstanding: 645546.74, payables: 554637.85, dataConfidenceScore: 0.9, missingCriticalData: [] } as never });
    const profit = +(rev - cogs - payroll - rent).toFixed(2); const gross = +(rev - cogs).toFixed(2);
    derived.push({ table: "derived", column: "profit", value: String(profit), forms: [String(profit), String(Math.abs(profit))] }, { table: "derived", column: "gross_profit", value: String(gross), forms: [String(gross)] });
    const m = await addMember(f, "r8cm", { workspaceId: f.w1, role: "submitter", grant: "gep:task_assign_low_risk", locationIds: [f.locA], maxAmountCents: 100_000 });
    const w = await addMember(f, "r8cw", { workspaceId: f.w1, role: "submitter", locationIds: [f.locA], managerId: m.userId, maxAmountCents: 100_000 });
    const rv = await addMember(f, "r8crev", { workspaceId: f.w1, role: "submitter", grant: "gep:proof_review_low_risk", maxAmountCents: 100_000 });
    for (const u of [m, w, rv]) await db.membershipBusinessScope.create({ data: { id: randomUUID(), workspaceId: f.w1, userId: u.userId, businessId: f.bizA } as never });
    restricted = [m, w, rv, f.submitterA, f.approverA, f.verifierA];
  }, 180_000);
  afterAll(async () => { await f?.cleanup(); });

  const all = () => [...needles, ...derived];
  const hits = (text: string) => all().filter((n) => n.forms.some((x) => x.length >= 6 && text.includes(x)));

  it("seeded sentinels into a real set of financial tables, and scans real route populations", () => {
    expect(new Set(needles.map((n) => n.table)).size).toBeGreaterThanOrEqual(8);
    expect(GET_ROUTES.length).toBeGreaterThan(300);
    expect(POST_ROUTES.length).toBeGreaterThan(8);
  });

  let ownerReach = new Map<string, Set<string>>();
  it("positive control: the OWNER's payloads carry sentinels — records exactly which financial tables are reachable through an API payload", async () => {
    const ownerPayloads: string[] = [];
    for (const rel of GET_ROUTES) { const r = await call("GET", rel, f.owner1); if (r.status === 200) ownerPayloads.push(`GET ${rel}\n${r.text}`); }
    for (const rel of POST_ROUTES) { const r = await call("POST", rel, f.owner1); if (r.status === 200) ownerPayloads.push(`POST ${rel}\n${r.text}`); }
    ownerReach = new Map();
    for (const p of ownerPayloads) for (const n of hits(p)) { if (!ownerReach.has(n.table)) ownerReach.set(n.table, new Set()); ownerReach.get(n.table)!.add(p.split("\n")[0]); }
    if (process.env.R8_REACH_OUT) writeFileSync(process.env.R8_REACH_OUT, JSON.stringify({ seeded: [...new Set(needles.map((n) => n.table))], reached: [...ownerReach].map(([t, s]) => [t, [...s].slice(0, 4)]), owner200: ownerPayloads.length }, null, 1));
    expect(ownerReach.size).toBeGreaterThanOrEqual(2);
    expect(ownerReach.has("owner_financial_snapshots") || ownerReach.has("derived")).toBe(true);
  }, 600_000);

  it("no GET route and no read-like POST route returns any sentinel (raw, converted or derived) to an assigned-but-restricted identity", async () => {
    const leaks: string[] = []; let reached = 0;
    for (const as of restricted) {
      for (const rel of GET_ROUTES) { const r = await call("GET", rel, as); if (r.status === 200) reached += 1; for (const n of hits(r.text)) leaks.push(`${as.email} GET ${rel} (${r.status}) ${n.table}.${n.column}=${n.value}`); }
      for (const rel of POST_ROUTES) { const r = await call("POST", rel, as); if (r.status === 200) reached += 1; for (const n of hits(r.text)) leaks.push(`${as.email} POST ${rel} (${r.status}) ${n.table}.${n.column}=${n.value}`); }
    }
    expect(leaks).toEqual([]);
    expect(reached).toBeGreaterThan(0);
  }, 1_200_000);
});
