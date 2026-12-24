/**
 * Governed financial execution acceptance seed (SYNTHETIC DATA ONLY), in its OWN isolated workspace (so it never changes the
 * delegated-journey fixtures). Creates an owner, a staff delegate with a bounded spending ceiling, and an independent verifier,
 * plus a budget action with an owner-recorded exposure and one with NO recorded exposure, both assigned to the delegate.
 */
import "./lib/assert-test-database";
import { randomUUID } from "crypto";
import * as bcrypt from "bcryptjs";
import { FX, FX_WORKSPACE_ID, FX_BUSINESS_ID, FX_ACTION_KNOWN, FX_ACTION_UNKNOWN, FX_ACTION_PKG, FX_PKG_EXPOSURE_CENTS, FX_EXPOSURE_CENTS, FX_WORKER_CEILING_CENTS } from "../tests/browser/financial-execution-fixtures";


async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL not set");
  const { PrismaClient } = await import("../src/generated/prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: databaseUrl });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- seed script client (same convention as the delegated-journey seed)
  const prisma: any = new PrismaClient({ adapter: new PrismaPg(pool) });
  const now = new Date();
  const hashedPassword = bcrypt.hashSync(FX.owner.password, 10);
  for (const [key, u] of Object.entries(FX)) await prisma.user.upsert({ where: { id: u.userId }, update: { hashedPassword }, create: { id: u.userId, email: u.email, name: `SYNTHETIC ${key}`, hashedPassword, isActive: true, updatedAt: now } });
  await prisma.workspace.upsert({ where: { slug: "e2e-financial-execution" }, update: {}, create: { id: FX_WORKSPACE_ID, name: "SYNTHETIC financial execution", slug: "e2e-financial-execution", createdBy: FX.owner.userId, description: "Synthetic financial execution workspace" } });
  await prisma.clientAccount.upsert({ where: { id: FX_WORKSPACE_ID }, update: { status: "active" }, create: { id: FX_WORKSPACE_ID, workspaceId: FX_WORKSPACE_ID, name: "SYNTHETIC financial execution", status: "active", visibility: "internal", updatedAt: now } });
  for (const [u, role, limits] of [[FX.owner.userId, "owner", null], [FX.worker.userId, "submitter", { maxAmountCents: FX_WORKER_CEILING_CENTS }], [FX.verifier.userId, "approver", null]] as const) {
    await prisma.workspaceMembership.upsert({ where: { workspaceId_userId: { workspaceId: FX_WORKSPACE_ID, userId: u } }, update: { role, isActive: true, authorityLimits: limits ?? undefined }, create: { workspaceId: FX_WORKSPACE_ID, userId: u, role, addedBy: FX.owner.userId, isActive: true, authorityLimits: limits ?? undefined } });
  }
  await prisma.ownerBusiness.upsert({ where: { id: FX_BUSINESS_ID }, update: {}, create: { id: FX_BUSINESS_ID, workspaceId: FX_WORKSPACE_ID, name: "SYNTHETIC financial business", businessType: "generic_local_service", createdBy: FX.owner.userId } });
  const assign = (userId: string, role: string) => prisma.userRoleAssignment.upsert({
    where: { userId_role_scope_scopeId: { userId, role, scope: "workspace", scopeId: FX_WORKSPACE_ID } },
    update: { isActive: true, revokedAt: null },
    create: { id: randomUUID(), userId, role, scope: "workspace", scopeId: FX_WORKSPACE_ID, grantedBy: FX.owner.userId, isActive: true },
  });
  await assign(FX.owner.userId, "admin_or_portfolio_manager");
  await assign(FX.worker.userId, "analyst");
  await assign(FX.verifier.userId, "admin_or_portfolio_manager"); // a second manager: the independent verifier (it takes no part in the execution)
  // A-06: a business with no active sites is no longer open to every member, so the delegate is assigned the whole business explicitly
  // (the same grant an owner makes in the product). Financial authority is unchanged: the delegate keeps only the bounded ceiling above.
  await prisma.membershipBusinessScope.upsert({
    where: { userId_businessId: { userId: FX.worker.userId, businessId: FX_BUSINESS_ID } },
    update: {},
    create: { id: randomUUID(), workspaceId: FX_WORKSPACE_ID, userId: FX.worker.userId, businessId: FX_BUSINESS_ID, createdById: FX.owner.userId },
  });
  // Re-runnable: the packaged action's plan, packages and proofs from a previous run are cleared so its breakdown can be planned again.
  const pkgKey = `financial-action:${FX_ACTION_PKG}`;
  const priorPkgs = await prisma.delegatedTask.findMany({ where: { workspaceId: FX_WORKSPACE_ID, processExecutionTaskKey: pkgKey }, select: { id: true, workOrderId: true } });
  if (priorPkgs.length > 0) await prisma.proof.deleteMany({ where: { workspaceId: FX_WORKSPACE_ID, taskId: { in: priorPkgs.map((p: { id: string }) => p.id) } } });
  await prisma.delegatedTask.deleteMany({ where: { workspaceId: FX_WORKSPACE_ID, processExecutionTaskKey: pkgKey } });
  await prisma.processExecutionTask.deleteMany({ where: { workspaceId: FX_WORKSPACE_ID, taskKey: pkgKey } });
  const orders = [...new Set(priorPkgs.map((p: { workOrderId: string | null }) => p.workOrderId).filter((x: string | null): x is string => !!x))];
  if (orders.length > 0) await prisma.workOrder.deleteMany({ where: { workspaceId: FX_WORKSPACE_ID, id: { in: orders } } });
  // Re-runnable: clear outcomes recorded by a previous run so the actions start clean (the budget outcome store is keyed by the action's label).
  await prisma.fundedInitiativeOutcome.deleteMany({ where: { workspaceId: FX_WORKSPACE_ID, initiativeLabel: { startsWith: "budget-action:SYNTHETIC" } } });
  for (const [id, title, exposure] of [[FX_ACTION_KNOWN, "SYNTHETIC: renegotiate the supplier terms", BigInt(FX_EXPOSURE_CENTS)], [FX_ACTION_UNKNOWN, "SYNTHETIC: review the subscription spend", null], [FX_ACTION_PKG, "SYNTHETIC: consolidate the delivery contracts", BigInt(FX_PKG_EXPOSURE_CENTS)]] as const) {
    const data = { workspaceId: FX_WORKSPACE_ID, businessId: FX_BUSINESS_ID, sourceKey: `fx-${id}`, title, decisionType: "REDUCE", accountableRole: "owner", reviewInDays: 7, requiredProof: "supplier confirmation", expectedFinancialImpact: "SYNTHETIC", verificationMethod: "compare the next invoice", escalationPath: "owner", status: "assigned", assignedTo: FX.worker.userId, exposureCents: exposure, updatedAt: now };
    await prisma.ownerBudgetAction.upsert({ where: { id }, update: { status: "assigned", assignedTo: FX.worker.userId, exposureCents: exposure }, create: { id, ...data } });
    await prisma.ownerActionAssignment.upsert({
      where: { workspaceId_idempotencyKey: { workspaceId: FX_WORKSPACE_ID, idempotencyKey: `fx-${id}` } },
      update: { assignedTo: FX.worker.userId, status: "ASSIGNED" },
      create: { id: randomUUID(), workspaceId: FX_WORKSPACE_ID, businessId: FX_BUSINESS_ID, idempotencyKey: `fx-${id}`, actionId: id, actionDomain: "BUDGET", assignedTo: FX.worker.userId, assignedById: FX.owner.userId, createdBy: FX.owner.userId, updatedAt: now },
    });
  }
  // A real budget plan through the service path (no fake UI): the owner budget page only shows its execution tasks once a plan exists.
  if ((await prisma.budgetPeriod.count({ where: { workspaceId: FX_WORKSPACE_ID, businessId: FX_BUSINESS_ID } })) === 0) {
    const { createBudgetPeriod, recordSpendEntry } = await import("../src/services/owner-budget/budget.service");
    const period = await createBudgetPeriod(FX_BUSINESS_ID, { label: "Current period", periodStart: "2026-05-01", periodEnd: "2026-05-31", currency: "INR", approvedBudget: 100000, statutoryReserveRequired: 50000, ownerGoal: "growth" }, FX.owner.userId, FX_WORKSPACE_ID);
    await recordSpendEntry(FX_BUSINESS_ID, { periodId: period.id, label: "Payroll (committed)", category: "statutory_payroll_tax", amount: 420000, state: "committed", obligationKind: "payroll", dueInDays: 5, requestedByUserId: FX.owner.userId, ownerApprovalThreshold: 50000 }, FX.owner.userId, FX_WORKSPACE_ID);
  }
  console.log("[seed-e2e-financial-execution] SYNTHETIC financial actions, delegated ceiling and verifier roles ready");
  await pool.end();
  process.exit(0); // the budget service holds its own pool open
}
main().catch((e) => { console.error(e); process.exit(1); });
