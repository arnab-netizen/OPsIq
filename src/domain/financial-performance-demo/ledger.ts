import type { DataFlag, DemoDataset, DemoInvoice, NormalisedInvoice } from "./types";

export const STALE_AFTER_DAYS = 14;

const DAY_MS = 86_400_000;

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Normalise raw invoices: remove exact duplicates, apply payments and credit notes,
 * handle currency without inventing rates, and attach data-quality flags.
 */
export function normaliseInvoices(data: DemoDataset): NormalisedInvoice[] {
  const customers = new Map(data.customers.map((c) => [c.id, c]));
  const seen = new Map<string, DemoInvoice>();
  const kept: { invoice: DemoInvoice; flags: DataFlag[] }[] = [];

  for (const invoice of data.invoices) {
    const key = `${invoice.customerId}|${invoice.number}`;
    const prior = seen.get(key);
    if (prior) {
      const identical =
        prior.amount === invoice.amount &&
        prior.issueDate === invoice.issueDate &&
        prior.currency === invoice.currency;
      if (identical) continue; // exact duplicate: dropped from totals, reported by duplicateIds()
      kept.push({ invoice, flags: ["NUMBER_CONFLICT"] });
      continue;
    }
    seen.set(key, invoice);
    kept.push({ invoice, flags: [] });
  }

  return kept.map(({ invoice, flags }) => {
    const out: DataFlag[] = [...flags];
    const customer = customers.get(invoice.customerId);
    let outstandingNative = round2(invoice.amount - invoice.paid - invoice.creditNotes);
    if (outstandingNative < 0) {
      out.push("OVERPAID");
      outstandingNative = 0;
    }
    if (invoice.paid > 0 && outstandingNative > 0) out.push("PARTIAL_PAYMENT");
    if (invoice.creditNotes > 0) out.push("CREDIT_NOTE_APPLIED");
    if (invoice.disputed) out.push("DISPUTED");

    let outstandingBase: number | null;
    if (invoice.currency === data.baseCurrency) {
      outstandingBase = outstandingNative;
    } else {
      const rate = data.fxRatesToBase[invoice.currency];
      if (typeof rate === "number" && rate > 0) {
        outstandingBase = round2(outstandingNative * rate);
        out.push("CURRENCY_CONVERTED_WITH_LEDGER_RATE");
      } else {
        outstandingBase = null;
        out.push("CURRENCY_UNCONVERTED");
      }
    }
    if (customer && customer.defaultCurrency !== invoice.currency) out.push("CURRENCY_MISMATCH");

    let daysOverdue: number | null = null;
    if (invoice.dueDate === null) out.push("MISSING_DUE_DATE");
    else daysOverdue = Math.max(0, daysBetween(invoice.dueDate, data.asOf));

    if (customer) {
      if (customer.contactEmail === null) out.push("MISSING_CONTACT");
      if (daysBetween(customer.lastSyncDate, data.asOf) > STALE_AFTER_DAYS) out.push("STALE_DATA");
    }
    return { invoice, outstandingNative, outstandingBase, daysOverdue, flags: out };
  });
}

/** Invoice ids removed as exact duplicates, so the demo can show what was excluded. */
export function duplicateIds(data: DemoDataset): string[] {
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const inv of data.invoices) {
    const key = `${inv.customerId}|${inv.number}|${inv.amount}|${inv.issueDate}|${inv.currency}`;
    if (seen.has(key)) dupes.push(inv.id);
    else seen.add(key);
  }
  return dupes;
}
