"use client";

/** /owner/team-authority — set what each member may be given (task types, amount cap). Presentation only; the server decides who may change what. */
import { useCallback, useEffect, useState } from "react";
import { Button, EmptyState, ErrorState, PageContainer, PageHeader } from "@/ui/primitives";

interface Member { userId: string; role: string; managerId?: string | null; name: string | null; email: string | null; allowedTaskTypes: string[]; maxAmountCents: number | null }

function ReportsTo({ m, all, onSaved, onError }: { m: Member; all: Member[]; onSaved: () => Promise<void>; onError: (s: string | null) => void }) {
  async function change(managerId: string) {
    onError(null);
    try {
      const r = await fetch(`/api/owner/members/${m.userId}/manager`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ managerId: managerId || null }) });
      if (!r.ok) { const d = (await r.json().catch(() => ({}))) as { error?: string; message?: string }; throw new Error(d.error ?? d.message ?? "Something went wrong. Please try again."); }
      await onSaved();
    } catch (e) { onError(e instanceof Error ? e.message : "Something went wrong. Please try again."); }
  }
  return (
    <label className="flex flex-col gap-1 text-sm">Reports to
      <select value={m.managerId ?? ""} onChange={(e) => void change(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3">
        <option value="">No one (top level)</option>
        {all.filter((o) => o.userId !== m.userId).map((o) => <option key={o.userId} value={o.userId}>{o.name ?? o.email ?? "Member"}</option>)}
      </select>
    </label>
  );
}

function Row({ m, all, onSaved, onError }: { m: Member; all: Member[]; onSaved: () => Promise<void>; onError: (s: string | null) => void }) {
  const [types, setTypes] = useState(m.allowedTaskTypes.join(", "));
  const [cap, setCap] = useState(m.maxAmountCents === null ? "" : String(m.maxAmountCents / 100));
  const [busy, setBusy] = useState(false);
  async function save() {
    if (busy) return;
    setBusy(true); onError(null);
    try {
      const allowedTaskTypes = types.split(",").map((t) => t.trim()).filter(Boolean);
      const maxAmountCents = cap.trim() === "" ? null : Math.round(Number(cap) * 100);
      const r = await fetch(`/api/owner/members/${m.userId}/authority`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allowedTaskTypes, maxAmountCents }) });
      if (!r.ok) { const d = (await r.json().catch(() => ({}))) as { error?: string; message?: string }; throw new Error(d.error ?? d.message ?? "Something went wrong. Please try again."); }
      await onSaved();
    } catch (e) { onError(e instanceof Error ? e.message : "Something went wrong. Please try again."); } finally { setBusy(false); }
  }
  return (
    <li data-testid="member-authority-item" className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
      <span className="[overflow-wrap:anywhere]">{m.name ?? m.email ?? "Member"} <span className="text-muted-foreground">({m.role})</span></span>
      <ReportsTo m={m} all={all} onSaved={onSaved} onError={onError} />
      {m.role === "owner" || m.role === "admin" ? <span className="text-muted-foreground">Owners and admins are not limited.</span> : (
        <form noValidate className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="flex flex-col gap-1">Allowed task types (comma separated; empty = any)
            <input value={types} onChange={(e) => setTypes(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
          </label>
          <label className="flex flex-col gap-1">Largest amount (empty = no cap)
            <input value={cap} inputMode="decimal" onChange={(e) => setCap(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
          </label>
          <Button type="submit" isLoading={busy} disabled={busy}>Save</Button>
        </form>
      )}
    </li>
  );
}

export function MemberAuthority() {
  const [rows, setRows] = useState<Member[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const r = await fetch("/api/owner/members"); if (!r.ok) throw new Error("load"); setRows(((await r.json()) as { members: Member[] }).members); setFailed(false); }
    catch { setFailed(true); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);
  return (
    <PageContainer>
      <PageHeader title="Delegated authority" description="Limit what each team member can be given: the kinds of work and the largest amount." />
      {error && <p role="alert" data-testid="authority-error" className="text-sm text-destructive">{error}</p>}
      {failed ? <ErrorState title="Couldn't load members" message="Please try again." onRetry={() => void load()} />
        : rows === null ? <p className="text-sm text-muted-foreground">Loading…</p>
        : rows.length === 0 ? <EmptyState title="No members yet" description="Invite people from the team page first." />
        : <ul data-testid="member-authority-list" className="m-0 flex list-none flex-col gap-2 p-0">{rows.map((m) => <Row key={m.userId} m={m} all={rows} onSaved={load} onError={setError} />)}</ul>}
    </PageContainer>
  );
}
