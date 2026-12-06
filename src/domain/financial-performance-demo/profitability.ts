import { assessCustomerProfitability } from "@/domain/execution/customer-profitability";
import type { ClientProfitability, DemoDataset } from "./types";

/**
 * Client profitability for the demo. Reuses the existing pure customer-profitability core
 * (contribution margin and classification) rather than re-implementing it.
 */
export function clientProfitability(data: DemoDataset): ClientProfitability[] {
  return data.customers.map((c) => {
    const revenueBase = data.trailingRevenue[c.id] ?? 0;
    const costBase = data.timeEntries
      .filter((t) => t.customerId === c.id)
      .reduce((s, t) => s + t.hours * t.costRatePerHour, 0);
    if (revenueBase <= 0) {
      return { customerId: c.id, revenueBase: 0, costBase, marginBase: -costBase, marginPct: null, band: "unknown" as const };
    }
    const a = assessCustomerProfitability({ customerId: c.id, revenue: revenueBase, directCost: costBase });
    const band = a.classification === "PROFITABLE" ? "healthy" : a.classification === "MARGINAL" ? "thin" : "loss";
    return {
      customerId: c.id,
      revenueBase,
      costBase,
      marginBase: a.contributionMargin,
      marginPct: Math.round(a.contributionMarginPct * 1000) / 10,
      band,
    };
  });
}
