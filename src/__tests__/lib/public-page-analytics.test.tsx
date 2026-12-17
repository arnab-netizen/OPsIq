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
  it.each(["/", "/about", "/beta", "/privacy", "/terms", "/resources", "/resources/", "/resources/profitable-but-short-on-cash", "/tools", "/tools/", "/tools/profit-margin-calculator", "/tools/profit-margin-calculator/", "/tools/client-profitability-calculator", "/tools/agency-retainer-pricing-calculator", "/tools/agency-utilization-calculator", "/tools/agency-scope-creep-calculator", "/tools/agency-hourly-rate-calculator", "/tools/agency-capacity-calculator", "/agency", "/agency/", "/signup", "/login", "/pricing", "/pricing/"])(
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
    "/agency/internal",
  ])("never counts non-public path %s", (path) => expect(isPublicAnalyticsPath(path)).toBe(false));
});

describe("sanitizePublicPageViewUrl", () => {
  it("keeps only utm_* parameters and drops the fragment", () => {
    expect(
      sanitizePublicPageViewUrl(
        "https://opsiq.solutions/resources/cash-gap?utm_source=linkedin&utm_campaign=launch&email=a%40b.com&token=abc#section"
      )
    ).toBe("https://opsiq.solutions/resources/cash-gap?utm_source=linkedin&utm_campaign=launch");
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
    expect(sanitizePublicPageViewUrl(url)).toBe("https://opsiq.solutions/signup?utm_medium=email&utm_term=cash-flow");
  });

  it("returns null for private pages and unparseable URLs", () => {
    expect(sanitizePublicPageViewUrl("https://opsiq.solutions/owner/finance?businessId=123")).toBeNull();
    expect(sanitizePublicPageViewUrl("not a url")).toBeNull();
  });
});

describe("filterPublicPageView (beforeSend)", () => {
  it("passes a sanitized public page view and drops private ones", () => {
    expect(filterPublicPageView({ type: "pageview", url: "https://opsiq.solutions/?utm_source=x&q=1" })).toEqual({
      type: "pageview",
      url: "https://opsiq.solutions/?utm_source=x",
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
    const out = filterPublicPageView({ type: "event", url: "https://opsiq.solutions/tools/agency-capacity-calculator?income=123456&utm_source=li", name: "calculator_start" });
    expect(out).toEqual({ type: "event", url: "https://opsiq.solutions/tools/agency-capacity-calculator?utm_source=li", name: "calculator_start" });
  });
  it("drops an event raised on a private page", async () => {
    const { filterPublicPageView } = await import("@/lib/analytics/public-page-analytics");
    expect(filterPublicPageView({ type: "event", url: "https://opsiq.solutions/owner/finance", name: "calculator_start" })).toBeNull();
  });
});
