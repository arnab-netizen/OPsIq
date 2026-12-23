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
  owner1: Identity; owner2: Identity;
  /** Genuinely restricted identities (invited-member roles; NO owner capabilities). */
  approverA: Identity;   // membership "approver", scoped to site A (business A)
  submitterA: Identity;  // membership "submitter", scoped to site A
  submitterB: Identity;  // membership "submitter", scoped to site B (business B)
  verifierA: Identity;   // membership "submitter" + owner-granted gep:proof_review_low_risk
  revoked1: Identity;    // membership deactivated
  submitterW2: Identity; // W2 member, scoped to a W2 site
  tag: string;
  /** Records created by addMember/addLocation, removed by cleanup. */
  extra: { users: string[]; locations: string[] };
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
  const approverA = await identity(tag, "approverA"); const submitterA = await identity(tag, "submitterA");
  const submitterB = await identity(tag, "submitterB"); const verifierA = await identity(tag, "verifierA");
  const revoked1 = await identity(tag, "revoked1"); const submitterW2 = await identity(tag, "submitterW2");
  const member = (u: Identity, ws: string, role: string, isActive = true) =>
    db.workspaceMembership.create({ data: { id: randomUUID(), userId: u.userId, workspaceId: ws, role, isActive } });
  // Self-serve owner model: capabilities come from the workspace-scoped role assignment, narrowed by membership "owner".
  for (const [u, ws] of [[owner1, w1], [owner2, w2]] as const) {
    await member(u, ws, "owner");
    await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: u.userId, role: "admin_or_portfolio_manager", scope: "workspace", scopeId: ws, isActive: true } as never });
  }
  // Invited operational members: only their membership role grants capability (no OWNER_*), exactly as invitation creates them.
  await member(approverA, w1, "approver"); await member(submitterA, w1, "submitter"); await member(submitterB, w1, "submitter");
  await member(verifierA, w1, "submitter"); await member(revoked1, w1, "submitter", false); await member(submitterW2, w2, "submitter");
  await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: verifierA.userId, role: "gep:proof_review_low_risk", scope: "workspace", scopeId: w1, isActive: true } as never });
  const [bizA, bizB, bizC, bizD] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const biz = (id: string, ws: string, name: string, currency: string) => db.ownerBusiness.create({ data: { id, workspaceId: ws, name, currency, businessType: "services" } as never });
  await biz(bizA, w1, `W1-A-${tag}`, "USD"); await biz(bizB, w1, `W1-B-${tag}`, "GBP");
  await biz(bizC, w2, `W2-C-${tag}`, "EUR"); await biz(bizD, w2, `W2-D-${tag}`, "JPY");
  const locA = randomUUID(); const locB = randomUUID();
  const loc = (id: string, ws: string, businessId: string, name: string) => db.workspaceLocation.create({ data: { id, workspaceId: ws, businessId, name, status: "ACTIVE" } as never });
  await loc(locA, w1, bizA, `W1-A-site-${tag}`); await loc(locB, w1, bizB, `W1-B-site-${tag}`);
  const locC = randomUUID();
  await loc(locC, w2, bizC, `W2-C-site-${tag}`);
  const scope = (u: Identity, ws: string, locationId: string) => db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: ws, userId: u.userId, locationId } as never });
  await scope(approverA, w1, locA); await scope(submitterA, w1, locA); await scope(verifierA, w1, locA); await scope(submitterB, w1, locB); await scope(submitterW2, w2, locC);

  const extra = { users: [] as string[], locations: [] as string[] };
  const cleanup = async () => {
    const users = [owner1, owner2, approverA, submitterA, submitterB, verifierA, revoked1, submitterW2].map((u) => u.userId).concat(extra.users);
    await db.auditEvent.deleteMany({ where: { actorId: { in: users } } }).catch(() => undefined);
    await db.delegatedTask.deleteMany({ where: { workspaceId: { in: [w1, w2] } } }).catch(() => undefined);
    await db.processExecutionTask.deleteMany({ where: { workspaceId: { in: [w1, w2] } } }).catch(() => undefined);
    const ws = [w1, w2];
    const tables = ["userRoleAssignment", "stockItem", "auditEvent", "membershipLocationScope", "workspaceLocation", "ownerBusiness", "session", "workspaceMembership"] as const;
    for (const t of tables) {
      const where = t === "session" || t === "userRoleAssignment" ? { userId: { in: users } } : { workspaceId: { in: ws } };
      await (db as never as Record<string, { deleteMany: (a: unknown) => Promise<unknown> }>)[t].deleteMany({ where }).catch(() => undefined);
    }
    await db.workspace.deleteMany({ where: { id: { in: ws } } }).catch(() => undefined);
    await db.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
  };
  return { w1, w2, bizA, bizB, bizC, bizD, locA, locB, owner1, owner2, approverA, submitterA, submitterB, verifierA, revoked1, submitterW2, tag, extra, cleanup };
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

/** Add a genuinely restricted member through the same tables invitation uses (role, optional owner-granted gep: permission, site scopes, reporting line, authority cap). */
export async function addMember(
  f: Fixture, label: string,
  o: { workspaceId: string; role: "submitter" | "approver"; grant?: string; locationIds?: string[]; managerId?: string; maxAmountCents?: number },
): Promise<Identity> {
  const id = await identity(f.tag, label);
  f.extra.users.push(id.userId);
  await db.workspaceMembership.create({ data: { id: randomUUID(), userId: id.userId, workspaceId: o.workspaceId, role: o.role, isActive: true, ...(o.managerId ? { managerId: o.managerId } : {}), ...(o.maxAmountCents !== undefined ? { authorityLimits: { maxAmountCents: o.maxAmountCents } } : {}) } as never });
  if (o.grant) await db.userRoleAssignment.create({ data: { id: randomUUID(), userId: id.userId, role: o.grant, scope: "workspace", scopeId: o.workspaceId, isActive: true } as never });
  for (const locationId of o.locationIds ?? []) await db.membershipLocationScope.create({ data: { id: randomUUID(), workspaceId: o.workspaceId, userId: id.userId, locationId } as never });
  return id;
}

/** Add an active site to a business (a second site in the same business is what same-business cross-location tests need). */
export async function addLocation(f: Fixture, workspaceId: string, businessId: string, name: string): Promise<string> {
  const id = randomUUID();
  await db.workspaceLocation.create({ data: { id, workspaceId, businessId, name: `${name}-${f.tag}`, status: "ACTIVE" } as never });
  f.extra.locations.push(id);
  return id;
}
