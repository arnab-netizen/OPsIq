/**
 * Task-type registry for governed finance/budget actions (pure; no database). The mapping is derived only from the action's recorded
 * classification; an unrecognised classification maps to nothing, so a task-type-restricted delegate fails closed.
 */
import { describe, it, expect } from "vitest";
import { FINANCE_REC_TEMPLATES } from "@/domain/owner-finance/recommendations";
import {
  classifyFinancialCommitment, financialActionTaskTypes, isRecognisedFinancialClassification, NON_COMMITTING_FINANCIAL_TASK_TYPE,
} from "@/domain/owner-mode/financial-action-commitment";
import { permittedFinancialTaskType } from "@/services/owner-mode/financial-task-type-authority.service";
import { assertWithinDelegatedAuthority } from "@/services/execution/task-assignment.service";

const BUDGET_DECISIONS = ["APPROVE", "BLOCK", "PAUSE", "REDUCE", "INCREASE", "REALLOCATE", "INVESTIGATE", "DEFER", "ESCALATE", "COLLECT_EVIDENCE"];
const FINANCE_CODES = [...new Set(Object.values(FINANCE_REC_TEMPLATES).map((t) => t.recommendationCode))];
const NON_COMMITTING_FINANCE = ["FINREC_FIX_CURRENCY", "FINREC_IMPROVE_DATA_QUALITY", "FINREC_CONFIRM_BANK_BALANCE", "FINREC_COLLECT_RECEIVABLES"];

describe("financial action task types", () => {
  it("every recommendation the finance engine can produce, and every budget decision type, is recognised", () => {
    expect(FINANCE_CODES.length).toBeGreaterThan(10);
    for (const c of FINANCE_CODES) expect(isRecognisedFinancialClassification("FINANCE", c), c).toBe(true);
    for (const c of BUDGET_DECISIONS) expect(isRecognisedFinancialClassification("BUDGET", c), c).toBe(true);
  });

  it("registry drift guard: every code the commitment classifier treats as NON_COMMITTING is a recognised code of its own kind", () => {
    for (const c of NON_COMMITTING_FINANCE) { expect(isRecognisedFinancialClassification("FINANCE", c), c).toBe(true); expect(classifyFinancialCommitment("FINANCE", c)).toBe("NON_COMMITTING"); }
    for (const c of ["INVESTIGATE", "COLLECT_EVIDENCE", "BLOCK"]) { expect(isRecognisedFinancialClassification("BUDGET", c), c).toBe(true); expect(classifyFinancialCommitment("BUDGET", c)).toBe("NON_COMMITTING"); }
  });

  it("unrecognised, empty, mis-cased, padded-wrong-kind and prototype-property codes map to NO task type (fail closed)", () => {
    for (const bad of [null, undefined, "", "   ", "REC_A", "finrec_collect_receivables", "FIN_HIGH_RECEIVABLES", "toString", "__proto__", "constructor"]) {
      expect(financialActionTaskTypes("FINANCE", bad), String(bad)).toEqual([]);
      expect(financialActionTaskTypes("BUDGET", bad), String(bad)).toEqual([]);
    }
    expect(financialActionTaskTypes("FINANCE", "BLOCK")).toEqual([]); // a budget decision is not a finance recommendation
    expect(financialActionTaskTypes("BUDGET", "FINREC_COLLECT_RECEIVABLES")).toEqual([]);
  });

  it("a non-committing action accepts its own code or process_correction; a committing one accepts only its own code", () => {
    expect(financialActionTaskTypes("FINANCE", "FINREC_COLLECT_RECEIVABLES")).toEqual(["FINREC_COLLECT_RECEIVABLES", NON_COMMITTING_FINANCIAL_TASK_TYPE]);
    expect(financialActionTaskTypes("FINANCE", "FINREC_REDUCE_FIXED_COST")).toEqual(["FINREC_REDUCE_FIXED_COST"]);
    expect(financialActionTaskTypes("BUDGET", "INVESTIGATE")).toEqual(["INVESTIGATE", "process_correction"]);
    expect(financialActionTaskTypes("BUDGET", "REDUCE")).toEqual(["REDUCE"]);
  });

  it("permittedFinancialTaskType uses the member's ACTUAL list; an empty list yields no type (and no restriction is applied by the canonical check)", () => {
    expect(permittedFinancialTaskType(["process_correction"], "FINANCE", "FINREC_COLLECT_RECEIVABLES")).toBe("process_correction");
    expect(permittedFinancialTaskType(["process_correction"], "FINANCE", "FINREC_REDUCE_FIXED_COST")).toBeNull();
    expect(permittedFinancialTaskType(["wash"], "BUDGET", "REDUCE")).toBeNull();
    expect(permittedFinancialTaskType([], "BUDGET", "REDUCE")).toBeNull();
    expect(permittedFinancialTaskType(null, "BUDGET", "REDUCE")).toBeNull();
  });

  it("through the canonical check: restricted -> refused unless a permitted type matched; empty list unrestricted; admin/owner never task-type restricted; a non-empty list is never read as empty", () => {
    const check = (role: string, list: string[], kind: "FINANCE" | "BUDGET", code: string) =>
      () => assertWithinDelegatedAuthority({ role, allowedTaskTypes: list, authorityLimits: null }, permittedFinancialTaskType(list, kind, code), null);
    expect(check("member", ["wash"], "FINANCE", "FINREC_COLLECT_RECEIVABLES")).toThrow();
    expect(check("member", ["wash"], "FINANCE", "REC_A")).toThrow();
    expect(check("member", ["process_correction"], "FINANCE", "FINREC_COLLECT_RECEIVABLES")).not.toThrow();
    expect(check("member", ["process_correction"], "FINANCE", "FINREC_REDUCE_FIXED_COST")).toThrow();
    expect(check("member", ["FINREC_REDUCE_FIXED_COST"], "FINANCE", "FINREC_REDUCE_FIXED_COST")).not.toThrow();
    expect(check("member", [], "FINANCE", "REC_A")).not.toThrow();
    expect(check("admin", ["wash"], "FINANCE", "REC_A")).not.toThrow();
    expect(check("owner", ["wash"], "BUDGET", "NOPE")).not.toThrow();
  });
});
