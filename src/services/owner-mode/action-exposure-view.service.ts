/**
 * Owner view of one governed action's financial exposure: where the figure came from, in what currency, which delegated ceilings and
 * standing-instruction ceilings apply to it, the approval state, and — when something blocks execution — the plain reason and the
 * owner's resolution. Read-only; reuses the records the approval/finance/budget/process backbone already keeps (no second source of truth).
 * Process tasks take their exposure from the server-recorded costEstimate they already carry, so the owner records nothing for them.
 */
import { db } from "@/lib/db";
import { ValidationError } from "@/infra/errors";
import { exposureCentsFromCostEstimate, evaluateApprovalBinding } from "@/domain/owner-mode/approval-execution-binding";
import { readApprovalGrant } from "@/services/owner-mode/approval-routing.service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ExposureSource = "owner_recorded" | "task_cost_estimate" | "not_established";
export interface ExposureBlock { code: string; message: string; resolution: string }
export interface ActionExposureView {
  kind: "finance" | "budget" | "process";
  actionId: string;
  businessId: string;
  /** The business's currency; every figure below is in it (ceilings are compared only when unambiguous). */
  currency: string;
  exposureCents: string | null;
  source: ExposureSource;
  recordedAt: string | null;
  recordedBy: string | null;
  delegatedCeilings: Array<{ userId: string; maxAmountCents: string; expiresAt: string; scope: "this_business" | "all_businesses"; comparable: boolean }>;
  standingCeilings: Array<{ instructionId: string; scope: string; maxAmount: number | null; validUntil: string | null; withinCeiling: boolean | null }>;
  latestApproval: { status: string; amountCents: string | null; decidedAt: string | null } | null;
  blocked: ExposureBlock[];
}

export async function getGovernedActionExposureView(input: { workspaceId: string; actionId: string }): Promise<ActionExposureView> {
  const { workspaceId, actionId } = input;
  let kind: ActionExposureView["kind"] | null = null;
  let businessId: string | null = null;
  let exposure: bigint | null = null;
  let source: ExposureSource = "not_established";
  let recordedAt: Date | null = null;
  let recordedBy: string | null = null;
  let scopePrefix = "";
  let bindingBlock: ExposureBlock | null = null;

  if (UUID_RE.test(actionId)) {
    const fin = await db.ownerFinanceAction.findFirst({ where: { id: actionId, workspaceId }, select: { businessId: true, exposureCents: true, exposureRecordedAt: true, exposureRecordedBy: true } });
    if (fin) { kind = "finance"; businessId = fin.businessId; exposure = fin.exposureCents ?? null; recordedAt = fin.exposureRecordedAt; recordedBy = fin.exposureRecordedBy; scopePrefix = "finance."; source = exposure === null ? "not_established" : "owner_recorded"; }
    if (!kind) {
      const bud = await db.ownerBudgetAction.findFirst({ where: { id: actionId, workspaceId }, select: { businessId: true, exposureCents: true, exposureRecordedAt: true, exposureRecordedBy: true } });
      if (bud) { kind = "budget"; businessId = bud.businessId; exposure = bud.exposureCents ?? null; recordedAt = bud.exposureRecordedAt; recordedBy = bud.exposureRecordedBy; scopePrefix = "budget."; source = exposure === null ? "not_established" : "owner_recorded"; }
    }
  }
  if (!kind) {
    const t = await db.processExecutionTask.findFirst({ where: { workspaceId, taskKey: actionId } });
    if (t && t.businessId) {
      kind = "process"; businessId = t.businessId; scopePrefix = "process.";
      try { exposure = exposureCentsFromCostEstimate(t.costEstimate ?? null); } catch { exposure = null; }
      source = exposure === null ? "not_established" : "task_cost_estimate";
      if (t.status === "APPROVED") {
        const check = evaluateApprovalBinding(
          { workspaceId: t.workspaceId, businessId: t.businessId, taskKey: t.taskKey, executionRoute: t.executionRoute, approvalLevel: t.approvalLevel, requiredEvidence: t.requiredEvidence, costEstimate: t.costEstimate ?? null },
          { approvedExposureCents: t.approvedExposureCents ?? null, approvedAt: t.approvedAt ?? null, approvedByUserId: t.approvedByUserId ?? null, approvalBindingHash: t.approvalBindingHash ?? null },
        );
        if (!check.ok) bindingBlock = { code: check.code, message: check.reason, resolution: "Review the exposure shown here, then choose “Approve again” on the task." };
      }
    }
  }
  if (!kind || !businessId) throw new ValidationError("The subject is not a governed action in this workspace.");

  const business = await db.ownerBusiness.findFirst({ where: { id: businessId, workspaceId }, select: { currency: true } });
  const currencies = await db.ownerBusiness.findMany({ where: { workspaceId, isActive: true }, select: { currency: true }, distinct: ["currency"] });
  const mixed = currencies.length > 1;

  const now = Date.now();
  const members = await db.workspaceMembership.findMany({ where: { workspaceId, isActive: true, suspendedAt: null, offboardedAt: null, role: { not: "owner" } }, select: { userId: true, authorityLimits: true } });
  const delegatedCeilings = (members as Array<{ userId: string; authorityLimits: unknown }>).flatMap((m) => {
    const g = readApprovalGrant(m.authorityLimits);
    if (!g || Date.parse(g.expiresAt) <= now) return [];
    if (g.businessId && g.businessId !== businessId) return [];
    return [{ userId: m.userId, maxAmountCents: String(g.maxAmountCents), expiresAt: g.expiresAt, scope: (g.businessId ? "this_business" : "all_businesses") as "this_business" | "all_businesses", comparable: !(mixed && !g.businessId) }];
  });

  const instructions = await db.ownerStandingInstruction.findMany({ where: { workspaceId, businessId, status: "active", scope: { startsWith: scopePrefix } }, orderBy: { createdAt: "desc" } });
  const standingCeilings = (instructions as Array<{ id: string; scope: string; maxAmount: number | null; validUntil: Date | null }>)
    .filter((i) => !i.validUntil || i.validUntil.getTime() > now)
    .map((i) => ({ instructionId: i.id, scope: i.scope, maxAmount: i.maxAmount ?? null, validUntil: i.validUntil ? i.validUntil.toISOString() : null,
      withinCeiling: i.maxAmount == null ? null : exposure === null ? false : Number(exposure) / 100 <= i.maxAmount }));

  const approval = await db.ownerApprovalRequest.findFirst({ where: { workspaceId, actionId }, orderBy: { createdAt: "desc" }, select: { status: true, amountCents: true, decidedAt: true } });

  const blocked: ExposureBlock[] = [];
  if (bindingBlock) blocked.push(bindingBlock);
  if (exposure === null) {
    blocked.push(kind === "process"
      ? { code: "EXPOSURE_NOT_ESTABLISHED", message: "No cost estimate is recorded for this task, so nothing can be delegated or handled automatically within a ceiling.", resolution: "Record the cost estimate on the task; until then the decision stays with you." }
      : { code: "EXPOSURE_NOT_ESTABLISHED", message: "The financial exposure of this action has not been recorded, so no delegated or standing ceiling can cover it.", resolution: "Record the exposure here (in the business's currency)." });
  }
  if (mixed && delegatedCeilings.some((c: { comparable: boolean }) => !c.comparable)) {
    blocked.push({ code: "CURRENCY_NOT_COMPARABLE", message: "This workspace's businesses use different currencies, so an all-business approval ceiling cannot be compared with this exposure.", resolution: "Scope the delegated approval to this business, or decide it yourself." });
  }
  if (exposure !== null) {
    for (const c of standingCeilings) if (c.withinCeiling === false) blocked.push({ code: "STANDING_CEILING_EXCEEDED", message: `The exposure is above the ceiling of your standing instruction “${c.scope}”, so it is not handled automatically.`, resolution: "Decide this one yourself, or raise the standing instruction's ceiling." });
  }

  return {
    kind, actionId, businessId, currency: business?.currency ?? "UNKNOWN",
    exposureCents: exposure === null ? null : exposure.toString(), source,
    recordedAt: recordedAt ? recordedAt.toISOString() : null, recordedBy,
    delegatedCeilings, standingCeilings,
    latestApproval: approval ? { status: approval.status, amountCents: approval.amountCents == null ? null : approval.amountCents.toString(), decidedAt: approval.decidedAt ? approval.decidedAt.toISOString() : null } : null,
    blocked,
  };
}
