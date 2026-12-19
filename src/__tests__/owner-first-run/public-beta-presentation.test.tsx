// @vitest-environment jsdom
/**
 * Public-beta presentation: "Start free" -> /signup only under OPEN_BETA; the existing request-access flow and
 * wording remain for every other mode; invite-only copy is removed only where it would contradict OPEN_BETA.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { presentationForAdmissionMode } from "@/domain/beta/public-presentation";
import { ANONYMOUS_CLIENT_EVENTS, isAnonymousClientEvent, sanitiseProductEventProps, isProductEventName, PRODUCT_EVENT_NAMES } from "@/domain/analytics/product-events";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import LandingPage from "@/components/landing/LandingPage";
import { PublicBetaCta, PublicBetaText, PublicBetaSwitch } from "@/components/landing/PublicBetaCta";
import { resetPublicAdmissionModeCache } from "@/lib/public-admission-client";

const fetchMock = vi.fn();
const beacon = vi.fn();
beforeEach(() => {
  resetPublicAdmissionModeCache();
  fetchMock.mockReset();
  beacon.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
  beacon.mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("presentation mapping (display only)", () => {
  it("only OPEN_BETA opens registration; request-flow modes keep Request beta access; closed/unresolved/invalid get the neutral Check beta access link", () => {
    for (const m of ["INVITE_ONLY", "WAITLIST"]) {
      const p = presentationForAdmissionMode(m as never);
      expect(p.openRegistration).toBe(false);
      expect(p.requestFlow).toBe(true);
      expect(p.primaryCtaLabel).toBe("Request beta access");
    }
    const closed = presentationForAdmissionMode("CLOSED");
    expect(closed.openRegistration).toBe(false);
    expect(closed.requestFlow).toBe(false);
    expect(closed.primaryCtaLabel).toBe("Registration closed"); // a KNOWN state, never the unresolved "Check beta access"
    expect(closed.primaryCtaHref).toBe("/beta");
    expect(closed.supportingCopy).toMatch(/closed to new sign-ups/);
    for (const m of ["garbage", "open_beta", "", null, undefined, 7, {}]) {
      const p = presentationForAdmissionMode(m as never);
      expect(p.openRegistration).toBe(false);
      expect(p.requestFlow).toBe(false);
      expect(p.primaryCtaLabel).toBe("Check beta access");
      expect(p.primaryCtaHref).toBe("/beta");
    }
    const open = presentationForAdmissionMode("OPEN_BETA");
    expect(open.openRegistration).toBe(true);
    expect(open.primaryCtaLabel).toBe("Start free");
  });
  it("OPEN_BETA copy never claims invitation or invite-only", () => {
    const open = presentationForAdmissionMode("OPEN_BETA");
    expect(JSON.stringify(open)).not.toMatch(/invit/i);
  });
});

describe("homepage under OPEN_BETA", () => {
  it("shows Start free (-> /signup) as the primary CTA in header, hero and final CTA, with no invitation copy", () => {
    const { container } = render(<LandingPage admissionMode="OPEN_BETA" />);
    const ctas = screen.getAllByTestId("start-free-cta");
    expect(ctas.length).toBeGreaterThanOrEqual(3);
    for (const a of ctas) {
      expect(a.getAttribute("href")).toBe("/signup");
      expect(a.textContent).toBe("Start free");
    }
    expect(screen.queryByText(/request beta access/i)).toBeNull();
    expect(container.textContent).not.toMatch(/invit/i);
  });
  it("records public_start_free_clicked as an anonymous, name-only beacon", () => {
    render(<LandingPage admissionMode="OPEN_BETA" />);
    fireEvent.click(screen.getAllByTestId("start-free-cta")[0]);
    expect(beacon).toHaveBeenCalledOnce();
    expect(beacon.mock.calls[0][0]).toBe("/api/product-events");
    expect(fetchMock).not.toHaveBeenCalledWith("/api/product-events", expect.anything());
  });
});

describe("homepage under INVITE_ONLY keeps the governed behaviour", () => {
  it("still offers request-access and invitation wording; no Start free", () => {
    const { container } = render(<LandingPage admissionMode="INVITE_ONLY" />);
    expect(screen.queryByTestId("start-free-cta")).toBeNull();
    expect(screen.getAllByRole("button", { name: /request beta access/i }).length).toBeGreaterThan(0);
    expect(container.textContent).toMatch(/access by invitation/i);
  });
});

describe("statically generated public pages resolve the mode after mount (server still decides signups)", () => {
  it("flips to Start free only when the status endpoint positively says OPEN_BETA", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ enabled: true, admissionMode: "OPEN_BETA" }) });
    render(<PublicBetaCta triggerClassName="x" />);
    expect(screen.queryByTestId("start-free-cta")).toBeNull(); // first paint = unresolved: neutral link to /beta, no direct signup link
    expect(screen.getByTestId("check-beta-access-cta").getAttribute("href")).toBe("/beta");
    await waitFor(() => expect(screen.getByTestId("start-free-cta").getAttribute("href")).toBe("/signup"));
  });
  it("a failed or unusable lookup never offers direct signup (cold-visitor policy); a known invite-only mode keeps request-access", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const failed = render(<PublicBetaCta triggerClassName="x" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("start-free-cta")).toBeNull();
    expect(screen.getByTestId("check-beta-access-cta").getAttribute("href")).toBe("/beta");
    failed.unmount();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ enabled: true, admissionMode: "INVITE_ONLY" }) });
    render(<PublicBetaCta triggerClassName="x" />);
    await waitFor(() => expect(screen.getByRole("button", { name: /request beta access/i })).toBeTruthy());
    expect(screen.queryByTestId("start-free-cta")).toBeNull();
  });
  it("text switches the same way", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ admissionMode: "OPEN_BETA" }) });
    render(<p data-testid="t"><PublicBetaText field="resourceLine" /></p>);
    // Unresolved first paint (and static server HTML) states only what is true in every mode.
    expect(screen.getByTestId("t").textContent).not.toMatch(/invite/i);
    expect(screen.getByTestId("t").textContent).toMatch(/free/i);
    await waitFor(() => expect(screen.getByTestId("t").textContent).toBe("Free during the beta, no credit card required."));
  });
});

describe("a mode change while the tab stays open (no hard reload)", () => {
  const notice = () => (
    <p data-testid="notice">
      <PublicBetaSwitch open="You can create an account at /signup." invite="Access currently requires an invitation." neutral="Check the latest access options." />
    </p>
  );
  const status = (admissionMode: string) => ({ ok: true, json: () => Promise.resolve({ enabled: true, admissionMode }) });

  it("a page opened after the mode becomes OPEN_BETA shows the open guidance, not a cached INVITE_ONLY answer", async () => {
    fetchMock.mockResolvedValue(status("INVITE_ONLY"));
    const first = render(notice());
    expect(screen.getByTestId("notice").textContent).toBe("Check the latest access options."); // first paint = neutral, never a mode claim
    await waitFor(() => expect(screen.getByTestId("notice").textContent).toMatch(/requires an invitation/));
    first.unmount(); // client-side navigation away from the first public page

    fetchMock.mockResolvedValue(status("OPEN_BETA"));
    render(notice()); // client-side navigation to /beta, same document, no reload
    expect(screen.getByTestId("notice").textContent).not.toMatch(/You can create an account/); // first paint never claims open registration
    await waitFor(() => expect(screen.getByTestId("notice").textContent).toMatch(/You can create an account/));
    expect(screen.getByTestId("notice").textContent).not.toMatch(/invitation/i);
  });

  it("goes back to the invitation wording when the mode returns to INVITE_ONLY", async () => {
    fetchMock.mockResolvedValue(status("OPEN_BETA"));
    const first = render(notice());
    await waitFor(() => expect(screen.getByTestId("notice").textContent).toMatch(/You can create an account/));
    first.unmount();

    fetchMock.mockResolvedValue(status("INVITE_ONLY"));
    render(notice());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("notice").textContent).toMatch(/requires an invitation/);
  });

  it("components mounted together on one page still share a single status request", async () => {
    fetchMock.mockResolvedValue(status("OPEN_BETA"));
    render(<>{notice()}<PublicBetaCta triggerClassName="x" /><p data-testid="t"><PublicBetaText field="resourceLine" /></p></>);
    await waitFor(() => expect(screen.getByTestId("start-free-cta")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("analytics contract", () => {
  it("anonymous client events are a closed, name-only allowlist", () => {
    expect([...ANONYMOUS_CLIENT_EVENTS]).toEqual(["public_start_free_clicked", "signup_started"]);
    expect(isAnonymousClientEvent("first_result_viewed")).toBe(false);
    expect(isAnonymousClientEvent("first_trusted_decision_interaction")).toBe(false);
  });
  it("all 17 required funnel events exist", () => {
    for (const n of [
      "public_start_free_clicked", "signup_started", "signup_completed", "email_verified", "first_run_started",
      "business_profile_completed", "first_evidence_saved", "first_diagnosis_completed", "first_result_viewed",
      "first_result_action_accepted", "first_result_corrected", "first_result_improvement_requested",
      "first_trusted_decision_interaction", "cockpit_reached", "returning_owner", "outcome_verification_started", "outcome_verified",
    ]) expect(isProductEventName(n), n).toBe(true);
    expect(PRODUCT_EVENT_NAMES.length).toBeGreaterThanOrEqual(17);
  });
  it("payload sanitiser drops money, names, free text and unknown keys", () => {
    const out = sanitiseProductEventProps({
      revenue: 12000, cashOnHand: 1500, customerName: "Acme", businessName: "Maple", email: "a@b.c", note: "free text",
      timeToFirstValueSeconds: 95, evidenceQuality: "ROUGH_ESTIMATE", confidenceTier: "LOW",
      rating: "not an enum token", reason: "WRONG_PRIORITY", questionsAnswered: 2.5,
    });
    expect(out).toEqual({ timeToFirstValueSeconds: 95, evidenceQuality: "ROUGH_ESTIMATE", confidenceTier: "LOW", reason: "WRONG_PRIORITY" });
  });
  it("numeric props are bounded to whole, non-negative durations/counts", () => {
    expect(sanitiseProductEventProps({ timeToFirstValueSeconds: -1 })).toEqual({});
    expect(sanitiseProductEventProps({ timeToFirstValueSeconds: 1.5 })).toEqual({});
    expect(sanitiseProductEventProps({ timeToFirstValueSeconds: 10 ** 12 })).toEqual({});
    expect(sanitiseProductEventProps({ questionsAnswered: 3 })).toEqual({ questionsAnswered: 3 });
  });
});

describe("unresolved vs explicit admission presentation", () => {
  it("unresolved mode is neutral (mandated wording, no invitation claim); explicit invite-only/waitlist/closed keep their own wording", async () => {
    const { presentationForAdmissionMode: pf } = await import("@/domain/beta/public-presentation");
    for (const m of [null, undefined]) {
      const p = pf(m);
      expect(p.heroBadge).toBe("Free beta · No credit card required");
      expect(p.primaryCtaLabel).toBe("Check beta access");
      expect(p.supportingCopy).toBe("OpsIQ is currently in beta. Check the latest access options to get started.");
      expect(JSON.stringify(p)).not.toMatch(/invit/i);
    }
    for (const m of ["INVITE_ONLY", "WAITLIST"]) expect(pf(m).aboutSentence).toMatch(/invite-only|waitlist|list/i);
  });
});
