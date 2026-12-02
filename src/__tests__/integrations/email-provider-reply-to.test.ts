import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getEmailProvider, resetEmailProvider } from "@/lib/integrations/email-provider";
import { CONTACT_EMAIL } from "@/lib/contact";

describe("transactional email Reply-To", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    process.env.RESEND_API_KEY = "test-key-not-real";
    process.env.ALERT_FROM_EMAIL = "no-reply@opsiq.solutions";
    resetEmailProvider();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
    delete process.env.ALERT_FROM_EMAIL;
    resetEmailProvider();
  });

  async function sentPayload(msg: Record<string, unknown>) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x" }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await getEmailProvider()!.send({ to: "a@example.org", subject: "s", html: "<p>h</p>", ...msg });
    return JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
  }

  it("sets reply_to to the canonical contact mailbox by default (not the no-reply sender)", async () => {
    const p = await sentPayload({});
    expect(p.from).toBe("no-reply@opsiq.solutions");
    expect(p.reply_to).toBe(CONTACT_EMAIL);
    expect(p.reply_to).toBe("contact.us@opsiq.solutions");
  });
  it("honours an explicit replyTo", async () => {
    expect((await sentPayload({ replyTo: "ops@opsiq.solutions" })).reply_to).toBe("ops@opsiq.solutions");
  });
  it("never uses the undotted contactus@ variant", async () => {
    expect(JSON.stringify(await sentPayload({}))).not.toContain("contactus@");
  });
});
