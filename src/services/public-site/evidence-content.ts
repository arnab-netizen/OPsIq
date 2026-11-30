/**
 * Verified copy for the public /evidence page (FirstTry Evidence, "Audit Evidence for Jira").
 * FirstTry Evidence is a standalone Jira application. It is not an OpsIQ module; this page is only hosted on the OpsIQ website.
 * Only facts the owner has verified are stated here. Anything not yet released is labelled as such.
 * No ratings, installation counts, certifications, testimonials, security attestations or future pricing.
 */
export const EVIDENCE_PATH = "/evidence";
export const MARKETPLACE_URL = "https://marketplace.atlassian.com/apps/3096130889/firsttry-audit-evidence-for-jira";
export const ATLASSIAN_KB_URL =
  "https://support.atlassian.com/jira/kb/how-to-find-group-usage-in-permission-schemes-for-jira-cloud-via-rest-api-and-python/";

export const PRODUCT_NAME = "FirstTry Evidence";
export const TAGLINE = "Audit evidence made simple.";
export const EVIDENCE_TITLE = "FirstTry Evidence \u2013 Audit Evidence for Jira";
export const EVIDENCE_DESCRIPTION =
  "Audit evidence made simple. FirstTry Evidence is a standalone Jira Cloud app on Atlassian Forge that creates read-only evidence snapshots with content digests.";

/** The one place the page states independence from OpsIQ. The tests pin this sentence and forbid any other mention of an OpsIQ account or subscription. */
export const STANDALONE_STATEMENT =
  "FirstTry Evidence is a standalone Jira application. It is not an OpsIQ module, and you do not need an OpsIQ account or subscription to use it.";
export const HOSTING_NOTE = "This page is hosted on the OpsIQ website. FirstTry Evidence is a separate product from the OpsIQ business platform.";
export const DOCS_STATUS_TEXT = "Documentation is being set up.";

export const PRE_RELEASE_LABEL = "Not yet released; validation in progress";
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

export const UNRELEASED_FEATURE = {
  title: "Permission Impact assessment",
  label: PRE_RELEASE_LABEL,
  text: "An administrator-initiated assessment that follows a group to the permission schemes that use it and on to the projects associated with those schemes, with a before and after comparison.",
  caveats: [
    "It has not yet been verified against a live Jira site. Tests so far use mocked data.",
    "It covers associations between schemes, roles and groups. It does not calculate what any individual user can effectively do.",
  ],
};

export const PROBLEM_POINTS: ReadonlyArray<string> = [
  "Jira's interface does not show where a group is used in a permission scheme. Atlassian's own knowledge base describes working this out with the REST API and a script.",
  "Jira's organization audit log retention is reported as 180 days. That figure is as reported, so confirm it for your own plan before relying on it.",
];

export const LIMITATIONS: ReadonlyArray<string> = [
  "FirstTry Evidence is not a compliance certification and does not make your Jira site or your organization pass any audit.",
  "It does not promise any audit outcome. It helps you gather and check evidence; your auditor decides what is acceptable.",
  "A content digest shows that a file matches what was exported. It is not tamper-evidence and it is not a certification.",
  "Permission Impact reports associations between groups, schemes and projects. These are not effective per-user permissions.",
  "The unreleased Permission Impact assessment has so far been tested with mocked data only and has not been validated on a live Jira site.",
];

export const SECURITY_POINTS: ReadonlyArray<string> = [
  "Read-only: the app reads Jira data and does not write to your Jira site.",
  "No external egress permission is declared in the app manifest.",
  "Data stays in Atlassian-hosted app storage (storage:app on Forge).",
  "This page makes no claim about security attestations, data retention or deletion schedules, or any other security claim beyond what is stated above.",
];

export const USE_CASES: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Review a permission change before making it", text: "Intended to help an administrator see which schemes and projects a group is associated with before a change. Permission Impact is not yet released." },
  { title: "Check that a change did what was intended", text: "Intended to compare before and after associations within the supported scope. Permission Impact is not yet released." },
  { title: "Prepare evidence packs", text: "Intended to help you create snapshots and exports with content digests that you can hand to a reviewer." },
];

export const FAQ: ReadonlyArray<{ q: string; a: string }> = [
  { q: "What is FirstTry Evidence?", a: "A Jira Cloud app, built on Atlassian's Forge platform, that creates evidence snapshots and exports of Jira data with content digests." },
  { q: "Does it change anything in Jira?", a: "No. It reads Jira data through the read:jira-work scope and keeps its own data in Atlassian-hosted app storage." },
  { q: "Does it send my data outside Atlassian?", a: "No external egress permission is declared in the app manifest. Data stays in Atlassian-hosted app storage." },
  { q: "What does a content digest prove?", a: "That a file still matches what was exported. It is not tamper-evidence and not a certification." },
  { q: "Will it get us through an audit?", a: "No. It is not a compliance certification and does not promise any audit outcome." },
  { q: "Is Permission Impact available?", a: "Not yet. It is not yet released and validation is in progress. It has not been verified against a live Jira site, and it covers scheme, role and group associations, not effective per-user permissions." },
  { q: "Is it part of OpsIQ?", a: "No. It is a standalone Jira application. You do not need an OpsIQ account or subscription to use it. This page is hosted on the OpsIQ website." },
  { q: "Why does the Marketplace listing show a slightly different name?", a: "The live listing may still show the earlier name, \"FirstTry \u2013 Audit Evidence for Jira\". The title is being updated in place. It is the same app." },
  { q: "How do I get help?", a: "Through the Atlassian Marketplace listing." },
];
