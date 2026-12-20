/**
 * The single definition of what OpsIQ publicly says is available, in preview or in development.
 *
 * Both public surfaces read from here, so they cannot disagree: the homepage platform map
 * (src/components/landing/LandingPage.tsx) and the product walkthrough (/demo, src/domain/website/product-demo.ts).
 *
 *  - "available": usable in the free beta today (live, not marked Preview in the product, and exercised in production).
 *  - "preview": a surface that exists inside the beta, or is only partly usable, and has not yet been shown working in
 *    routine production use. Some preview items are also labelled Preview inside the product.
 *  - "development": not usable yet. No dates, prices or promises. Moving an item to a higher status needs production evidence.
 *
 * Listing the whole direction is deliberate (the initial segment is not the limit of the product); the status tag is what
 * keeps the page honest. Each item names only domains that exist as concepts in the product.
 */
export type CapabilityStatus = "available" | "preview" | "development";

export type CapabilityId =
  | "business-diagnosis"
  | "decision-priority"
  | "evidence-and-trust"
  | "outcome-record"
  | "work-execution-and-proof"
  | "customers-sales-growth"
  | "procurement-vendors-compliance"
  | "recovery-strategy-startup"
  | "financial-governance"
  | "staff-accountability"
  | "remote-multi-location"
  | "governed-automation-learning";

export interface Capability {
  readonly id: CapabilityId;
  readonly status: CapabilityStatus;
  readonly title: string;
  readonly body: string;
}

export const CAPABILITIES: readonly Capability[] = [
  { id: "business-diagnosis", status: "available", title: "Business diagnosis", body: "Money, Sales and Operations findings ranked by severity, each with the evidence behind it." },
  { id: "decision-priority", status: "available", title: "Decision priority", body: "One main target at a time, with why it comes first and what is still missing." },
  { id: "evidence-and-trust", status: "available", title: "Evidence and trust", body: "Every finding shows the number behind it; missing data is shown as a gap, never hidden." },
  { id: "outcome-record", status: "available", title: "Outcome record", body: "What you decided and what actually happened, kept separate from what was predicted." },
  { id: "work-execution-and-proof", status: "preview", title: "Work execution and proof", body: "Assign a task to a role, require proof of completion, then review it." },
  { id: "customers-sales-growth", status: "preview", title: "Customers, sales and growth", body: "Customer records, marketing campaigns and growth moves." },
  { id: "procurement-vendors-compliance", status: "preview", title: "Procurement, vendors and compliance", body: "Purchase orders, vendors, licences, permits and deadlines." },
  { id: "recovery-strategy-startup", status: "preview", title: "Recovery, strategy and startup", body: "Turnaround plans, option checks (hire, buy, price, expand) and startup tools." },
  { id: "financial-governance", status: "development", title: "Financial governance and cash protection", body: "Limits and safeguards on spending and cash." },
  { id: "staff-accountability", status: "development", title: "Staff accountability and training", body: "SOPs, training and measured follow-through by staff." },
  { id: "remote-multi-location", status: "development", title: "Remote and multi-location ownership", body: "One owner view across sites, people and routines." },
  { id: "governed-automation-learning", status: "development", title: "Governed automation and learning", body: "Routine, authorised work done within limits you set; verified outcomes improve future advice." },
];

export const CAPABILITY_STATUS_LABEL: Readonly<Record<CapabilityStatus, string>> = {
  available: "Available today",
  preview: "Preview in the beta",
  development: "In development",
};

export function getCapability(id: CapabilityId): Capability {
  const found = CAPABILITIES.find((c) => c.id === id);
  if (!found) throw new Error(`Unknown capability id: ${id}`);
  return found;
}

/**
 * Plain-language meaning of each public label, shown wherever the labels appear (homepage, /demo, /pricing).
 * "Partially demonstrated" is not a fourth product status: it describes the /demo walkthrough only, where a step shows
 * part of a capability on real screens (see DemoStep.demonstration) while the rest was not shown or was set through the
 * product's own internal endpoint. A capability is never "Available today" because the walkthrough shows it; that status
 * needs production use.
 */
export const AVAILABILITY_LEGEND: readonly { readonly label: string; readonly meaning: string }[] = [
  { label: CAPABILITY_STATUS_LABEL.available, meaning: "usable in the free beta now and exercised in production." },
  { label: CAPABILITY_STATUS_LABEL.preview, meaning: "the screen exists in the beta but may be incomplete and has not yet been shown working in routine production use." },
  { label: "Partially demonstrated", meaning: "the walkthrough shows only part of this on real screens, using fictional data from a test copy; it is not proof of production use." },
  { label: CAPABILITY_STATUS_LABEL.development, meaning: "not usable yet. No dates are promised." },
];
