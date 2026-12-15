"use client";

/** /owner/locations — create and archive locations. Presentation only; who may manage and what is allowed is decided server-side. */
import { useCallback, useEffect, useState } from "react";
import { Button, EmptyState, ErrorState, PageContainer, PageHeader } from "@/ui/primitives";
import { useCapabilities } from "@/context/capabilities-context";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { governedMutation } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface Loc { id: string; name: string }

export function LocationsManager() {
  const canManage = useCapabilities().includes(CAPABILITIES.OWNER_MANAGE);
  const [rows, setRows] = useState<Loc[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try { const r = await fetch("/api/owner/locations"); if (!r.ok) throw new Error("load"); setRows(((await r.json()) as { locations: Loc[] }).locations); setFailed(false); }
    catch { setFailed(true); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await fn();
      await load();
    } catch (e) { setError(e); } finally { setBusy(false); }
  }

  return (
    <PageContainer>
      <PageHeader title="Locations" description="Sites or units you run. Work tied to a location can only be given to you, an admin, or someone you assign to that location." />
      {error != null && <p role="alert" data-testid="location-error" className="text-sm text-destructive">{toOperatorSafeError(error, "action").error}</p>}
      {canManage && (
        <form noValidate className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await governedMutation("POST", "/api/owner/locations", { name }); setName(""); }); }}>
          <label className="flex flex-col gap-1 text-sm">New location name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} className="min-h-11 rounded-md border border-border bg-background px-3" />
          </label>
          <Button type="submit" isLoading={busy} disabled={busy || name.trim() === ""}>Add location</Button>
        </form>
      )}
      {failed ? <ErrorState title="Couldn't load locations" message="Please try again." onRetry={() => void load()} />
        : rows === null ? <p className="text-sm text-muted-foreground">Loading…</p>
        : rows.length === 0 ? <EmptyState title="No locations yet" description="Add one if you run more than one site." />
        : (
          <ul data-testid="location-list" className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map((l) => (
              <li key={l.id} data-testid="location-item" className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                <span className="[overflow-wrap:anywhere]">{l.name}</span>
                {canManage && <Button type="button" variant="outline" disabled={busy} onClick={() => void act(() => governedMutation("DELETE", `/api/owner/locations/${l.id}`))}>Archive</Button>}
              </li>
            ))}
          </ul>
        )}
    </PageContainer>
  );
}
