"use client";

/** Settings → signed-in devices. Presentation only: the server decides which sessions exist and may be ended. */
import { useCallback, useEffect, useState } from "react";
import { Button, EmptyState, ErrorState, PageContainer, PageHeader } from "@/ui/primitives";
import { governedMutation } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface SessionRow { id: string; createdAt: string; expiresAt: string; ipAddress: string | null; userAgent: string | null; current: boolean }

export function SessionList() {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/sessions");
      if (!res.ok) throw new Error("load");
      setRows(((await res.json()) as { sessions: SessionRow[] }).sessions);
      setFailed(false);
    } catch { setFailed(true); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);

  async function end(row: SessionRow) {
    if (busy) return;
    setBusy(row.id); setError(null);
    try {
      await governedMutation("DELETE", `/api/auth/sessions/${row.id}`);
      if (row.current) { window.location.assign("/login"); return; }
      await load();
    } catch (e) { setError(e); }
    finally { setBusy(null); }
  }

  return (
    <PageContainer>
      <PageHeader title="Signed-in devices" description="End any session you don't recognise. Signing out a device takes effect on its next request." />
      {error != null && <p role="alert" data-testid="session-error" className="text-sm text-destructive">{toOperatorSafeError(error, "action").error}</p>}
      {failed ? <ErrorState title="Couldn't load your devices" message="Please try again." onRetry={() => void load()} />
        : rows === null ? <p className="text-sm text-muted-foreground">Loading…</p>
        : rows.length === 0 ? <EmptyState title="No active sessions" description="You are not signed in anywhere." />
        : (
          <ul data-testid="session-list" className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map((r) => (
              <li key={r.id} data-testid="session-item" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {r.current ? <strong>This device · </strong> : null}{r.userAgent ?? "Unknown device"} · signed in {r.createdAt.slice(0, 16).replace("T", " ")} UTC{r.ipAddress ? ` · ${r.ipAddress}` : ""}
                </span>
                <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void end(r)}>{r.current ? "Sign out this device" : "Sign out"}</Button>
              </li>
            ))}
          </ul>
        )}
    </PageContainer>
  );
}
