/**
 * Delegated-execution journey seed (SYNTHETIC DATA ONLY). Creates five loginable personas in one isolated test workspace:
 * owner (management), supervisor (owner-granted bounded approval authority), worker (assigned work), a second worker
 * (non-assignee), and an independent verifier (owner-granted proof-review permission). No persona is a platform admin and
 * none holds more than its intended least-privilege access. Used only by the journey spec.
 */
import "./lib/assert-test-database";
import * as bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { J, J_WORKSPACE_ID, J_BUSINESS_ID, J_ACTION_ROUTINE, J_ACTION_FINANCE, J_TASK_RESUBMIT, J_TASK_REJECT, J_TASK_REASSIGN, J_PROCESS_TASK_KEY, J_PROCESS_TASK_ID, J_SUPERVISOR_CEILING_CENTS } from "../tests/browser/delegated-journey-fixtures";

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL not set");
  const { PrismaClient } = await import("../src/generated/prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: databaseUrl });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pre-existing untyped fixture client (seed script)
  const prisma: any = new PrismaClient({ adapter: new PrismaPg(pool) });
  const hashedPassword = bcrypt.hashSync(J.owner.password, 10);
  const now = new Date();

  for (const [key, p] of Object.entries(J)) {
    await prisma.user.upsert({ where: { id: p.userId }, update: { hashedPassword }, create: { id: p.userId, email: p.email, name: `SYNTHETIC ${key}`, hashedPassword, isActive: true, updatedAt: now } });
  }
  await prisma.workspace.upsert({ where: { slug: "e2e-delegated-journey" }, update: {}, create: { id: J_WORKSPACE_ID, name: "SYNTHETIC delegated journey", slug: "e2e-delegated-journey", createdBy: J.owner.userId, description: "Synthetic journey workspace" } });
  // owner_action_outcomes.workspaceId references client_accounts(id): same UUID as the workspace (pattern of scripts/seed-private-owner.ts).
  await prisma.clientAccount.upsert({
    where: { id: J_WORKSPACE_ID },
    update: { status: "active" },
    create: { id: J_WORKSPACE_ID, workspaceId: J_WORKSPACE_ID, name: "SYNTHETIC delegated journey", status: "active", visibility: "internal", updatedAt: new Date() },
  });
  const grant = { approvalGrant: { domains: ["OPERATIONS"], businessId: null, expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(), maxAmountCents: J_SUPERVISOR_CEILING_CENTS } };
  const members = [
    { u: J.owner.userId, role: "owner", managerId: null, authorityLimits: null },
    { u: J.supervisor.userId, role: "approver", managerId: J.owner.userId, authorityLimits: grant },
    { u: J.worker.userId, role: "submitter", managerId: J.supervisor.userId, authorityLimits: null },
    { u: J.worker2.userId, role: "submitter", managerId: J.supervisor.userId, authorityLimits: null },
    { u: J.verifier.userId, role: "approver", managerId: J.owner.userId, authorityLimits: null },
    { u: J.owner2.userId, role: "owner", managerId: null, authorityLimits: null },
  ];
  for (const m of members) {
    await prisma.workspaceMembership.upsert({
      where: { workspaceId_userId: { workspaceId: J_WORKSPACE_ID, userId: m.u } },
      update: { role: m.role, isActive: true, managerId: m.managerId, authorityLimits: m.authorityLimits ?? undefined },
      create: { workspaceId: J_WORKSPACE_ID, userId: m.u, role: m.role, addedBy: J.owner.userId, isActive: true, managerId: m.managerId, authorityLimits: m.authorityLimits ?? undefined },
    });
  }
  // Owner capabilities come from the same workspace-scoped role assignment signup writes; the verifier's authority is the owner-granted proof-review permission.
  const assign = async (userId: string, role: string) => prisma.userRoleAssignment.upsert({
    where: { userId_role_scope_scopeId: { userId, role, scope: "workspace", scopeId: J_WORKSPACE_ID } },
    update: { isActive: true, revokedAt: null },
    create: { id: randomUUID(), userId, role, scope: "workspace", scopeId: J_WORKSPACE_ID, grantedBy: J.owner.userId, isActive: true },
  });
  await assign(J.owner.userId, "admin_or_portfolio_manager");
  await assign(J.verifier.userId, "gep:proof_review_low_risk");
  await assign(J.supervisor.userId, "gep:task_assign_low_risk");
  await assign(J.supervisor.userId, "gep:approve_routine_completion");
  await assign(J.owner2.userId, "admin_or_portfolio_manager");

  await prisma.ownerBusiness.upsert({ where: { id: J_BUSINESS_ID }, update: {}, create: { id: J_BUSINESS_ID, workspaceId: J_WORKSPACE_ID, name: "SYNTHETIC journey business", businessType: "generic_local_service", createdBy: J.owner.userId } });
  for (const [actionId, domain] of [[J_ACTION_ROUTINE, "OPERATIONS"], [J_ACTION_FINANCE, "FINANCE"]] as const) {
    await prisma.ownerActionAssignment.upsert({
      where: { workspaceId_idempotencyKey: { workspaceId: J_WORKSPACE_ID, idempotencyKey: `journey-${actionId}` } },
      update: { businessId: J_BUSINESS_ID, assignedTo: J.worker.userId, status: "ASSIGNED" },
      create: { id: randomUUID(), workspaceId: J_WORKSPACE_ID, businessId: J_BUSINESS_ID, idempotencyKey: `journey-${actionId}`, actionId, actionDomain: domain, assignedTo: J.worker.userId, assignedById: J.owner.userId, createdBy: J.owner.userId, updatedAt: now },
    });
  }
  for (const [taskId, title, n] of [[J_TASK_RESUBMIT, "SYNTHETIC: wipe down and photograph the prep area", 1], [J_TASK_REJECT, "SYNTHETIC: record the fridge temperature log", 2], [J_TASK_REASSIGN, "SYNTHETIC: restock the dry-goods shelf", 3]] as const) {
    const reqId = `d5000000-0000-0000-0000-00000000000${n}`;
    await prisma.proofRequirement.upsert({ where: { id: reqId }, update: {}, create: { id: reqId, workspaceId: J_WORKSPACE_ID, taskId, proofType: "photo", requiredFields: ["note"], riskLevel: "LOW", reviewerRole: "owner" } });
    await prisma.delegatedTask.upsert({
      where: { id: taskId },
      update: { status: "ASSIGNED", assignedUserId: J.worker.userId },
      create: { id: taskId, workspaceId: J_WORKSPACE_ID, title, description: "Synthetic task seeded for the delegated-execution journey", status: "ASSIGNED", proofRequirementId: reqId, assignedUserId: J.worker.userId, assignedRole: "submitter", createdByUserId: J.owner.userId, updatedAt: now },
    });
    await prisma.proof.upsert({
      where: { id: `d6000000-0000-0000-0000-00000000000${n}` },
      update: { status: "PENDING_SUBMISSION", submittedByUserId: null, reviewedByUserId: null, fileHash: null },
      create: { id: `d6000000-0000-0000-0000-00000000000${n}`, workspaceId: J_WORKSPACE_ID, businessId: J_BUSINESS_ID, taskId, proofRequirementId: reqId, proofType: "photo", status: "PENDING_SUBMISSION", updatedAt: now },
    });
  }
  // SYNTHETIC approved process work the supervisor breaks down (no money attached; two evidence requirements split across packages).
  const ptData = { workspaceId: J_WORKSPACE_ID, businessId: J_BUSINESS_ID, taskKey: J_PROCESS_TASK_KEY, sourceFamily: "CASH_PROFIT", sourceFindingKey: "synthetic_closing_checklist", executionRoute: "CREATE_STAFF_TASK", actionOwner: "STAFF", approvalLevel: "AUTO_ALLOWED", status: "PROPOSED", requiredEvidence: ["closing checklist photo", "till reconciliation note"], evidenceRefs: [], completionCriteria: "SYNTHETIC: both closing steps evidenced and accepted.", reassessmentTrigger: "SYNTHETIC: re-evaluate after the observation window.", riskIfIgnored: "SYNTHETIC: closing errors persist.", ownerVisibleSummary: "SYNTHETIC: standardise the closing routine", severity: "MEDIUM", priorityRank: 1, expectedBenefit: "SYNTHETIC: fewer closing errors", baselineMetricName: "synthetic_closing_errors_per_week", baselineValue: 6, targetMetricName: "synthetic_closing_errors_per_week", targetValue: 2, verificationWindowDays: 0, updatedAt: now };
  await prisma.processExecutionTask.upsert({ where: { workspaceId_taskKey: { workspaceId: J_WORKSPACE_ID, taskKey: J_PROCESS_TASK_KEY } }, update: { status: "PROPOSED", actionOwner: "STAFF", workStartedAt: null, completedAt: null, completedByUserId: null, completedByRole: null, outcomeId: null, outcomeRecordedAt: null, reassessmentId: null, evidenceRefs: [] }, create: { id: J_PROCESS_TASK_ID, ...ptData } });
  console.log("[seed-e2e-delegated-journey] SYNTHETIC personas, business, assignments, tasks and proof contracts ready");
  await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
