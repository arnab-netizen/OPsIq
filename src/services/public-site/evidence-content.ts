/**
 * Verified copy for the public FirstTry Evidence product page (https://opsiq.solutions/firsttry-evidence).
 * FirstTry Evidence is an independent Jira application. It is not an OpsIQ module; its page is only hosted on the OpsIQ website.
 * Only facts the owner has verified are stated here.
 * No ratings, installation counts, certifications, testimonials, security attestations or future pricing.
 */
export const EVIDENCE_PATH = "/firsttry-evidence";
/** The earlier route. It permanently redirects to EVIDENCE_PATH (next.config.ts) and must never be linked, indexed or listed in the sitemap. */
export const LEGACY_EVIDENCE_PATH = "/evidence";
export const MARKETPLACE_URL = "https://marketplace.atlassian.com/apps/3096130889/firsttry-audit-evidence-for-jira";

export const PRODUCT_NAME = "FirstTry Evidence";
export const TAGLINE = "Audit evidence made simple.";
export const PRODUCT_DESCRIPTOR = "Audit evidence for Jira";
export const EVIDENCE_TITLE = "FirstTry Evidence \u2013 Audit Evidence for Jira";
export const EVIDENCE_DESCRIPTION =
  "Audit evidence made simple. FirstTry Evidence is a standalone Jira Cloud app on Atlassian Forge that creates read-only evidence snapshots with content digests.";

/** The one concise statement on the page about OpsIQ accounts. The tests pin it and forbid any other mention of an OpsIQ account or subscription. */
export const STANDALONE_STATEMENT = "No OpsIQ account or subscription is required.";
/** Footer-only independence statement. It claims no separate legal entity. */
export const HOSTING_NOTE = "FirstTry Evidence is an independent Jira application hosted on the OpsIQ Solutions website.";
export const TRADEMARK_NOTE = "Jira and Atlassian are trademarks of Atlassian.";
export const DOCS_STATUS_TEXT = "Documentation is being set up.";

export const MARKETPLACE_NAME_NOTE =
  "The live Marketplace listing may still show the earlier name, \"FirstTry \u2013 Audit Evidence for Jira\". The title is being updated in place.";

export const SHIPPED_TODAY: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Jira Cloud app", text: "FirstTry Evidence is a Jira Cloud app built on Atlassian's Forge platform and runs there." },
  {
    title: "Read-only access to Jira data",
    text: "The app reads Jira data through the read:jira-work scope. It also uses storage:app for its own data. It does not change anything in your Jira site.",
  },
  {
    title: "Evidence snapshot and export",
    text: "You can create an evidence snapshot and export it. Each export carries content digests so you can later check that a file still matches what was exported.",
  },
  {
    title: "Price as listed",
    text: "Free, as shown on the Atlassian Marketplace listing. Check the listing for the current terms.",
  },
];

export const HOW_IT_WORKS: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Install from the Marketplace", text: "Add FirstTry Evidence to your Jira Cloud site from the Atlassian Marketplace." },
  { title: "Create an evidence snapshot", text: "Capture read-only evidence from your Jira data. The app does not change anything in your Jira site." },
  { title: "Export and check", text: "Each export carries content digests, so you can later check that a file still matches what was exported." },
];

export const PROBLEM_POINTS: ReadonlyArray<string> = [
  "Jira's organization audit log retention is reported as 180 days. That figure is as reported, so confirm it for your own plan before relying on it.",
];

export const LIMITATIONS: ReadonlyArray<string> = [
  "FirstTry Evidence is not a compliance certification and does not make your Jira site or your organization pass any audit.",
  "It does not promise any audit outcome. It helps you gather and check evidence; your auditor decides what is acceptable.",
  "A content digest shows that a file matches what was exported. It is not tamper-evidence and it is not a certification.",
];

export const SECURITY_POINTS: ReadonlyArray<string> = [
  "Read-only: the app reads Jira data and does not write to your Jira site.",
  "No external egress permission is declared in the app manifest.",
  "Data stays in Atlassian-hosted app storage (storage:app on Forge).",
  "This page makes no claim about security attestations, data retention or deletion schedules, or any other security claim beyond what is stated above.",
];

export const USE_CASES: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Prepare evidence packs", text: "Intended to help you create snapshots and exports with content digests that you can hand to a reviewer." },
];

export const FAQ: ReadonlyArray<{ q: string; a: string }> = [
  { q: "What is FirstTry Evidence?", a: "A Jira Cloud app, built on Atlassian's Forge platform, that creates evidence snapshots and exports of Jira data with content digests." },
  { q: "Does it change anything in Jira?", a: "No. It reads Jira data through the read:jira-work scope and keeps its own data in Atlassian-hosted app storage." },
  { q: "Does it send my data outside Atlassian?", a: "No external egress permission is declared in the app manifest. Data stays in Atlassian-hosted app storage." },
  { q: "What does a content digest prove?", a: "That a file still matches what was exported. It is not tamper-evidence and not a certification." },
  { q: "Will it get us through an audit?", a: "No. It is not a compliance certification and does not promise any audit outcome." },
  { q: "Why does the Marketplace listing show a slightly different name?", a: "The live listing may still show the earlier name, \"FirstTry \u2013 Audit Evidence for Jira\". The title is being updated in place. It is the same app." },
  { q: "How do I get help?", a: "Through the Atlassian Marketplace listing." },
];
