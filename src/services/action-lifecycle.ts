import { withEffectiveActionFields } from "@/services/actions/engagement-actions";
import { db } from "@/lib/db";
import { NotFoundError, ValidationError, ConflictError } from "@/infra/errors";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { logger } from "@/infra/logger";
import { triggerReEvaluation } from "@/services/re-evaluation";
import { blockerReasonPatch } from "@/domain/execution/action-metadata";
import { compareAndSetAction } from "@/services/action-store";
import type { Action } from "@/generated/prisma/client";
import type { CanonicalAuthContext } from "@/lib/canonical-route-enforcement";

// ─── Action Lifecycle States ──────────────────────────────────────────────────

export type ActionLifecycleState = "draft" | "created" | "in_progress" | "blocked" | "completed" | "verified" | "cancelled";

export interface ActionStateTransition {
  from: ActionLifecycleState;
  to: ActionLifecycleState;
  requiredContext?: Record<string, unknown>;
  requiresEvidence?: boolean;
  requiresReviewer?: boolean;
}

/** The fields the enforcement rules inspect; any Action row (plus derived fields) satisfies it. */
export interface ActionRuleSubject {
  status?: string | null;
  blockerReason?: string | null;
  evidence?: readonly unknown[] | string | null;
  originalPriority?: string | null;
  priority?: string | null;
  [key: string]: unknown;
}

export interface EnforcementRule {
  ruleId: string;
  name: string;
  check: (action: ActionRuleSubject) => boolean;
  error: string;
}

// ─── State Machine Definition ──────────────────────────────────────────────────

const STATE_MACHINE: Record<ActionLifecycleState, ActionLifecycleState[]> = {
  draft: ["created", "in_progress", "blocked", "cancelled"],
  created: ["in_progress", "blocked", "cancelled"],
  in_progress: ["blocked", "completed", "created"],
  blocked: ["in_progress", "created", "cancelled"],
  completed: ["verified"],
  verified: [],
  cancelled: [],
};

// ─── Enforcement Rules ──────────────────────────────────────────────────────

export const ENFORCEMENT_RULES: EnforcementRule[] = [
  {
    ruleId: "action.evidence.required.completed",
    name: "Completion requires evidence",
    check: (action) => {
      if (action.status === "completed") {
        return !!action.evidence && action.evidence.length > 0;
      }
      return true;
    },
    error: "Cannot complete action without evidence",
  },
  {
    ruleId: "action.blocker.required.blocked",
    name: "Blocked status requires reason",
    check: (action) => {
      if (action.status === "blocked") {
        return !!action.blockerReason && action.blockerReason.trim().length > 0;
      }
      return true;
    },
    error: "Blocked actions must include a reason",
  },
  {
    ruleId: "action.priority.preservation",
    name: "Critical priority preserved during execution",
    check: (action) => {
      if (action.originalPriority === "critical") {
        return action.priority === "critical";
      }
      return true;
    },
    error: "Critical priority actions cannot be deprioritized",
  },
  {
    ruleId: "action.version.conflict",
    name: "Optimistic locking prevents concurrent modifications",
    check: () => true,
    error: "Action was modified by another process",
  },
];

// ─── Lifecycle Service ──────────────────────────────────────────────────────

export async function validateStateTransition(
  currentState: ActionLifecycleState,
  nextState: ActionLifecycleState
): Promise<void> {
  const allowedStates = STATE_MACHINE[currentState];

  if (!allowedStates) {
    throw new ValidationError(`Unknown action state: ${currentState}`);
  }

  if (!allowedStates.includes(nextState)) {
    throw new ValidationError(
      `Invalid action state transition: ${currentState} → ${nextState}. ` +
        `Allowed states from ${currentState}: ${allowedStates.join(", ")}`
    );
  }
}

/**
 * Rule ids that read state the Action model does not persist. "action.evidence.required.completed"
 * reads `action.evidence`, but Action has no evidence column or relation, so the rule can never be
 * satisfied server-side (deferred defect: where action evidence lives is an open owner decision).
 */
export const UNSATISFIABLE_ACTION_RULE_IDS = ["action.evidence.required.completed"] as const;

export async function enforceActionRules(
  action: ActionRuleSubject,
  options?: { skipRuleIds?: readonly string[] }
): Promise<string[]> {
  const violations: string[] = [];
  const skip = new Set(options?.skipRuleIds ?? []);

  for (const rule of ENFORCEMENT_RULES) {
    if (skip.has(rule.ruleId)) continue;
    try {
      if (!rule.check(action)) {
        violations.push(`[${rule.ruleId}] ${rule.error}`);
      }
    } catch (error) {
      violations.push(`[${rule.ruleId}] Rule check failed: ${error}`);
    }
  }

  return violations;
}

export async function transitionActionState(
  actionId: string,
  nextState: ActionLifecycleState,
  context: {
    authContext?: Pick<CanonicalAuthContext, "session">;
    actorId?: string;
    reason?: string;
    evidence?: string;
    reviewerId?: string;
    workspaceId: string;
  }
): Promise<Action> {
  const resolvedActorId = context.authContext?.session?.user?.id || context.actorId;
  if (!resolvedActorId) {
    throw new Error("Either authContext or actorId must be provided");
  }
  const action = await db.action.findUnique({
    where: { id: actionId, engagement: { workspaceId: context.workspaceId } },
    include: { engagement: true },
  });

  if (!action) {
    throw new NotFoundError("Action", actionId);
  }

  const currentState = (action.status as ActionLifecycleState) || "created";

  // Validate transition is allowed
  await validateStateTransition(currentState, nextState);

  // Enforce transition-specific rules
  if (nextState === "completed") {
    if (!context.evidence) {
      throw new ValidationError(
        "Evidence is required to complete an action"
      );
    }
  }

  if (nextState === "verified") {
    if (!context.reviewerId) {
      throw new ValidationError(
        "A reviewer ID is required to verify an action"
      );
    }
  }

  if (nextState === "blocked") {
    if (!context.reason) {
      throw new ValidationError(
        "A reason is required to block an action"
      );
    }
  }

  // Update action state: one compare-and-set statement on the version read above. Action has no
  // blocker-reason / verified-by columns: only the metadata.blockerReason key is patched (kept while
  // blocked, cleared otherwise) and the reviewer is recorded on the audit event below.
  const updatedAction = await compareAndSetAction(db, {
    actionId,
    workspaceId: context.workspaceId,
    expectedVersion: action.version,
    columns: {
      status: nextState,
      ...(nextState === "completed" ? { completedAt: new Date() } : {}),
      ...(nextState === "verified" ? { verifiedAt: new Date() } : {}),
    },
    metadata: blockerReasonPatch(nextState, nextState === "blocked" ? context.reason ?? null : null),
  });
  if (!updatedAction) {
    throw new ConflictError("Action has been modified by another process", { code: "OPTIMISTIC_LOCK_FAILED" });
  }

  // Emit audit event for state transition
  await emitAuditEvent({
    eventName: AUDIT_EVENTS.ACTION_UPDATED,
    actorId: resolvedActorId,
    entityType: "action",
    entityId: actionId,
    workspaceId: action.engagement.workspaceId,
    payload: {
      engagementId: action.engagementId,
      transition: `${currentState} → ${nextState}`,
      reason: context.reason,
      evidence: !!context.evidence,
      reviewer: context.reviewerId,
    },
    visibility: "internal",
  });

  // Trigger re-evaluation based on state transition. The Action row has no priority column: the effective
  // priority is the linked recommendation's (services/actions/engagement-actions.ts).
  const [effective] = await withEffectiveActionFields(context.workspaceId, [action]);
  if (nextState === "blocked" && effective.priority === "critical") {
    await triggerReEvaluation({
      changeType: "unresolved_critical_blocker",
      entityType: "action",
      entityId: actionId,
      engagementId: action.engagementId,
      workspaceId: action.engagement.workspaceId,
      severity: "critical",
      description: `Critical action blocked: ${action.title}. Reason: ${context.reason}`,
      triggeredBy: resolvedActorId,
    });
  }

  logger.info("Action state transitioned", {
    actionId,
    engagementId: action.engagementId,
    from: currentState,
    to: nextState,
  });

  return updatedAction;
}

export async function getActionsByEngagementAndState(
  engagementId: string,
  state: ActionLifecycleState,
  workspaceId: string
): Promise<Action[]> {
  // Action has neither a priority nor a dueDate column (Prisma rejects such an orderBy). Order by dueAt in the
  // database, then by the effective (linked recommendation) priority, most urgent first, keeping the dueAt order within a priority.
  const rows: Action[] = await db.action.findMany({
    where: {
      engagementId,
      status: state,
      engagement: { workspaceId },
    },
    orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
  });
  const withPriority = await withEffectiveActionFields(workspaceId, rows);
  const rank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  return withPriority
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (rank[x.a.priority] ?? 4) - (rank[y.a.priority] ?? 4) || x.i - y.i)
    .map(({ a }) => a);
}

export async function getActionsByState(state: ActionLifecycleState, workspaceId: string): Promise<Action[]> {
  return db.action.findMany({
    where: {
      status: state,
      engagement: { workspaceId },
    },
    include: { engagement: { select: { id: true, code: true, title: true } } },
  });
}

export async function countActionsByEngagementState(
  engagementId: string,
  workspaceId: string
): Promise<Record<ActionLifecycleState, number>> {
  // Verify engagement exists and belongs to workspace
  const engagement = await db.engagement.findUnique({
    where: { id: engagementId, workspaceId },
  });
  if (!engagement) {
    throw new Error("Engagement not found");
  }

  const states: ActionLifecycleState[] = [
    "created",
    "in_progress",
    "blocked",
    "completed",
    "verified",
    "cancelled",
  ];
  const counts: Record<ActionLifecycleState, number> = {
    draft: 0,
    created: 0,
    in_progress: 0,
    blocked: 0,
    completed: 0,
    verified: 0,
    cancelled: 0,
  };

  for (const state of states) {
    const count = await db.action.count({
      where: {
        engagementId,
        status: state,
        engagement: { workspaceId },
      },
    });
    counts[state] = count;
  }

  return counts;
}

export function getStateTransitionRules(currentState: ActionLifecycleState): ActionLifecycleState[] {
  return STATE_MACHINE[currentState] || [];
}

export function isStateTerminal(state: ActionLifecycleState): boolean {
  const allowedTransitions = STATE_MACHINE[state] || [];
  return allowedTransitions.length === 0;
}
