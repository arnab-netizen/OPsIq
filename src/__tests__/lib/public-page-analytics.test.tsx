/**
 * Vercel Web Analytics policy for the public site
 * (src/lib/analytics/public-page-analytics.ts + PublicPageAnalytics).
 */

import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import {
  filterPublicPageView,
  isPublicAnalyticsPath,
  sanitizePublicPageViewUrl,
  shouldMountPageAnalytics,
} from "@/lib/analytics/public-page-analytics";

const analyticsProps = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock("@vercel/analytics/next", () => ({
  Analytics: (props: Record<string, unknown>) => {
    analyticsProps.last = props;
    return null;
  },
}));

import { PublicPageAnalytics } from "@/components/analytics/PublicPageAnalytics";

describe("isPublicAnalyticsPath", () => {
  it.each(["/", "/about", "/beta", "/privacy", "/terms", "/resources", "/resources/", "/resources/profitable-but-short-on-cash", "/tools", "/tools/", "/tools/profit-margin-calculator", "/tools/profit-margin-calculator/", "/tools/client-profitability-calculator", "/tools/agency-retainer-pricing-calculator", "/tools/agency-utilization-calculator", "/tools/agency-scope-creep-calculator", "/tools/agency-hourly-rate-calculator", "/tools/agency-capacity-calculator", "/agency", "/agency/", "/demo", "/demo/", "/signup", "/login", "/pricing", "/pricing/"])(
    "counts public page %s",
    (path) => expect(isPublicAnalyticsPath(path)).toBe(true)
  );

  it.each([
    "/owner/cockpit",
    "/owner/finance",
    "/dashboard",
    "/admin/beta-requests",
    "/settings",
    "/onboarding",
    "/reset-password",
    "/reset-password/",
    "/accept-invite",
    "/verify-email",
    "/resend-verification",
    "/forgot-password",
    "/login/sso",
    "/signup/complete",
    "/pricing/checkout",
    "/pay",
    "/api/beta-requests",
    "/resourcesx",
    "/aboutus",
    "/tools/other-tool",
    "/tools/client-profitability-calculatorx",
    "/tools/agency-capacity-calculator/internal",
    "/tools/profit-margin-calculatorx",
    "/agencyx",
    "/demo/internal",
    "/demonstration",
    "/agency/internal",
  ])("never counts non-public path %s", (path) => expect(isPublicAnalyticsPath(path)).toBe(false));
});

describe("sanitizePublicPageViewUrl", () => {
  it("keeps only allowlisted utm labels and drops the fragment", () => {
    expect(
      sanitizePublicPageViewUrl(
        "https://opsiq.solutions/resources/cash-gap?utm_source=linkedin&utm_campaign=beta-launch&email=a%40b.com&token=abc#section"
      )
    ).toBe("https://opsiq.solutions/resources/cash-gap?utm_source=linkedin&utm_campaign=beta-launch");
  });

  it("reports a bare path when no utm tags are present", () => {
    expect(sanitizePublicPageViewUrl("https://opsiq.solutions/resources?ref=x")).toBe("https://opsiq.solutions/resources");
  });

  it.each([
    ["/signup?email=a%40b.com&invite=tok123&next=%2Fdashboard#pw", "https://opsiq.solutions/signup"],
    ["/login?email=owner%40example.com&token=abcdef&session=s1&workspaceId=w1&userId=u1&returnTo=%2Fowner", "https://opsiq.solutions/login"],
    ["/pricing?utm_source=newsletter&plan=pro&customer=c_1", "https://opsiq.solutions/pricing?utm_source=newsletter"],
  ])("auth/pricing page view %s carries no identifier, token, email or form value", (path, expected) => {
    expect(sanitizePublicPageViewUrl(`https://opsiq.solutions${path}`)).toBe(expected);
  });

  it("drops utm values that look like emails, tokens or free text, and unknown utm_ keys", () => {
    const url = "https://opsiq.solutions/signup?utm_source=owner%40example.com&utm_campaign=0123456789abcdef0123456789abcdef&utm_medium=email&utm_content=a%20b%3Cscript%3E&utm_userid=42&utm_term=cash-flow";
    expect(sanitizePublicPageViewUrl(url)).toBe("https://opsiq.solutions/signup?utm_medium=email");
  });

  it("returns null for private pages and unparseable URLs", () => {
    expect(sanitizePublicPageViewUrl("https://opsiq.solutions/owner/finance?businessId=123")).toBeNull();
    expect(sanitizePublicPageViewUrl("not a url")).toBeNull();
  });
});

describe("filterPublicPageView (beforeSend)", () => {
  it("passes a sanitized public page view and drops private ones", () => {
    expect(filterPublicPageView({ type: "pageview", url: "https://opsiq.solutions/?utm_source=google&q=1" })).toEqual({
      type: "pageview",
      url: "https://opsiq.solutions/?utm_source=google",
    });
    expect(filterPublicPageView({ type: "pageview", url: "https://opsiq.solutions/dashboard" })).toBeNull();
  });
});

describe("shouldMountPageAnalytics", () => {
  it.each([
    [{ VERCEL_ENV: "production" }, true],
    [{ VERCEL_ENV: "preview" }, false],
    [{ VERCEL_ENV: "development" }, false],
    [{}, false],
  ])("env %j → mount: %s", (env, expected) => expect(shouldMountPageAnalytics(env)).toBe(expected));
});

describe("PublicPageAnalytics", () => {
  it("mounts Vercel Analytics with the public-page beforeSend filter and no custom configuration", () => {
    render(<PublicPageAnalytics />);
    expect(analyticsProps.last).toEqual({ beforeSend: filterPublicPageView });
  });
});


describe("beforeSend handles custom-event objects as well as page views", () => {
  it("passes an allowlisted event through with query parameters stripped", async () => {
    const { filterPublicPageView } = await import("@/lib/analytics/public-page-analytics");
    const out = filterPublicPageView({ type: "event", url: "https://opsiq.solutions/tools/agency-capacity-calculator?income=123456&utm_source=linkedin", name: "calculator_start" });
    expect(out).toEqual({ type: "event", url: "https://opsiq.solutions/tools/agency-capacity-calculator?utm_source=linkedin", name: "calculator_start" });
  });
  it("drops an event raised on a private page", async () => {
    const { filterPublicPageView } = await import("@/lib/analytics/public-page-analytics");
    expect(filterPublicPageView({ type: "event", url: "https://opsiq.solutions/owner/finance", name: "calculator_start" })).toBeNull();
  });
});

describe("analytics UTM allowlist - negative controls (owner decision 2026-12-17)", () => {
  const base = "https://opsiq.solutions/signup";
  const enc = encodeURIComponent;
  it.each([
    ["email in utm_source", `utm_source=${enc("owner@example.com")}`],
    ["email in utm_campaign", `utm_campaign=${enc("jane.doe@example.com")}`],
    ["personal name", "utm_campaign=Jane-Doe"],
    ["personal name in source", "utm_source=Jane+Doe"],
    ["customer id", "utm_campaign=cust_8a21"],
    ["workspace id", "utm_campaign=ws-3f9e0c1a"],
    ["short invite code", "utm_campaign=INV-7K2Q"],
    ["short invite code as source", "utm_source=7K2Q9X"],
    ["url-encoded email", "utm_source=owner%2540example.com"],
    ["double-encoded value", "utm_source=%2562ing"],
    ["nested URL", `utm_campaign=${enc("https://evil.example/?token=abc")}`],
    ["nested path with token", `utm_campaign=${enc("/verify-email#token=abc123")}`],
    ["free-text campaign that merely looks safe", "utm_campaign=summer-sale-2026"],
    ["unexpected utm name", "utm_userid=42"],
    ["unexpected utm name 2", "utm_email=a%40b.com"],
    ["utm_term free text", "utm_term=cash+flow+problem"],
    ["utm_content free text", "utm_content=creative-17"],
    ["script payload", `utm_source=${enc("<script>alert(1)</script>")}`],
    ["empty value", "utm_source="],
    ["oversized value", `utm_source=${"a".repeat(500)}`],
  ])("drops %s", (_label, query) => {
    expect(sanitizePublicPageViewUrl(`${base}?${query}`)).toBe(base);
  });

  it("keeps allowlisted labels case-insensitively and normalises them", () => {
    expect(sanitizePublicPageViewUrl(`${base}?utm_source=LinkedIn&utm_medium=Social&utm_campaign=OpsIQ-Beta`)).toBe(
      `${base}?utm_source=linkedin&utm_medium=social&utm_campaign=opsiq-beta`,
    );
  });

  it("never reports the fragment, other query keys, credentials or ports from the URL", () => {
    const out = sanitizePublicPageViewUrl("https://user:pw@opsiq.solutions:8443/signup?email=a%40b.com&invite=ABCD&next=%2Fdashboard#token=zzz");
    expect(out).toBe("https://opsiq.solutions:8443/signup");
    expect(out).not.toMatch(/user|pw|email|invite|token|next/);
  });

  it("never reports token-bearing and authenticated paths even with allowlisted labels", () => {
    for (const path of ["/verify-email", "/reset-password", "/accept-invite", "/resend-verification", "/forgot-password", "/dashboard", "/api/auth/signup", "/settings"]) {
      expect(sanitizePublicPageViewUrl(`https://opsiq.solutions${path}?utm_source=google`)).toBeNull();
    }
  });
});
