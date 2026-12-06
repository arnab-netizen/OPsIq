import type { DemoDataset } from "./types";

/** SYNTHETIC data. Every name, number and date below is invented for demonstration only. */
export const SYNTHETIC_DATASET: DemoDataset = {
  asOf: "2026-12-01",
  baseCurrency: "USD",
  fxRatesToBase: { GBP: 1.25 },
  customers: [
    { id: "c-northwind", name: "Northwind Dental (synthetic)", defaultCurrency: "USD", lastSyncDate: "2026-11-30", contactEmail: "ap@northwind.example", paymentBehaviour: "slow" },
    { id: "c-harbor", name: "Harbor Legal (synthetic)", defaultCurrency: "USD", lastSyncDate: "2026-11-30", contactEmail: "billing@harbor.example", paymentBehaviour: "on_time" },
    { id: "c-brightside", name: "Brightside Retail (synthetic)", defaultCurrency: "USD", lastSyncDate: "2026-11-29", contactEmail: "accounts@brightside.example", paymentBehaviour: "slow" },
    { id: "c-kestrel", name: "Kestrel Logistics (synthetic)", defaultCurrency: "USD", lastSyncDate: "2026-10-12", contactEmail: "finance@kestrel.example", paymentBehaviour: "unknown" },
    { id: "c-ames", name: "Ames Studio (synthetic)", defaultCurrency: "USD", lastSyncDate: "2026-11-30", contactEmail: null, paymentBehaviour: "unknown" },
    { id: "c-lumen", name: "Lumen Clinics (synthetic)", defaultCurrency: "GBP", lastSyncDate: "2026-11-30", contactEmail: "ap@lumen.example", paymentBehaviour: "on_time" },
  ],
  invoices: [
    { id: "i-1001", number: "INV-1001", customerId: "c-northwind", issueDate: "2026-09-20", dueDate: "2026-10-20", currency: "USD", amount: 12000, paid: 4000, creditNotes: 0, disputed: false },
    { id: "i-1002", number: "INV-1002", customerId: "c-northwind", issueDate: "2026-10-25", dueDate: "2026-11-24", currency: "USD", amount: 6000, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-2001", number: "INV-2001", customerId: "c-harbor", issueDate: "2026-09-01", dueDate: "2026-10-01", currency: "USD", amount: 9000, paid: 0, creditNotes: 1500, disputed: true },
    { id: "i-3001", number: "INV-3001", customerId: "c-brightside", issueDate: "2026-08-15", dueDate: "2026-09-14", currency: "USD", amount: 7500, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-3001-dup", number: "INV-3001", customerId: "c-brightside", issueDate: "2026-08-15", dueDate: "2026-09-14", currency: "USD", amount: 7500, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-4001", number: "INV-4001", customerId: "c-kestrel", issueDate: "2026-08-30", dueDate: "2026-09-29", currency: "USD", amount: 5200, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-4002", number: "INV-4002", customerId: "c-kestrel", issueDate: "2026-10-01", dueDate: "2026-10-31", currency: "EUR", amount: 4000, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-5001", number: "INV-5001", customerId: "c-ames", issueDate: "2026-10-10", dueDate: null, currency: "USD", amount: 3100, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-6001", number: "INV-6001", customerId: "c-lumen", issueDate: "2026-10-05", dueDate: "2026-11-04", currency: "GBP", amount: 4800, paid: 0, creditNotes: 0, disputed: false },
    { id: "i-6002", number: "INV-6002", customerId: "c-lumen", issueDate: "2026-11-20", dueDate: "2026-12-20", currency: "USD", amount: 2000, paid: 0, creditNotes: 0, disputed: false },
  ],
  timeEntries: [
    { customerId: "c-northwind", hours: 120, costRatePerHour: 55 },
    { customerId: "c-harbor", hours: 90, costRatePerHour: 55 },
    { customerId: "c-brightside", hours: 180, costRatePerHour: 55 },
    { customerId: "c-kestrel", hours: 70, costRatePerHour: 55 },
    { customerId: "c-ames", hours: 30, costRatePerHour: 55 },
    { customerId: "c-lumen", hours: 60, costRatePerHour: 55 },
  ],
  trailingRevenue: {
    "c-northwind": 18000,
    "c-harbor": 12000,
    "c-brightside": 9000,
    "c-kestrel": 9200,
    "c-ames": 3100,
    "c-lumen": 8800,
  },
};
