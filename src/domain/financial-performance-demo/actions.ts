import type {
  ActionKind,
  ClientProfitability,
  DemoDataset,
  NormalisedInvoice,
  RecommendedAction,
} from "./types";

function urgencyWeight(maxDaysOverdue: number): number {
  if (maxDaysOverdue > 90) return 1.5;
  if (maxDaysOverdue > 60) return 1.3;
  if (maxDaysOverdue > 30) return 1.15;
  return 1;
}

function draftFor(customerName: string, invoices: readonly NormalisedInvoice[]): string {
  const lines = invoices.map((n) => `- ${n.invoice.number}: ${n.outstandingNative} ${n.invoice.currency} outstanding`).join("\n");
  return `DRAFT, NOT SENT\n\nHello ${customerName},\n\nOur records show these invoices still open:\n${lines}\n\nIf anything here is already paid or in query, please tell us and we will correct our records. Otherwise we would be grateful for payment or a date you expect to pay.\n\nThank you.`;
}

/**
 * Prioritised actions combining receivables exposure, data quality and client profitability.
 * Every action requires owner approval; none sends anything.
 */
export function recommendActions(
  data: DemoDataset,
  invoices: readonly NormalisedInvoice[],
  profit: readonly ClientProfitability[],
): RecommendedAction[] {
  const out: Omit<RecommendedAction, "rank">[] = [];
  const profitBy = new Map(profit.map((p) => [p.customerId, p]));

  for (const c of data.customers) {
    const mine = invoices.filter((n) => n.invoice.customerId === c.id && n.outstandingNative > 0);
    const p = profitBy.get(c.id);
    const disputed = mine.filter((n) => n.flags.includes("DISPUTED"));
    const unblocked = mine.filter(
      (n) =>
        n.daysOverdue !== null &&
        n.daysOverdue > 0 &&
        n.outstandingBase !== null &&
        !n.flags.includes("DISPUTED") &&
        !n.flags.includes("STALE_DATA"),
    );
    const blocked = mine.filter((n) => n.flags.some((f) => f === "STALE_DATA" || f === "MISSING_DUE_DATE" || f === "CURRENCY_UNCONVERTED"));

    const push = (kind: ActionKind, title: string, exposure: number, weight: number, evidence: string[], draft: string | null) =>
      out.push({ id: `${kind}:${c.id}`, kind, customerId: c.id, title, exposureBase: exposure, score: Math.round(exposure * weight), evidence, draft });

    if (disputed.length > 0) {
      const exposure = disputed.reduce((s, n) => s + (n.outstandingBase ?? 0), 0);
      push("RESOLVE_DISPUTE", `Resolve dispute with ${c.name} before any chasing`, exposure, 1.2,
        disputed.map((n) => `${n.invoice.number} flagged disputed; credit notes applied ${n.invoice.creditNotes}; excluded from cash estimate`), null);
    }
    if (unblocked.length > 0) {
      const exposure = unblocked.reduce((s, n) => s + (n.outstandingBase ?? 0), 0);
      const maxDays = Math.max(...unblocked.map((n) => n.daysOverdue ?? 0));
      const weight = urgencyWeight(maxDays) * (p?.band === "healthy" ? 1 : 0.9);
      push("CHASE", `Contact ${c.name} about ${unblocked.length} overdue invoice(s)`, exposure, weight,
        [...unblocked.map((n) => `${n.invoice.number}: ${n.daysOverdue} days overdue, ${n.outstandingBase} outstanding${n.flags.includes("PARTIAL_PAYMENT") ? " (after partial payment)" : ""}`),
          `client margin band: ${p?.band ?? "unknown"}`],
        c.contactEmail ? draftFor(c.name, unblocked) : null);
    }
    if (blocked.length > 0 || c.contactEmail === null) {
      const exposure = blocked.reduce((s, n) => s + (n.outstandingBase ?? 0), 0);
      push("FIX_DATA", `Fix records for ${c.name} before relying on its numbers`, exposure, 0.8,
        [...blocked.map((n) => `${n.invoice.number}: ${n.flags.filter((f) => f === "STALE_DATA" || f === "MISSING_DUE_DATE" || f === "CURRENCY_UNCONVERTED").join(", ")}`),
          ...(c.contactEmail === null ? ["no contact email on record"] : [])], null);
    }
    if (p && (p.band === "thin" || p.band === "loss") && mine.length > 0) {
      push("REVIEW_TERMS", `Review terms with ${c.name}: margin ${p.marginPct}% and money outstanding`,
        mine.reduce((s, n) => s + (n.outstandingBase ?? 0), 0), 0.7,
        [`trailing revenue ${p.revenueBase}, delivery cost ${p.costBase}, margin ${p.marginPct}%`], null);
    }
  }
  return out
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .map((a, i) => ({ ...a, rank: i + 1 }));
}
