"use client";

/**
 * Read-only Google Sheet preview (G6). Presentation only: the server enforces the allowlist, the connection token, row bounds and
 * audit; this form sends three identifiers and renders what comes back. It cannot write or import anything.
 */
import { useState } from "react";
import { Button, PageHeader, PageContainer } from "@/ui/primitives";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface Preview { spreadsheetId: string; headers: string[]; totalRows: number; truncated: boolean; preview: { parsedRows: Array<{ original: Record<string, unknown> }> } }

export function SheetPreview() {
  const [connectionId, setConnectionId] = useState("");
  const [spreadsheetId, setSpreadsheetId] = useState("");
  const [range, setRange] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<Preview | null>(null);

  async function load(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setNotice(null); setData(null);
    const p = new URLSearchParams({ connectionId, spreadsheetId });
    if (range.trim()) p.set("range", range.trim());
    try {
      const res = await fetch(`/api/owner/sheet-preview?${p.toString()}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The route returns an operator-safe message for allowlist/connection refusals; anything else is generic.
        const msg = body?.error?.message || (typeof body?.error === "string" ? body.error : "");
        setNotice(msg || toOperatorSafeError(new Error(`status ${res.status}`), "load").error);
        return;
      }
      setData(body as Preview);
    } catch (err) {
      setNotice(toOperatorSafeError(err, "network").error);
    } finally {
      setBusy(false);
    }
  }

  const input = "border rounded px-2 py-2 text-sm min-h-[44px] bg-card w-full";
  const rows = data?.preview.parsedRows.slice(0, 20) ?? [];
  return (
    <PageContainer narrow>
      <PageHeader title="Sheet preview" description="Read-only. Only spreadsheets on your allowlist can be previewed; nothing is imported or changed." />
      <form onSubmit={load} className="mt-4 space-y-3">
        <label className="block text-sm">Connection ID<input className={input} value={connectionId} onChange={(e) => setConnectionId(e.target.value)} required /></label>
        <label className="block text-sm">Spreadsheet ID<input className={input} value={spreadsheetId} onChange={(e) => setSpreadsheetId(e.target.value)} required /></label>
        <label className="block text-sm">Range (optional, e.g. Sheet1!A:Z)<input className={input} value={range} onChange={(e) => setRange(e.target.value)} /></label>
        <Button type="submit" disabled={busy} className="min-h-[44px] px-3 text-sm">{busy ? "Reading…" : "Preview"}</Button>
      </form>
      {notice && <p role="alert" className="mt-3 text-sm text-[var(--destructive-text)]">{notice}</p>}
      {data && (
        <div className="mt-4" role="status">
          <p className="text-sm">{data.totalRows} row(s){data.truncated ? " (preview shows the first rows only)" : ""}</p>
          <div className="overflow-x-auto mt-2">
            <table className="text-sm border-collapse">
              <thead><tr>{data.headers.map((h) => <th key={h} className="border px-2 py-1 text-left">{h}</th>)}</tr></thead>
              <tbody>{rows.map((r, i) => <tr key={i}>{data.headers.map((h) => <td key={h} className="border px-2 py-1">{String(r.original[h] ?? "")}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </div>
      )}
    </PageContainer>
  );
}
