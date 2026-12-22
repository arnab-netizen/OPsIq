/**
 * Two-workspace isolation fixture for A-08 acceptance tests (disposable local PostgreSQL only).
 *
 * Real: sessions (rows + cookie lookup), policy context from real membership, canonical route enforcement, route
 * handlers, services, database. Stubbed: only the cookie jar (which session token the "browser" presents).
 *
 *   W1: businesses A and B     owner1 (owner), manager1 (manager, authorized for A only through its site), staff1
 *   W2: businesses C and D     owner2 (owner)
 * Every record is identifiable by name (`W1-A-...`) so any leak is visible in an assertion message.
 */
import { randomUUID } from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";

/** Which session token the stubbed browser cookie jar presents. The test file wires this into the next/headers mock. */
export const cookieHolder: { token: string | undefined } = { token: undefined };

export interface Identity { userId: string; token: string; email: string }
export interface Fixture {
  w1: string; w2: string;
  bizA: string; bizB: string; bizC: string; bizD: string;
  locA: string; locB: string;
  owner1: Identity; owner2: Identity; manager1: Identity; staff1: Identity;
  tag: string;
  cleanup: () => Promise<void>;
}

async function identity(tag: string, label: string): Promise<Identity> {
  const userId = randomUUID(); const token = `iso-${tag}-${label}-${randomUUID()}`; const email = `iso-${tag}-${label}@example.com`;
  await db.user.create({ data: { id: userId, email, isActive: true, updatedAt: new Date() } });
  await db.session.create({ data: { id: randomUUID(), token, userId, expiresAt: new Date(Date.now() + 3600_000) } });
  return { userId, token, email };
}

export async function buildFixture(): Promise<Fixture> {
  const tag = randomUUID().slice(0, 8);
  const w1 = randomUUID(); const w2 = randomUUID();
  await db.workspace.create({ data: { id: w1, name: `W1 ${tag}`, slug: `iso-w1-${tag}` } });
  await db.workspace.create({ data: { id: w2, name: `W2 ${tag}`, slug: `iso-w2-${tag}` } });
  const owner1 = await identity(tag, "owner1"); const owner2 = await identity(tag, "owner2");
  const manager1 = await identity(tag, "manager1"); const staff1 = await identity(tag, "staff1");
  const m = async (u: Identity, ws: string, role: string) => {
    await db.workspaceMembership.create({ data: { id: randomUUID(), userId: u.userId, workspaceId: ws, role, isActive: true } });
    // The self-serve model: capabilities come from the workspace-scoped role assignment, narrowed by the membership role.
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u.userId, role: "admin_or_portfolio_manager", scope: "workspace", scopeId: ws, isActive: true } as never });
  };
  await m(owner1, w1, "owner"); await m(owner2, w2, "owner"); await m(manager1, w1, "manager"); await m(staff1, w1, "staff");
  const [bizA, bizB, bizC, bizD] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const biz = (id: string, ws: string, name: string, currency: string) => db.ownerBusiness.create({ data: { id, workspaceId: ws, name, currency, businessType: "services" } as never });
  await biz(bizA, w1, `W1-A-${tag}`, "USD"); await biz(bizB, w1, `W1-B-${tag}`, "GBP");
  await biz(bizC, w2, `W2-C-${tag}`, "EUR"); await biz(bizD, w2, `W2-D-${tag}`, "JPY");
  const locA = randomUUID(); const locB = randomUUID();
  const loc = (id: string, ws: string, businessId: string, name: string) => db.workspaceLocation.create({ data: { id, workspaceId: ws, businessId, name, status: "ACTIVE" } as never });
  await loc(locA, w1, bizA, `W1-A-site-${tag}`); await loc(locB, w1, bizB, `W1-B-site-${tag}`);
  await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: w1, userId: manager1.userId, locationId: locA } as never });

  const cleanup = async () => {
    const users = [owner1, owner2, manager1, staff1].map((u) => u.userId);
    const ws = [w1, w2];
    const tables = ["userRoleAssignment", "stockItem", "auditEvent", "membershipLocationScope", "workspaceLocation", "ownerBusiness", "session", "workspaceMembership"] as const;
    for (const t of tables) {
      const where = t === "session" || t === "userRoleAssignment" ? { userId: { in: users } } : { workspaceId: { in: ws } };
      await (db as never as Record<string, { deleteMany: (a: unknown) => Promise<unknown> }>)[t].deleteMany({ where }).catch(() => undefined);
    }
    await db.workspace.deleteMany({ where: { id: { in: ws } } }).catch(() => undefined);
    await db.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
  };
  return { w1, w2, bizA, bizB, bizC, bizD, locA, locB, owner1, owner2, manager1, staff1, tag, cleanup };
}

/** Call a real App Router handler as the given identity (the cookie jar presents that session token). */
export async function callRoute(
  modulePath: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", as: Identity | null,
  opts: { path: string; body?: unknown; params?: Record<string, string> },
) {
  cookieHolder.token = as?.token;
  const mod = await import(/* @vite-ignore */ modulePath);
  const req = new NextRequest(`http://localhost${opts.path}`, {
    method,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body), headers: { "content-type": "application/json" } } : {}),
  });
  const res: Response = await mod[method](req, { params: Promise.resolve(opts.params ?? {}) });
  let json: unknown = null; try { json = await res.clone().json(); } catch { /* no body */ }
  return { status: res.status, json: json as Record<string, unknown> | null };
}
