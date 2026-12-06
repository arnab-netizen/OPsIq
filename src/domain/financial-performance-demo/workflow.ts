import {
  CommunicationMode,
  CustomerMessageStatus,
  validateCustomerMessage,
  type MessageTemplate,
} from "@/domain/execution/customer-comms";
import {
  DelegatedTaskStatus,
  TaskActorRole,
  planTaskTransition,
  type TaskActor,
} from "@/domain/execution/delegated-task";
import { OutcomeStatus } from "@/domain/execution/learning-gate";
import { assessOutcome } from "@/domain/execution/outcome-assessment";
import type { RecommendedAction } from "./types";

const S = DelegatedTaskStatus;
export const OWNER_ID = "demo-owner";
export const STAFF_ID = "demo-staff";

export type DecisionState = "PROPOSED" | "APPROVED" | "REJECTED" | "DEFERRED";
export type Scenario = "RESOLVED" | "PARTIAL" | "NOT_RESOLVED";
export type DemoRole = "OWNER" | "EMPLOYEE";

export interface OutcomeRecord {
  readonly scenario: Scenario;
  readonly exposureBefore: number;
  readonly exposureAfter: number;
  readonly status: OutcomeStatus;
  /** Always true in this demo: the "measurement" is simulated, never a real ledger read. */
  readonly simulated: true;
}

export interface ActionRun {
  readonly actionId: string;
  readonly decision: DecisionState;
  readonly taskStatus: DelegatedTaskStatus | null;
  readonly proofAccepted: boolean;
  readonly outcome: OutcomeRecord | null;
}

export interface AuditEntry {
  readonly seq: number;
  readonly eventId: string;
  readonly actionId: string;
  readonly role: DemoRole;
  readonly type: DemoEvent["type"];
  readonly ok: boolean;
  readonly detail: string;
}

export interface DemoState {
  readonly runs: Readonly<Record<string, ActionRun>>;
  readonly log: readonly AuditEntry[];
}

export type DemoEvent =
  | { id: string; type: "DECIDE"; actionId: string; role: DemoRole; decision: Exclude<DecisionState, "PROPOSED"> }
  | { id: string; type: "ADVANCE"; actionId: string; role: DemoRole }
  | { id: string; type: "ACCEPT_PROOF"; actionId: string; role: DemoRole }
  | { id: string; type: "APPROVE_COMPLETE"; actionId: string; role: DemoRole }
  | { id: string; type: "MEASURE"; actionId: string; role: DemoRole; scenario: Scenario };

/** Event without its id, distributed over the union so each variant keeps its own fields. */
export type DemoEventInput = DemoEvent extends infer E ? (E extends { id: string } ? Omit<E, "id"> : never) : never;

/** Fixed happy path through the existing delegated-task state machine, with who performs each step. */
const PATH: readonly { to: DelegatedTaskStatus; role: DemoRole; label: string }[] = [
  { to: S.ASSIGNED, role: "OWNER", label: "Assign to staff" },
  { to: S.ACKNOWLEDGED, role: "EMPLOYEE", label: "Staff acknowledges" },
  { to: S.IN_PROGRESS, role: "EMPLOYEE", label: "Staff starts work" },
  { to: S.PROOF_REQUIRED, role: "OWNER", label: "Owner requires proof" },
  { to: S.PROOF_SUBMITTED, role: "EMPLOYEE", label: "Staff submits proof (simulated record)" },
  { to: S.COMPLETED_PENDING_REVIEW, role: "EMPLOYEE", label: "Staff marks work done" },
];

function actorFor(role: DemoRole): TaskActor {
  return role === "OWNER"
    ? { role: TaskActorRole.OWNER, isAssignee: false, canApproveCompletion: true, canReviewProof: true, canAssign: true }
    : { role: TaskActorRole.EMPLOYEE, isAssignee: true, canApproveCompletion: false, canReviewProof: false, canAssign: false };
}

export function initialState(actions: readonly RecommendedAction[]): DemoState {
  const runs: Record<string, ActionRun> = {};
  for (const a of actions) {
    runs[a.id] = { actionId: a.id, decision: "PROPOSED", taskStatus: null, proofAccepted: false, outcome: null };
  }
  return { runs, log: [] };
}

/** What the next permitted step is for a run, so the UI never encodes workflow rules. */
export function nextStep(run: ActionRun): { kind: "ADVANCE" | "ACCEPT_PROOF" | "APPROVE_COMPLETE" | "MEASURE" | "NONE" | "DECIDE"; role: DemoRole | null; label: string } {
  if (run.decision === "PROPOSED" || run.decision === "DEFERRED") return { kind: "DECIDE", role: "OWNER", label: "Owner decision required" };
  if (run.decision === "REJECTED") return { kind: "NONE", role: null, label: "Rejected by owner. No work created." };
  if (run.taskStatus === null) return { kind: "ADVANCE", role: "OWNER", label: "Create task" };
  if (run.outcome) return { kind: "NONE", role: null, label: "Outcome measured (simulated)" };
  if (run.taskStatus === S.APPROVED_COMPLETE) return { kind: "MEASURE", role: "OWNER", label: "Measure outcome (simulated)" };
  if (run.taskStatus === S.COMPLETED_PENDING_REVIEW) {
    return run.proofAccepted
      ? { kind: "APPROVE_COMPLETE", role: "OWNER", label: "Owner approves completion" }
      : { kind: "ACCEPT_PROOF", role: "OWNER", label: "Owner reviews and accepts proof" };
  }
  const idx = PATH.findIndex((p) => p.to === run.taskStatus);
  const step = PATH[idx + 1];
  return step ? { kind: "ADVANCE", role: step.role, label: step.label } : { kind: "NONE", role: null, label: "No further step" };
}

function entry(state: DemoState, e: DemoEvent, ok: boolean, detail: string): AuditEntry {
  return { seq: state.log.length + 1, eventId: e.id, actionId: e.actionId, role: e.role, type: e.type, ok, detail };
}

function withLog(state: DemoState, e: DemoEvent, ok: boolean, detail: string, run?: ActionRun): DemoState {
  const runs = run ? { ...state.runs, [run.actionId]: run } : state.runs;
  return { runs, log: [...state.log, entry(state, e, ok, detail)] };
}

/**
 * Apply one event. Every attempt is audited, denied attempts included.
 * Duplicate event ids are ignored, so a double click cannot double-apply.
 */
export function applyEvent(state: DemoState, e: DemoEvent, actions: readonly RecommendedAction[]): DemoState {
  if (state.log.some((l) => l.eventId === e.id)) return state;
  const run = state.runs[e.actionId];
  const action = actions.find((a) => a.id === e.actionId);
  if (!run || !action) return withLog(state, e, false, "Unknown action.");

  if (e.type === "DECIDE") {
    if (e.role !== "OWNER") return withLog(state, e, false, "Only the owner can approve, reject or defer a recommendation.");
    if (run.decision === "APPROVED" && e.decision !== "APPROVED") return withLog(state, e, false, "Approved decisions are locked.");
    if (run.taskStatus !== null) return withLog(state, e, false, "Work already started; decision is locked.");
    return withLog(state, e, true, `Owner ${e.decision.toLowerCase()} the recommendation.`, { ...run, decision: e.decision });
  }

  if (run.decision !== "APPROVED") return withLog(state, e, false, "Blocked: no owner approval on record.");

  if (e.type === "ADVANCE") {
    if (run.taskStatus === null) {
      if (e.role !== "OWNER") return withLog(state, e, false, "Only the owner creates the task.");
      return withLog(state, e, true, "Task created from the approved recommendation.", { ...run, taskStatus: S.DRAFT });
    }
    const idx = run.taskStatus === S.DRAFT ? -1 : PATH.findIndex((p) => p.to === run.taskStatus);
    const step = PATH[idx + 1];
    if (!step) return withLog(state, e, false, "No further step on this path.");
    const decision = planTaskTransition(run.taskStatus, step.to, actorFor(e.role), {
      actorUserId: e.role === "OWNER" ? OWNER_ID : STAFF_ID,
      performerUserId: STAFF_ID,
    });
    if (!decision.allowed) return withLog(state, e, false, decision.reason);
    if (e.role !== step.role) return withLog(state, e, false, `This step belongs to the ${step.role.toLowerCase()}.`);
    return withLog(state, e, true, `Task ${run.taskStatus} → ${step.to}.`, { ...run, taskStatus: step.to });
  }

  if (e.type === "ACCEPT_PROOF") {
    if (e.role !== "OWNER") return withLog(state, e, false, "Only the owner accepts proof.");
    if (run.taskStatus !== S.COMPLETED_PENDING_REVIEW) return withLog(state, e, false, "Proof can be reviewed only after staff mark the work done.");
    return withLog(state, e, true, "Owner accepted the proof record.", { ...run, proofAccepted: true });
  }

  if (e.type === "APPROVE_COMPLETE") {
    if (e.role !== "OWNER") return withLog(state, e, false, "Only the owner approves completion.");
    if (run.taskStatus !== S.COMPLETED_PENDING_REVIEW) return withLog(state, e, false, "Completion can be approved only after staff mark the work done.");
    const t = planTaskTransition(S.COMPLETED_PENDING_REVIEW, S.APPROVED_COMPLETE, actorFor("OWNER"), {
      proofRequired: true,
      proofCleared: run.proofAccepted,
      actorUserId: OWNER_ID,
      performerUserId: STAFF_ID,
    });
    if (!t.allowed) return withLog(state, e, false, t.reason);
    return withLog(state, e, true, "Completion approved after proof cleared.", { ...run, taskStatus: S.APPROVED_COMPLETE });
  }

  // MEASURE
  if (e.role !== "OWNER") return withLog(state, e, false, "Only the owner verifies outcomes.");
  if (run.taskStatus !== S.APPROVED_COMPLETE) return withLog(state, e, false, "Outcome can be measured only after approved completion.");
  const fraction = e.scenario === "RESOLVED" ? 1 : e.scenario === "PARTIAL" ? 0.5 : 0;
  const exposureAfter = Math.round(action.exposureBase * (1 - fraction));
  const resolvedShare = fraction;
  const status = assessOutcome({
    taskApprovedComplete: true,
    measurementWindowComplete: true,
    hasActualMetric: true,
    dataSourcePresent: true,
    ownerVerified: true,
    expectedMet: resolvedShare >= 1 ? true : resolvedShare === 0 ? false : null,
    partial: resolvedShare > 0 && resolvedShare < 1,
  });
  const outcome: OutcomeRecord = { scenario: e.scenario, exposureBefore: action.exposureBase, exposureAfter, status, simulated: true };
  return withLog(state, e, true, `Outcome ${status} (simulated).`, { ...run, outcome });
}

const DEMO_TEMPLATE: MessageTemplate = {
  templateId: "demo-payment-reminder",
  version: 1,
  approvedByOwnerId: OWNER_ID,
  validFrom: new Date("2026-01-01T00:00:00Z"),
  validUntil: new Date("2027-12-31T00:00:00Z"),
  allowedRoles: ["OWNER"],
  allowedChannels: ["email"],
  allowedCustomerSegments: ["standard"],
  editableByEmployee: false,
  maxEditableFields: 0,
  forbiddenClaims: ["guaranteed", "legal action"],
};

/** Policy check on a draft using the existing fail-closed customer-comms gate. Nothing is ever sent. */
export function checkDraft(action: RecommendedAction, ownerApproved: boolean): { status: CustomerMessageStatus; allowed: boolean; reason: string } {
  if (!action.draft) return { status: CustomerMessageStatus.BLOCKED_NO_TEMPLATE, allowed: false, reason: "No draft for this action." };
  return validateCustomerMessage({
    mode: ownerApproved ? CommunicationMode.TEMPLATE_ONLY : CommunicationMode.NO_CUSTOMER_COMMUNICATION,
    template: ownerApproved ? DEMO_TEMPLATE : null,
    message: action.draft,
    role: "OWNER",
    channel: "email",
    segment: "standard",
    boundaryAllowsRefundPromise: false,
    boundaryAllowsDiscount: false,
    now: new Date("2026-12-01T00:00:00Z"),
  });
}
