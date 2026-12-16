import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({ allowed: vi.fn(), token: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {}, getDbInstance: vi.fn().mockResolvedValue({}) }));
vi.mock("@/infra/audit", () => ({ emitAuditEvent: m.audit }));
vi.mock("@/services/external-systems/spreadsheet-allowlist.service", () => ({ isSpreadsheetAllowed: m.allowed }));
vi.mock("@/services/external-systems/token-lifecycle.service", () => ({ getValidOAuthToken: m.token }));

import { readAllowlistedSheet, MAX_SHEET_PREVIEW_ROWS } from "@/services/external-systems/governed-sheet-read.service";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const base = { workspaceId: "ws", actorId: "u", connectionId: "c", spreadsheetId: ID };
const sim = (values: string[][], status = 200) => vi.fn(async () => new Response(JSON.stringify({ values }), { status }));
beforeEach(() => { m.allowed.mockReset(); m.token.mockReset(); m.audit.mockReset(); });

describe("governed read-only sheet read (G6, simulated provider)", () => {
  it("refuses a sheet that is not allowlisted and never fetches", async () => {
    m.allowed.mockResolvedValue(false);
    const f = sim([]);
    await expect(readAllowlistedSheet({ ...base, fetchImpl: f })).rejects.toThrow(/allowlist/);
    expect(f).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("requires a live connection token (expired/missing ⇒ reconnect, no fetch)", async () => {
    m.allowed.mockResolvedValue(true); m.token.mockResolvedValue(null);
    const f = sim([]);
    await expect(readAllowlistedSheet({ ...base, fetchImpl: f })).rejects.toThrow(/reconnect/);
    expect(f).not.toHaveBeenCalled();
  });
  it("reads with a GET to the values endpoint only, returns a preview, and audits counts without cell values", async () => {
    m.allowed.mockResolvedValue(true); m.token.mockResolvedValue({ accessToken: "tok" });
    const f = sim([["Name", "Amount"], ["Ana", "10"], ["Raj", "20"]]);
    const r = await readAllowlistedSheet({ ...base, fetchImpl: f });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("GET");
    expect(url).toContain(`/v4/spreadsheets/${ID}/values/`);
    expect(r).toMatchObject({ totalRows: 2, truncated: false, headers: ["Name", "Amount"] });
    expect(r.preview.recordCount).toBe(2);
    const payload = JSON.stringify(m.audit.mock.calls[0][0]);
    expect(payload).toContain("external.spreadsheet_read");
    expect(payload).not.toContain("Ana");
  });
  it("bounds the preview", async () => {
    m.allowed.mockResolvedValue(true); m.token.mockResolvedValue({ accessToken: "tok" });
    const rows = [["A"], ...Array.from({ length: MAX_SHEET_PREVIEW_ROWS + 25 }, (_, i) => [String(i)])];
    const r = await readAllowlistedSheet({ ...base, fetchImpl: sim(rows) });
    expect(r.truncated).toBe(true);
    expect(r.preview.recordCount).toBe(MAX_SHEET_PREVIEW_ROWS);
    expect(r.totalRows).toBe(MAX_SHEET_PREVIEW_ROWS + 25);
  });
  it("rejects an invalid spreadsheet id (SSRF-safe URL construction) before any fetch", async () => {
    m.allowed.mockResolvedValue(true); m.token.mockResolvedValue({ accessToken: "tok" });
    const f = sim([]);
    await expect(readAllowlistedSheet({ ...base, spreadsheetId: "../evil?x=1", fetchImpl: f })).rejects.toBeTruthy();
    expect(f).not.toHaveBeenCalled();
  });
});
