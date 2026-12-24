/** Pure negative controls for the financial projection: classification fails closed, the family/key namespace has one writer, and the money currency has no write path. */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { classifyFinancialCommitment } from "@/domain/owner-mode/financial-action-commitment";
import { isFinancialLinkIdentity, financialTaskKey, FINANCIAL_TASK_FAMILY } from "@/services/owner-mode/financial-process-link.service";
import { approvalBindingHash, evaluateApprovalBinding } from "@/domain/owner-mode/approval-execution-binding";

const SRC = join(process.cwd(), "src");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === "generated" || n === "__tests__" ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
const files = walk(SRC);

describe("financial commitment classification (fails closed)", () => {
  it("only explicitly non-committing codes may run with an unknown exposure; unknown, empty and unrecognised codes do not", () => {
    expect(classifyFinancialCommitment("BUDGET", "INVESTIGATE")).toBe("NON_COMMITTING");
    expect(classifyFinancialCommitment("FINANCE", "FINREC_FIX_CURRENCY")).toBe("NON_COMMITTING");
    for (const c of ["REDUCE", "INCREASE", "REALLOCATE", "APPROVE", "", null, undefined, "investigate", "NEW_TYPE"]) expect(classifyFinancialCommitment("BUDGET", c as never)).toBe("COMMITTING_OR_UNCLASSIFIED");
    for (const c of ["FINREC_MANAGE_PAYABLES", "FINREC_REDUCE_DEBT_PRESSURE", "REC_A", ""]) expect(classifyFinancialCommitment("FINANCE", c)).toBe("COMMITTING_OR_UNCLASSIFIED");
    // a budget code is not a finance code and vice versa
    expect(classifyFinancialCommitment("FINANCE", "INVESTIGATE")).toBe("COMMITTING_OR_UNCLASSIFIED");
    expect(classifyFinancialCommitment("BUDGET", "FINREC_FIX_CURRENCY")).toBe("COMMITTING_OR_UNCLASSIFIED");
  });
});

describe("financial task identity", () => {
  it("the family and key prefix are recognised", () => {
    expect(isFinancialLinkIdentity(FINANCIAL_TASK_FAMILY, "cp:x")).toBe(true);
    expect(isFinancialLinkIdentity("CASH_PROFIT", financialTaskKey("a"))).toBe(true);
    expect(isFinancialLinkIdentity("CASH_PROFIT", "cp:x")).toBe(false);
  });
  it("no source file other than the link service names the financial family or key namespace", () => {
    const offenders = files.filter((f) => /["'`]FINANCIAL_ACTION["'`]|["'`]financial-action:/.test(readFileSync(f, "utf8"))).map((f) => relative(SRC, f)).sort();
    expect(offenders).toEqual(["services/owner-mode/financial-process-link.service.ts"]);
  });
  it("the money currency of a business has no update path (an approved minor-unit amount cannot silently change meaning)", () => {
    const writers = files.filter((f) => /ownerBusiness\.(update|updateMany|upsert)\(/.test(readFileSync(f, "utf8")));
    for (const f of writers) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/ownerBusiness\.(?:update|updateMany|upsert)\(\{[\s\S]*?\n\s{2}\}\)/g)) expect(m[0], relative(SRC, f)).not.toMatch(/\bcurrency\b/);
    }
  });
});

describe("approval binding covers scope, identity, exposure, route, level and evidence", () => {
  const base = { workspaceId: "w", businessId: "b", taskKey: financialTaskKey("a"), executionRoute: "CREATE_MANAGER_TASK", approvalLevel: "MANAGER_APPROVAL_REQUIRED", requiredEvidence: ["e1", "e2"], costEstimate: "10.00" };
  const rec = { approvedExposureCents: BigInt(1000), approvedAt: new Date(), approvedByUserId: "u", approvalBindingHash: approvalBindingHash(base, BigInt(1000)) };
  it("an unchanged plan is current", () => expect(evaluateApprovalBinding(base, rec).ok).toBe(true));
  it.each([
    ["workspace", { workspaceId: "w2" }], ["business", { businessId: "b2" }], ["source identity", { taskKey: financialTaskKey("z") }],
    ["route", { executionRoute: "CREATE_STAFF_TASK" }], ["level", { approvalLevel: "AUTO_ALLOWED" }], ["evidence", { requiredEvidence: ["e1"] }],
    ["exposure", { costEstimate: "10.01" }], ["unknown exposure", { costEstimate: null }],
  ])("a change of %s is refused", (_n, change) => expect(evaluateApprovalBinding({ ...base, ...change } as never, rec).ok).toBe(false));
});
