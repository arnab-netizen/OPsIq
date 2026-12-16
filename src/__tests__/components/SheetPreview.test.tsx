// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { SheetPreview } from "@/components/owner/SheetPreview";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const fill = () => {
  fireEvent.change(screen.getByLabelText(/Connection ID/), { target: { value: "c1" } });
  fireEvent.change(screen.getByLabelText(/Spreadsheet ID/), { target: { value: "1AbCdEfGhIjKlMnOpQ" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
};

describe("SheetPreview", () => {
  it("sends only GET with the three identifiers and renders the returned rows", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ spreadsheetId: "s", headers: ["Name"], totalRows: 1, truncated: false, preview: { parsedRows: [{ original: { Name: "Ana" } }] } }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    render(<SheetPreview />);
    fill();
    await waitFor(() => expect(screen.getByText("Ana")).toBeTruthy());
    const call = (f.mock.calls as unknown as Array<[string, RequestInit | undefined]>)[0];
    expect(call[0]).toContain("/api/owner/sheet-preview?connectionId=c1&spreadsheetId=1AbCdEfGhIjKlMnOpQ");
    expect(call[1]?.method).toBeUndefined();
  });
  it("shows the server's refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "This spreadsheet is not on the workspace allowlist." } }), { status: 403 })));
    render(<SheetPreview />);
    fill();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("allowlist"));
  });
});
