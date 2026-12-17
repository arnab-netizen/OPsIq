/**
 * Zero-cost, no-sign-up next step for a resource article: the existing free calculator that answers the article's own
 * question. Articles without a matching calculator return null (no invented link). The closing sign-up call to action is
 * unchanged; this only adds a lower-commitment step before it. Whether it helps is measured by the existing funnel
 * (/resources -> /tools -> Start free), not assumed.
 */
const NEXT_STEP_BY_SLUG: Readonly<Record<string, { href: string; label: string }>> = {
  "agency-utilization-rate-denominator": { href: "/tools/agency-utilization-calculator", label: "Utilization calculator" },
  "effective-hourly-rate-by-client": { href: "/tools/agency-hourly-rate-calculator", label: "Effective hourly rate calculator" },
  "hours-logged-vs-hours-scoped-overservicing": { href: "/tools/agency-scope-creep-calculator", label: "Scope creep calculator" },
  "revenue-up-profit-down": { href: "/tools/profit-margin-calculator", label: "Profit margin calculator" },
  "which-agency-number-to-fix-first": { href: "/tools/client-profitability-calculator", label: "Client profitability calculator" },
};

export function resourceNextStep(slug: string): { href: string; label: string } | null {
  return NEXT_STEP_BY_SLUG[slug] ?? null;
}
