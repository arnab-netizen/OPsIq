/**
 * /beta (Beta Notice) — server-resolved admission mode consistency.
 *
 * Before this fix, BetaNoticePage never read the real admission mode: PublicBetaText/
 * PublicBetaSwitch always rendered with initialMode=null, so the page showed the stricter
 * INVITE_ONLY wording on first paint even when production was OPEN_BETA -- exactly the
 * inconsistency with the homepage (src/app/page.tsx, which already resolves and passes
 * admissionMode) that this suite guards against regressing.
 */
import { CONTACT_MAILTO } from "@/lib/contact";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@/services/beta/public-presentation.service", () => ({
  getPublicAdmissionMode: vi.fn(),
}));

import BetaNoticePage from "@/app/beta/page";
import { getPublicAdmissionMode } from "@/services/beta/public-presentation.service";
import { presentationForAdmissionMode } from "@/domain/beta/public-presentation";

const getPublicAdmissionModeMock = vi.mocked(getPublicAdmissionMode);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("/beta first paint matches the real, server-resolved admission mode", () => {
  it("under OPEN_BETA, shows the open-registration notice on first paint, never the invitation wording", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("OPEN_BETA");

    const element = await BetaNoticePage();
    const { container } = render(element);

    expect(container.textContent).toMatch(/You can create an account/);
    expect(container.textContent).not.toMatch(/requires an invitation/i);
    expect(container.textContent).toContain(presentationForAdmissionMode("OPEN_BETA").betaNoticeHeading);
  });

  it("under INVITE_ONLY, shows the invitation notice on first paint, never the open-registration wording", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("INVITE_ONLY");

    const element = await BetaNoticePage();
    const { container } = render(element);

    expect(container.textContent).toMatch(/requires an invitation/i);
    expect(container.textContent).not.toMatch(/You can create an account/);
    expect(container.textContent).toContain(presentationForAdmissionMode("INVITE_ONLY").betaNoticeHeading);
  });

  it("when the mode lookup fails (null), shows mode-neutral guidance: neither the open-registration nor the invitation claim", async () => {
    getPublicAdmissionModeMock.mockResolvedValue(null);

    const element = await BetaNoticePage();
    const { container } = render(element);

    const text = container.textContent ?? "";
    expect(text).toMatch(/could not confirm the current ones/i);
    expect(text).not.toMatch(/requires an invitation/i);
    expect(text).not.toMatch(/You can create an account/);
    expect(text).not.toMatch(/closed to new sign-ups/i);
    // A working navigation exists without JavaScript: plain links, not buttons.
    expect(container.querySelector('a[href="/signup"]')).not.toBeNull();
    expect(container.querySelector(`a[href="${CONTACT_MAILTO}"]`)).not.toBeNull();
  });

  it("WAITLIST shows the request-access guidance (a request is accepted), never the open-registration claim", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("WAITLIST");
    const { container } = render(await BetaNoticePage());
    expect(container.textContent).toMatch(/New sign-ups are on a waitlist/i);
    expect(container.textContent).not.toMatch(/requires an invitation/i);
    expect(container.textContent).not.toMatch(/You can create an account/);
    expect(container.textContent).toContain(presentationForAdmissionMode("WAITLIST").betaNoticeHeading);
  });

  it("CLOSED says registration is closed and does not offer sign-up or a request form", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("CLOSED");
    const { container } = render(await BetaNoticePage());
    expect(container.textContent).toMatch(/Registration is closed to new sign-ups for now/);
    expect(container.textContent).not.toMatch(/You can create an account/);
    expect(container.textContent).not.toMatch(/requires an invitation/i);
  });

  it("an invalid mode value is treated as unresolved, never as a specific mode", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("open_beta");
    const { container } = render(await BetaNoticePage());
    expect(container.textContent).toMatch(/could not confirm the current ones/i);
    expect(container.textContent).not.toMatch(/You can create an account/);
  });

  it("resolves the admission mode server-side exactly once per render (no client-side re-fetch required for first paint)", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("OPEN_BETA");

    await BetaNoticePage();

    expect(getPublicAdmissionModeMock).toHaveBeenCalledTimes(1);
  });
});

describe("/beta has a meaningful next step without JavaScript and never loops back only to itself", () => {
  it.each(["INVITE_ONLY", "WAITLIST", "CLOSED", null, "bogus"])("%s: offers a working mailto: path (no JS needed)", async (mode) => {
    getPublicAdmissionModeMock.mockResolvedValue(mode);
    const { container } = render(await BetaNoticePage());
    expect(container.querySelector(`a[href="${CONTACT_MAILTO}"]`)).not.toBeNull();
    // No link from /beta back to /beta (a self-loop).
    expect(container.querySelector('main a[href="/beta"]')).toBeNull();
  });
  it("request-flow states say the homepage form needs JavaScript and point to email as the alternative", async () => {
    for (const mode of ["INVITE_ONLY", "WAITLIST"]) {
      getPublicAdmissionModeMock.mockResolvedValue(mode);
      const { container, unmount } = render(await BetaNoticePage());
      expect(container.textContent).toMatch(/needs JavaScript; email works without it/);
      unmount();
    }
  });
  it("CLOSED does not advertise a request form or homepage request flow", async () => {
    getPublicAdmissionModeMock.mockResolvedValue("CLOSED");
    const { container } = render(await BetaNoticePage());
    expect(container.textContent).not.toMatch(/request form/i);
    expect(container.querySelector('main a[href="/"]')?.textContent ?? "").not.toMatch(/homepage/i);
  });
});
