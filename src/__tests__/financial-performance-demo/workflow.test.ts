import { describe, it, expect } from "vitest";
import { CustomerMessageStatus } from "@/domain/execution/customer-comms";
import { OutcomeStatus } from "@/domain/execution/learning-gate";
import {
  analyse,
  applyEvent,
  checkDraft,
  initialState,
  nextStep,
  type DemoEventInput,
  type DemoState,
} from "@/domain/financial-performance-demo";

const { actions } = analyse();
const chase = actions.find((a) => a.kind === "CHASE")!;

function run(events: DemoEventInput[], start?: DemoState): DemoState {
  let s = start ?? initialState(actions);
  events.forEach((e, i) => {
    s = applyEvent(s, { ...e, id: `t-${s.log.length}-${i}` } as never, actions);
  });
  return s;
}
const id = chase.id;
const approve: DemoEventInput = { type: "DECIDE", actionId: id, role: "OWNER", decision: "APPROVED" };
const adv = (role: "OWNER" | "EMPLOYEE"): DemoEventInput => ({ type: "ADVANCE", actionId: id, role });

function toPendingReview(): DemoState {
  return run([approve, adv("OWNER"), adv("OWNER"), adv("EMPLOYEE"), adv("EMPLOYEE"), adv("OWNER"), adv("EMPLOYEE"), adv("EMPLOYEE")]);
}

describe("owner approval boundary", () => {
  it("refuses any work before the owner approves, and audits the refusal", () => {
    const s = run([adv("OWNER")]);
    expect(s.runs[id].taskStatus).toBeNull();
    expect(s.log.at(-1)).toMatchObject({ ok: false });
  });

  it("refuses an employee decision", () => {
    const s = run([{ ...approve, role: "EMPLOYEE" }]);
    expect(s.runs[id].decision).toBe("PROPOSED");
  });

  it("creates no work from a rejected recommendation", () => {
    const s = run([{ ...approve, decision: "REJECTED" }, adv("OWNER")]);
    expect(s.runs[id].taskStatus).toBeNull();
    expect(nextStep(s.runs[id]).kind).toBe("NONE");
  });

  it("ignores a duplicate event id, so a double click cannot double-apply", () => {
    const first = applyEvent(initialState(actions), { ...approve, id: "dup-1" } as never, actions);
    const again = applyEvent(first, { ...approve, id: "dup-1" } as never, actions);
    expect(again).toBe(first);
  });

  it("locks the decision once work has started", () => {
    const s = run([approve, adv("OWNER"), { ...approve, decision: "REJECTED" }]);
    expect(s.runs[id].decision).toBe("APPROVED");
  });
});

describe("execution, proof and completion", () => {
  it("uses the existing task machine and blocks completion until proof is accepted", () => {
    const pending = toPendingReview();
    expect(pending.runs[id].taskStatus).toBe("COMPLETED_PENDING_REVIEW");
    const early = run([{ type: "APPROVE_COMPLETE", actionId: id, role: "OWNER" }], pending);
    expect(early.runs[id].taskStatus).toBe("COMPLETED_PENDING_REVIEW");
    expect(early.log.at(-1)?.detail).toMatch(/proof/i);
    const done = run(
      [{ type: "ACCEPT_PROOF", actionId: id, role: "OWNER" }, { type: "APPROVE_COMPLETE", actionId: id, role: "OWNER" }],
      pending,
    );
    expect(done.runs[id].taskStatus).toBe("APPROVED_COMPLETE");
  });

  it("refuses a step taken by the wrong role", () => {
    const s = run([approve, adv("OWNER"), adv("OWNER"), adv("OWNER")]);
    expect(s.runs[id].taskStatus).toBe("ASSIGNED");
    expect(s.log.at(-1)?.ok).toBe(false);
  });
});

describe("outcome measurement", () => {
  const completed = () =>
    run(
      [{ type: "ACCEPT_PROOF", actionId: id, role: "OWNER" }, { type: "APPROVE_COMPLETE", actionId: id, role: "OWNER" }],
      toPendingReview(),
    );

  it("cannot measure before approved completion", () => {
    const s = run([{ type: "MEASURE", actionId: id, role: "OWNER", scenario: "RESOLVED" }], toPendingReview());
    expect(s.runs[id].outcome).toBeNull();
  });

  it("separates task completion from outcome and always labels the result simulated", () => {
    const ok = run([{ type: "MEASURE", actionId: id, role: "OWNER", scenario: "RESOLVED" }], completed());
    expect(ok.runs[id].outcome).toMatchObject({ status: OutcomeStatus.VERIFIED_SUCCESS, simulated: true, exposureAfter: 0 });
    const partial = run([{ type: "MEASURE", actionId: id, role: "OWNER", scenario: "PARTIAL" }], completed());
    expect(partial.runs[id].outcome?.status).toBe(OutcomeStatus.PARTIAL_SUCCESS);
    const failed = run([{ type: "MEASURE", actionId: id, role: "OWNER", scenario: "NOT_RESOLVED" }], completed());
    expect(failed.runs[id].outcome?.status).toBe(OutcomeStatus.VERIFIED_FAILURE);
    expect(failed.runs[id].outcome?.exposureAfter).toBe(chase.exposureBase);
  });
});

describe("customer message gate", () => {
  it("blocks the draft until the owner approves and never sends", () => {
    expect(checkDraft(chase, false).allowed).toBe(false);
    const approved = checkDraft(chase, true);
    expect(approved.status).toBe(CustomerMessageStatus.ALLOWED);
    expect(chase.draft?.startsWith("DRAFT, NOT SENT")).toBe(true);
  });
});
