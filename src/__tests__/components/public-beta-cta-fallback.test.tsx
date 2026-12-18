// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { render, cleanup } from "@testing-library/react";

vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
import { BetaAccessCta } from "@/components/landing/BetaAccessCta";
import { PublicBetaCta } from "@/components/landing/PublicBetaCta";
import { resetPublicAdmissionModeCache } from "@/lib/public-admission-client";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetPublicAdmissionModeCache(); });

describe("request-access CTA without JavaScript", () => {
  it("ships a <noscript> navigable link to the fallback page and hides the JS-only button", () => {
    const { container } = render(<BetaAccessCta triggerLabel="Request beta access" triggerClassName="x" fallbackHref="/beta" />);
    expect(container.querySelector("button[data-beta-js-trigger]")).not.toBeNull();
    const html = renderToStaticMarkup(<BetaAccessCta triggerLabel="Request beta access" triggerClassName="x" fallbackHref="/beta" />);
    expect(html).toMatch(/<noscript>.*\[data-beta-js-trigger\]\{display:none!important\}.*<a href="\/beta"[^>]*>Request beta access<\/a><\/noscript>/);
  });
});

describe("unresolved admission CTA", () => {
  it("renders a real link to /beta, not a button", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { getByTestId } = render(<PublicBetaCta triggerClassName="x" />);
    const a = getByTestId("check-beta-access-cta");
    expect(a.tagName).toBe("A");
    expect(a.getAttribute("href")).toBe("/beta");
    expect(a.textContent).toBe("Check beta access");
  });
});
