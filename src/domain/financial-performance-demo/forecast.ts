import type { DataFlag, DemoDataset, Forecast, ForecastRow, NormalisedInvoice } from "./types";

export const FORECAST_DISCLAIMER =
  "Estimate, not a guarantee. Overdue receivables are not treated as recoverable cash. Rates below are illustrative assumptions, not measured collection rates, and must be replaced with the business's own payment history before any reliance.";

/** Illustrative 30-day collection probability by lateness. Assumption, not a benchmark. */
export function baseProbability(daysOverdue: number): number {
  if (daysOverdue <= 0) return 0.85;
  if (daysOverdue <= 30) return 0.7;
  if (daysOverdue <= 60) return 0.5;
  if (daysOverdue <= 90) return 0.3;
  return 0.15;
}

const BEHAVIOUR_FACTOR = { on_time: 1.1, slow: 0.8, unknown: 1 } as const;

const EXCLUSION_ORDER: readonly DataFlag[] = [
  "DISPUTED",
  "STALE_DATA",
  "CURRENCY_UNCONVERTED",
  "MISSING_DUE_DATE",
];

/**
 * 30-day cash estimate. Excludes rather than guesses where evidence is missing:
 * disputed, stale, unconvertible-currency and undated invoices never enter the number.
 */
export function buildForecast(data: DemoDataset, invoices: readonly NormalisedInvoice[], horizonDays = 30): Forecast {
  const customers = new Map(data.customers.map((c) => [c.id, c]));
  const rows: ForecastRow[] = [];
  const excluded: { invoiceId: string; amountBase: number | null; reason: DataFlag }[] = [];

  for (const n of invoices) {
    if (n.outstandingNative <= 0) continue;
    const reason = EXCLUSION_ORDER.find((f) => n.flags.includes(f));
    if (reason) {
      excluded.push({ invoiceId: n.invoice.id, amountBase: n.outstandingBase, reason });
      continue;
    }
    if (n.outstandingBase === null || n.daysOverdue === null) continue;
    const customer = customers.get(n.invoice.customerId);
    const behaviour = customer?.paymentBehaviour ?? "unknown";
    const probability = Math.min(0.95, Math.round(baseProbability(n.daysOverdue) * BEHAVIOUR_FACTOR[behaviour] * 100) / 100);
    const expectedBase = Math.round(n.outstandingBase * probability * 100) / 100;
    rows.push({
      invoiceId: n.invoice.id,
      customerId: n.invoice.customerId,
      outstandingBase: n.outstandingBase,
      probability,
      expectedBase,
      lowBase: Math.round(expectedBase * 0.5 * 100) / 100,
      highBase: Math.round(Math.min(n.outstandingBase, expectedBase * 1.4) * 100) / 100,
      basis: [
        `${n.daysOverdue} days past due (rule: lateness band)`,
        `customer payment behaviour: ${behaviour}`,
        `outstanding after payments and credit notes: ${n.outstandingBase}`,
        ...n.flags.filter((f) => f === "PARTIAL_PAYMENT" || f === "CREDIT_NOTE_APPLIED").map((f) => `adjusted: ${f}`),
      ],
    });
  }
  const sum = (pick: (r: ForecastRow) => number) => Math.round(rows.reduce((s, r) => s + pick(r), 0) * 100) / 100;
  return {
    horizonDays,
    rows,
    expectedBase: sum((r) => r.expectedBase),
    lowBase: sum((r) => r.lowBase),
    highBase: sum((r) => r.highBase),
    excluded,
    disclaimer: FORECAST_DISCLAIMER,
  };
}
