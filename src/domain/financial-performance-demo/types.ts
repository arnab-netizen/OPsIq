/**
 * Synthetic financial-performance demonstration: shared types.
 * Everything in this module group is SYNTHETIC. No production data, no network, no persistence.
 */
export type CurrencyCode = "USD" | "EUR" | "GBP";

export interface DemoCustomer {
  readonly id: string;
  readonly name: string;
  readonly defaultCurrency: CurrencyCode;
  /** Date the (simulated) ledger snapshot for this customer was last refreshed, ISO yyyy-mm-dd. */
  readonly lastSyncDate: string;
  readonly contactEmail: string | null;
  /** Observed payment behaviour from settled history (synthetic). */
  readonly paymentBehaviour: "on_time" | "slow" | "unknown";
}

export interface DemoInvoice {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly currency: CurrencyCode;
  readonly amount: number;
  readonly paid: number;
  readonly creditNotes: number;
  readonly disputed: boolean;
}

export interface DemoTimeEntry {
  readonly customerId: string;
  readonly hours: number;
  readonly costRatePerHour: number;
}

export interface DemoDataset {
  readonly asOf: string;
  readonly baseCurrency: CurrencyCode;
  /** Only rates that the (synthetic) ledger actually supplies. Missing currency = unconvertible. */
  readonly fxRatesToBase: Readonly<Partial<Record<CurrencyCode, number>>>;
  readonly customers: readonly DemoCustomer[];
  readonly invoices: readonly DemoInvoice[];
  readonly timeEntries: readonly DemoTimeEntry[];
  /** Trailing-period revenue per customer used for margin (synthetic). */
  readonly trailingRevenue: Readonly<Record<string, number>>;
}

export type DataFlag =
  | "DUPLICATE_REMOVED"
  | "NUMBER_CONFLICT"
  | "OVERPAID"
  | "CURRENCY_UNCONVERTED"
  | "CURRENCY_CONVERTED_WITH_LEDGER_RATE"
  | "CURRENCY_MISMATCH"
  | "MISSING_DUE_DATE"
  | "MISSING_CONTACT"
  | "STALE_DATA"
  | "DISPUTED"
  | "PARTIAL_PAYMENT"
  | "CREDIT_NOTE_APPLIED";

export interface NormalisedInvoice {
  readonly invoice: DemoInvoice;
  /** Outstanding in invoice currency after payments and credit notes, never negative. */
  readonly outstandingNative: number;
  /** Outstanding in base currency, or null when it cannot be converted with a ledger-supplied rate. */
  readonly outstandingBase: number | null;
  readonly daysOverdue: number | null;
  readonly flags: readonly DataFlag[];
}

export interface ForecastRow {
  readonly invoiceId: string;
  readonly customerId: string;
  readonly outstandingBase: number;
  readonly probability: number;
  readonly expectedBase: number;
  readonly lowBase: number;
  readonly highBase: number;
  readonly basis: readonly string[];
}

export interface Forecast {
  readonly horizonDays: number;
  readonly rows: readonly ForecastRow[];
  readonly expectedBase: number;
  readonly lowBase: number;
  readonly highBase: number;
  /** Money that is overdue but deliberately NOT counted, with the reason. */
  readonly excluded: readonly { invoiceId: string; amountBase: number | null; reason: DataFlag }[];
  readonly disclaimer: string;
}

export interface ClientProfitability {
  readonly customerId: string;
  readonly revenueBase: number;
  readonly costBase: number;
  readonly marginBase: number;
  readonly marginPct: number | null;
  readonly band: "healthy" | "thin" | "loss" | "unknown";
}

export type ActionKind = "CHASE" | "RESOLVE_DISPUTE" | "FIX_DATA" | "REVIEW_TERMS";

export interface RecommendedAction {
  readonly id: string;
  readonly kind: ActionKind;
  readonly customerId: string;
  readonly title: string;
  readonly exposureBase: number;
  readonly score: number;
  readonly rank: number;
  /** Evidence trace: each entry names the rule and source records it came from. */
  readonly evidence: readonly string[];
  /** Draft text only. It is never sent by this system. */
  readonly draft: string | null;
}
