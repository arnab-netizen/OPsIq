/**
 * Owner-confirmed fact: OpsIQ has two separate, existing mailboxes with distinct purposes.
 *   support@opsiq.solutions    -> customer/technical support, account and data requests, privacy, refunds, security reports
 *   contact.us@opsiq.solutions -> general, commercial and editorial enquiries
 * These tests pin each customer-facing surface to the mailbox that matches its purpose and guard against hard-coded
 * addresses bypassing the shared constants or one mailbox silently replacing the other.
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL, CONTACT_MAILTO, SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/contact";
import { generateGDPRExportMetadata } from "@/services/export";

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules" || name === ".next" || name === "generated") continue;
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walk(p, out);
    else if (/\.(tsx?|json)$/.test(name)) out.push(p);
  }
  return out;
}

const isTest = (p: string) => /__tests__|__ignored_tests__|\.test\.|\.spec\./.test(p);
const appFiles = walk(join(ROOT, "src")).filter((p) => !isTest(p));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

// Surfaces whose purpose is customer/technical support, account or data requests, privacy, refunds or error help.
const SUPPORT_SURFACES = [
  "src/components/landing/PublicSiteFooter.tsx",
  "src/app/privacy/page.tsx",
  "src/app/terms/page.tsx",
  "src/app/refund-policy/page.tsx",
  "src/app/beta/page.tsx",
  "src/app/error.tsx",
  "src/app/global-error.tsx",
  "src/app/(authenticated)/settings/page.tsx",
  "src/services/export.ts",
];
// Surfaces whose purpose is general or commercial enquiries.
const COMMERCIAL_SURFACES = ["src/app/pricing/page.tsx"];

describe("mailbox constants", () => {
  it("define two distinct owner-confirmed mailboxes with matching mailto links", () => {
    expect(SUPPORT_EMAIL).toBe("support@opsiq.solutions");
    expect(SUPPORT_MAILTO).toBe("mailto:support@opsiq.solutions");
    expect(CONTACT_EMAIL).toBe("contact.us@opsiq.solutions");
    expect(CONTACT_MAILTO).toBe("mailto:contact.us@opsiq.solutions");
    expect(SUPPORT_EMAIL).not.toBe(CONTACT_EMAIL);
  });

  it("each address is hard-coded in exactly one active source file", () => {
    const holders = (needle: string) =>
      appFiles.filter((f) => readFileSync(f, "utf8").includes(needle)).map((f) => relative(ROOT, f));
    expect(holders("support@opsiq.solutions")).toEqual(["src/lib/contact.ts"]);
    expect(holders("contact.us@opsiq.solutions")).toEqual(["src/lib/contact.ts"]);
  });

  it("no active source hard-codes a literal mailto: address outside the shared constants (system senders remain allowed)", () => {
    const offenders: string[] = [];
    for (const f of appFiles) {
      if (relative(ROOT, f) === "src/lib/contact.ts") continue;
      for (const m of readFileSync(f, "utf8").matchAll(/mailto:\s*[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g)) {
        if (!/resource-content|clarity-policy/.test(f)) offenders.push(`${relative(ROOT, f)}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("purpose-specific routing", () => {
  it("support, privacy, data-request, refund and error surfaces use SUPPORT_* and never the general mailbox", () => {
    for (const f of SUPPORT_SURFACES) {
      const src = read(f);
      expect(src, f).toMatch(/from "@\/lib\/contact"/);
      expect(src, f).toMatch(/SUPPORT_(EMAIL|MAILTO)/);
      expect(src, f).not.toMatch(/CONTACT_(EMAIL|MAILTO)/);
      expect(src, f).not.toMatch(/mailto:\s*[A-Za-z0-9._%+-]+@/);
    }
  });

  it("commercial surfaces use CONTACT_* and never the support mailbox", () => {
    for (const f of COMMERCIAL_SURFACES) {
      const src = read(f);
      expect(src, f).toMatch(/from "@\/lib\/contact"/);
      expect(src, f).toMatch(/CONTACT_(EMAIL|MAILTO)/);
      expect(src, f).not.toMatch(/SUPPORT_(EMAIL|MAILTO)/);
    }
  });

  it("the GDPR export package names the support mailbox as the data-request contact", () => {
    const parsed = JSON.parse(generateGDPRExportMetadata("workspace-123"));
    expect(parsed.contact).toBe("support@opsiq.solutions");
  });

  it("security reporting and support operating documents name the support mailbox", () => {
    for (const f of [
      "SECURITY.md",
      "docs/support/SUPPORT.md",
      "docs/ROLLBACK_PLAN.md",
      "docs/ROLLBACK_RUNBOOK.md",
      "docs/internal-reference/alpha-operations/ALPHA_OPERATOR_RUNBOOK.md",
    ]) {
      const src = read(f);
      expect(src, f).toMatch(/support@opsiq\.solutions/);
      expect(src, f).not.toMatch(/contact\.us@opsiq/i);
    }
  });

  it("the outbound acquisition policy keeps the general mailbox as the primary-domain sender", () => {
    expect(read("docs/opsiq/acquisition/ACQUISITION_POLICY.md")).toMatch(/contact\.us@opsiq\.solutions/);
  });
});
