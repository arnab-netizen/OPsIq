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
  "Jira Cloud app on Atlassian Forge: an administrator can check project access, keep dated snapshots and export an offline-verifiable evidence pack.";

/** Shown at the top of the product page: the verified current release status. */
export const CURRENT_VERSION_NOTICE =
  "Current version (3.0.0, published on the Atlassian Marketplace on 2026-12-05): a Jira administrator can run an access review on demand, see findings, keep dated snapshots and export an evidence pack with a manifest of SHA-256 hashes and an offline verifier. Sites on the earlier version 2.2.0, which asked for no permissions, receive 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app). It is a new release with no reviews yet. The free guides, workbook and permission explainer below work without the app.";

/** The one concise statement on the page about OpsIQ accounts. The tests pin it and forbid any other mention of an OpsIQ account or subscription. */
export const STANDALONE_STATEMENT = "No OpsIQ account or subscription is required.";
/** Footer-only independence statement. It claims no separate legal entity. */
export const HOSTING_NOTE = "FirstTry Evidence is an independent Jira application hosted on the OpsIQ Solutions website.";
export const TRADEMARK_NOTE = "Jira and Atlassian are trademarks of Atlassian.";
export const DOCS_STATUS_TEXT = "The Getting Started guide, security overview, privacy policy, data processing agreement and support policy are published on the FirstTry documentation site.";
export const DOCS_URL = "https://firsttry-solutions.github.io/Firsttry/";
export const GETTING_STARTED_URL = "https://firsttry-solutions.github.io/Firsttry/trust/getting-started.html";

export const MARKETPLACE_NAME_NOTE =
  "The live Marketplace listing may still show the earlier name, \"FirstTry \u2013 Audit Evidence for Jira\". The title is being updated in place.";

export const SHIPPED_TODAY: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Jira Cloud app", text: "FirstTry Evidence is a Jira Cloud app built on Atlassian's Forge platform and runs there." },
  {
    title: "Released version 3.0.0",
    text: "An administrator-initiated access review of Jira project permissions, dated snapshots kept for 90 days in your own site's Atlassian-hosted storage, findings, and an exportable evidence pack with offline integrity verification. It is read-only: it never changes Jira permissions or data, and it makes no external network calls.",
  },
  {
    title: "Not part of 3.0.0",
    text: "Scheduled collection, baseline and drift analysis, and access review sign-off are not part of this release.",
  },
  {
    title: "Price as listed",
    text: "Free, as shown on the Atlassian Marketplace listing. Check the listing for the current terms.",
  },
];

export const HOW_IT_WORKS: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Install or upgrade", text: "A Jira administrator installs the app, or, on a site that has 2.2.0, approves the new permissions before the update is applied." },
  { title: "Create an evidence snapshot", text: "A Jira administrator selects Refresh now. The app reads users, projects, roles, groups and permission schemes (read-only) and stores a dated snapshot." },
  { title: "Export and check", text: "An administrator downloads the evidence pack. A manifest of SHA-256 hashes and an offline verifier show whether the pack is complete and unmodified. Verification shows integrity, not who produced the pack." },
];

export const PROBLEM_POINTS: ReadonlyArray<string> = [
  "Jira's organization audit log retention is reported as 180 days. That figure is as reported, so confirm it for your own plan before relying on it.",
];

export const LIMITATIONS: ReadonlyArray<string> = [
  "Verification proves integrity, not authorship: an evidence pack is unsigned.",
  "In release 3.0.0, project coverage is the projects the app can see. The app does not independently verify that every project on your site was read, so check the project count against Jira before relying on an absence of findings. A later snapshot can drop a finding because a project is no longer visible to the app, not because it was fixed.",
  "FirstTry Evidence is not a compliance certification and does not make your Jira site or your organization pass any audit.",
  "It does not promise any audit outcome. It helps you gather and check evidence; your auditor decides what is acceptable.",
  "A content digest shows that a file matches what was exported. It is not tamper-evidence and it is not a certification.",
];

export const SECURITY_POINTS: ReadonlyArray<string> = [
  "Release 3.0.0 requests three permissions: read:jira-user, read:jira-work and storage:app. Collection, export and deletion are limited to Jira administrators and checked on the server.",
  "Evidence is stored in your own site's Atlassian-hosted app storage for 90 days (not configurable); an administrator can delete it earlier. Account IDs, names and e-mail addresses are read in memory only and are not stored or exported.",
  "The app has no external network access. This page makes no claim about security certifications or attestations; see the Trust Center for the security overview, privacy policy and data processing agreement.",
];

export const USE_CASES: ReadonlyArray<{ title: string; text: string }> = [
  { title: "Prepare evidence packs", text: "Create a snapshot and export an evidence pack with a manifest of SHA-256 hashes that you can hand to a reviewer, who can verify its integrity offline." },
];

export const FAQ: ReadonlyArray<{ q: string; a: string }> = [
  { q: "What is FirstTry Evidence?", a: "A Jira Cloud app built on Atlassian's Forge platform. Release 3.0.0 lets a Jira administrator review project access, keep dated snapshots and export an evidence pack." },
  { q: "Does it collect evidence?", a: "Yes, when a Jira administrator selects Refresh now. It reads Jira users, projects, roles, groups and permission schemes (read-only) and does not change anything in Jira." },
  { q: "What does it need?", a: "A Jira administrator must approve three permissions (read:jira-work, read:jira-user and storage:app). On a site that has 2.2.0, nothing changes without that approval." },
  { q: "What does a content digest prove?", a: "That a file still matches what was exported. It is not tamper-evidence and not a certification." },
  { q: "Will it get us through an audit?", a: "No. It is not a compliance certification and does not promise any audit outcome." },
  { q: "Why does the Marketplace listing show a slightly different name?", a: "The live listing may still show the earlier name, \"FirstTry \u2013 Audit Evidence for Jira\". The title is being updated in place. It is the same app." },
  { q: "How do I get help?", a: "Through the support page (https://firsttry-solutions.github.io/Firsttry/support/) or the Atlassian Marketplace listing." },
];

// ── Free resources (tools, templates, guides) ────────────────────────────────
export const RESOURCES_PATH = "/firsttry-evidence/resources";
export const RESOURCES_TITLE = "Free Jira access review tools and guides | FirstTry Evidence";
export const RESOURCES_DESCRIPTION =
  "Free, practical help for Jira Cloud administrators: find which projects a group can access, export project permissions, find anonymous or broad access, and verify an evidence pack offline.";

export interface FreeResource { slug: string; title: string; summary: string; href: string }

/** Priority entry points first. Every guide is a complete manual method that works without the app. */
export const GUIDES: ReadonlyArray<FreeResource> = [
  { slug: "find-where-a-jira-group-is-used", title: "How to find where a Jira group is used", summary: "Which projects can this group reach, directly or through a project role: UI steps and a tested API method.", href: "/firsttry-evidence/guides/find-where-a-jira-group-is-used" },
  { slug: "export-jira-project-permissions", title: "How to export Jira project permissions", summary: "Export scheme grants and the project-to-scheme mapping to CSV with tested commands.", href: "/firsttry-evidence/guides/export-jira-project-permissions" },
  { slug: "investigate-public-jira-projects", title: "How to investigate public (anonymous) Jira projects", summary: "Find grants to Anyone and to any logged-in user, and what else decides real exposure.", href: "/firsttry-evidence/guides/investigate-public-jira-projects" },
  { slug: "identify-administrative-access-in-jira", title: "How to identify administrative access in Jira Cloud", summary: "Site, Jira and project administration are three layers: how to review each.", href: "/firsttry-evidence/guides/identify-administrative-access-in-jira" },
  { slug: "how-to-run-a-jira-access-review", title: "How to run a Jira access review", summary: "A seven-step review with a free workbook.", href: "/firsttry-evidence/guides/how-to-run-a-jira-access-review" },
  { slug: "prepare-jira-specific-audit-evidence", title: "How to prepare Jira-specific audit evidence", summary: "What to keep, how to show it was not changed, and what a hash does and does not prove.", href: "/firsttry-evidence/guides/prepare-jira-specific-audit-evidence" },
  { slug: "compare-jira-access-between-review-periods", title: "How to compare Jira access between review periods", summary: "Compare two saved exports to see what was added or removed.", href: "/firsttry-evidence/guides/compare-jira-access-between-review-periods" },
];

export const TOOLS: ReadonlyArray<FreeResource> = [
  { slug: "offline-verifier", title: "Evidence pack verifier (runs in your browser)", summary: "Check that a FirstTry Evidence Pack is complete and unmodified. The file stays on your computer; the page is blocked from network access. Shows integrity, not who produced the pack.", href: "/firsttry-evidence/tools/offline-verifier" },
  { slug: "permission-explainer", title: "Jira permission grants explained", summary: "Pick a grant holder and a permission to see who is affected, where to check it in Jira and how it appears in the REST API. Educational only: it does not connect to Jira.", href: "/firsttry-evidence/tools/permission-explainer" },
];

export const DOWNLOADS: ReadonlyArray<FreeResource> = [
  { slug: "workbook", title: "Jira Access Review Workbook (xlsx)", summary: "A free template for scope, accounts, project access, findings, decisions, evidence and remediation. Works without FirstTry.", href: "/firsttry-evidence/downloads/Jira-Access-Review-Workbook.xlsx" },
  { slug: "sample-pack", title: "Sample evidence pack (synthetic data)", summary: "A real pack in the current format with fictional data, to try the verifier. Not customer data.", href: "/firsttry-evidence/downloads/synthetic-sample-evidence-pack.zip" },
];

/** Status of the free resources relative to the released app. */
export const DEVELOPMENT_STATUS_NOTE =
  "Status: the guides, workbook and permission explainer are free and work without the app. The synthetic demo and the sample evidence pack use fictional data to illustrate the product. The Atlassian Marketplace listing is the authority on what is released.";

export const DEMO_PATH = "/firsttry-evidence/demo";
export const RESOURCES_LIMITS =
  "Coverage: company-managed projects. Team-managed projects are indicative or unsupported. Administrator groups are identified by name and are approximate. Nested groups, issue-level security and dynamic permission holders are not resolved, and complete individual effective permissions are not provided.";
