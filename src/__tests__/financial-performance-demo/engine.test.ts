import { describe, it, expect } from "vitest";
import {
  SYNTHETIC_DATASET,
  analyse,
  buildForecast,
  normaliseInvoices,
  type DemoDataset,
  type DemoInvoice,
} from "@/domain/financial-performance-demo";

const model = analyse();
const byId = (id: string) => model.invoices.find((n) => n.invoice.id === id)!;

describe("ledger normalisation edge cases", () => {
  it("applies partial payments to the outstanding balance and flags them", () => {
    const n = byId("i-1001");
    expect(n.outstandingNative).toBe(8000);
    expect(n.flags).toContain("PARTIAL_PAYMENT");
  });

  it("applies credit notes and keeps disputed invoices flagged", () => {
    const n = byId("i-2001");
    expect(n.outstandingNative).toBe(7500);
    expect(n.flags).toEqual(expect.arrayContaining(["CREDIT_NOTE_APPLIED", "DISPUTED"]));
  });

  it("removes an exact duplicate once and reports it", () => {
    expect(model.invoices.find((n) => n.invoice.id === "i-3001-dup")).toBeUndefined();
    expect(model.duplicates).toEqual(["i-3001-dup"]);
    const brightside = model.invoices.filter((n) => n.invoice.customerId === "c-brightside");
    expect(brightside.reduce((s, n) => s + n.outstandingNative, 0)).toBe(7500);
  });

  it("keeps a same-number invoice with a different amount and flags the conflict instead of dropping it", () => {
    const conflict: DemoInvoice = { ...SYNTHETIC_DATASET.invoices[0], id: "i-1001-b", amount: 9999 };
    const data: DemoDataset = { ...SYNTHETIC_DATASET, invoices: [...SYNTHETIC_DATASET.invoices, conflict] };
    const out = normaliseInvoices(data).find((n) => n.invoice.id === "i-1001-b")!;
    expect(out.flags).toContain("NUMBER_CONFLICT");
  });

  it("flags stale customer data", () => {
    expect(byId("i-4001").flags).toContain("STALE_DATA");
    expect(byId("i-1001").flags).not.toContain("STALE_DATA");
  });

  it("flags missing due date and missing contact instead of guessing", () => {
    const n = byId("i-5001");
    expect(n.daysOverdue).toBeNull();
    expect(n.flags).toEqual(expect.arrayContaining(["MISSING_DUE_DATE", "MISSING_CONTACT"]));
  });

  it("never converts a currency without a ledger-supplied rate", () => {
    const eur = byId("i-4002");
    expect(eur.outstandingBase).toBeNull();
    expect(eur.flags).toContain("CURRENCY_UNCONVERTED");
    const gbp = byId("i-6001");
    expect(gbp.outstandingBase).toBe(6000);
    expect(gbp.flags).toContain("CURRENCY_CONVERTED_WITH_LEDGER_RATE");
  });

  it("flags an invoice whose currency differs from the customer's default", () => {
    expect(byId("i-6002").flags).toContain("CURRENCY_MISMATCH");
  });

  it("clamps an overpaid invoice at zero and flags it", () => {
    const over: DemoInvoice = { ...SYNTHETIC_DATASET.invoices[0], id: "i-over", number: "INV-OVER", paid: 99999 };
    const out = normaliseInvoices({ ...SYNTHETIC_DATASET, invoices: [over] })[0];
    expect(out.outstandingNative).toBe(0);
    expect(out.flags).toContain("OVERPAID");
  });
});

describe("cash estimate", () => {
  const f = model.forecast;
  it("excludes disputed, stale, unconvertible and undated invoices with a reason", () => {
    const reasons = Object.fromEntries(f.excluded.map((x) => [x.invoiceId, x.reason]));
    expect(reasons["i-2001"]).toBe("DISPUTED");
    expect(reasons["i-4001"]).toBe("STALE_DATA");
    expect(reasons["i-4002"]).toBe("STALE_DATA");
    expect(reasons["i-5001"]).toBe("MISSING_DUE_DATE");
    expect(f.rows.map((r) => r.invoiceId)).not.toEqual(expect.arrayContaining(["i-2001"]));
  });

  it("never presents overdue receivables as guaranteed recoverable cash", () => {
    const overdueIncluded = f.rows.reduce((s, r) => s + r.outstandingBase, 0);
    expect(f.expectedBase).toBeLessThan(overdueIncluded);
    expect(f.highBase).toBeLessThanOrEqual(overdueIncluded);
    expect(f.lowBase).toBeLessThanOrEqual(f.expectedBase);
    expect(f.expectedBase).toBeLessThanOrEqual(f.highBase);
    expect(f.disclaimer).toMatch(/not a guarantee/i);
    for (const r of f.rows) {
      expect(r.probability).toBeLessThan(1);
      expect(r.basis.length).toBeGreaterThan(0);
    }
  });

  it("is deterministic", () => {
    expect(buildForecast(SYNTHETIC_DATASET, normaliseInvoices(SYNTHETIC_DATASET))).toEqual(f);
  });
});

describe("client profitability reuses the existing core", () => {
  it("classifies by contribution margin", () => {
    const p = (id: string) => model.profit.find((x) => x.customerId === id)!;
    expect(p("c-brightside").band).toBe("loss");
    expect(p("c-northwind").band).toBe("healthy");
    expect(p("c-brightside").marginPct).toBeLessThan(0);
  });
});

describe("prioritised actions", () => {
  it("ranks uniquely, carries evidence, and never sends anything", () => {
    const ranks = model.actions.map((a) => a.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
    for (const a of model.actions) {
      expect(a.evidence.length).toBeGreaterThan(0);
      if (a.draft) expect(a.draft.startsWith("DRAFT, NOT SENT")).toBe(true);
    }
  });

  it("resolves the dispute before chasing it, and fixes bad records before relying on them", () => {
    const kinds = model.actions.filter((a) => a.customerId === "c-harbor").map((a) => a.kind);
    expect(kinds).toContain("RESOLVE_DISPUTE");
    expect(kinds).not.toContain("CHASE");
    expect(model.actions.some((a) => a.kind === "FIX_DATA" && a.customerId === "c-kestrel")).toBe(true);
    expect(model.actions.some((a) => a.kind === "FIX_DATA" && a.customerId === "c-ames")).toBe(true);
  });

  it("flags an unprofitable client with money outstanding for a terms review", () => {
    expect(model.actions.some((a) => a.kind === "REVIEW_TERMS" && a.customerId === "c-brightside")).toBe(true);
  });
});
