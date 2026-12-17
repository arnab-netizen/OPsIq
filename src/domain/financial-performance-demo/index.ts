import { recommendActions } from "./actions";
import { SYNTHETIC_DATASET } from "./dataset";
import { buildForecast } from "./forecast";
import { duplicateIds, normaliseInvoices } from "./ledger";
import { clientProfitability } from "./profitability";
import type { DemoDataset } from "./types";

export * from "./types";
export * from "./workflow";
export { SYNTHETIC_DATASET } from "./dataset";
export { normaliseInvoices, duplicateIds } from "./ledger";
export { buildForecast } from "./forecast";
export { clientProfitability } from "./profitability";
export { recommendActions } from "./actions";

export function analyse(data: DemoDataset = SYNTHETIC_DATASET) {
  const invoices = normaliseInvoices(data);
  const profit = clientProfitability(data);
  const forecast = buildForecast(data, invoices);
  const actions = recommendActions(data, invoices, profit);
  return { data, invoices, profit, forecast, actions, duplicates: duplicateIds(data) };
}
