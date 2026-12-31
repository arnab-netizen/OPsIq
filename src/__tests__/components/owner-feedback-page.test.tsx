/**
 * /owner/feedback — error-rendering safety regression.
 *
 * The save-error path already runs through classifyOperatorError(...)
 * .operatorMessage (see src/app/(authenticated)/owner/feedback/page.tsx).
 * This proves the guarantee end-to-end: whatever raw text a failed
 * POST /api/feedback carries, only the governed operator-safe message ever
 * reaches the DOM — never the server's own error string or a raw
 * Error#message.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import FeedbackPage from "@/app/(authenticated)/owner/feedback/page";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const RAW_SERVER_TEXT =
  "PrismaClientKnownRequestError: connection to database at 10.0.4.12:5432 refused";

/**
 * Waits for the GOVERNED error message to be positively rendered and returns its text. Absence assertions are only meaningful after this:
 * a `waitFor` made of absence checks passes on its first poll, before the failed request has produced any error at all.
 */
async function governedErrorText(): Promise<string> {
  let text = "";
  await waitFor(() => {
    const el = document.querySelector(".text-destructive, [class*='destructive-text']");
    expect(el).not.toBeNull();
    text = el!.textContent ?? "";
    expect(text.length).toBeGreaterThan(0);
  });
  return text;
}

/** A fetch whose outcome is released by the test, so the pre-response state is observable deterministically. */
function deferredFetch(outcome: () => unknown): { release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async () => { await gate; return outcome(); }));
  return { release };
}

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText(/category/i), { target: { value: "BUG" } });
  fireEvent.change(screen.getByLabelText(/what happened/i), {
    target: { value: "Something broke on the goals page." },
  });
}

describe("FeedbackPage — governed error rendering", () => {
  it("never renders the server's raw error string on a failed submission", async () => {
    const { release } = deferredFetch(() => ({ ok: false, status: 500, json: async () => ({ error: RAW_SERVER_TEXT }) }));
    render(<FeedbackPage />);
    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /send feedback/i }));

    // Before the response is released no error exists yet: the test must not treat that state as proof of safety.
    expect(document.querySelector(".text-destructive, [class*='destructive-text']")).toBeNull();
    release();
    const shown = await governedErrorText();
    expect(shown).not.toContain(RAW_SERVER_TEXT);
    expect(screen.queryByText(RAW_SERVER_TEXT)).toBeNull();
    expect(document.body.textContent).not.toContain("10.0.4.12");
  });

  it("never renders a raw thrown Error#message (e.g. a network failure) on submission", async () => {
    const { release } = deferredFetch(() => { throw new TypeError("Failed to fetch: ENOTFOUND internal-db-host.corp.local"); });
    render(<FeedbackPage />);
    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /send feedback/i }));

    expect(document.querySelector(".text-destructive, [class*='destructive-text']")).toBeNull();
    release();
    const shown = await governedErrorText();
    expect(shown).not.toMatch(/ENOTFOUND|internal-db-host|corp\.local|Failed to fetch/i);
    expect(screen.queryByText(/internal-db-host\.corp\.local/i)).toBeNull();
    expect(screen.queryByText(/ENOTFOUND/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/ENOTFOUND|internal-db-host/i);
  });
});
