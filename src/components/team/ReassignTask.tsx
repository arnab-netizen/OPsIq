"use client";

/** Hand not-yet-started work to another team member. Presentation only: the server decides authority, status and reporting-line scope. */
import { useEffect, useState } from "react";
import { Button } from "@/ui/primitives";
import { governedMutation } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface Member { userId: string; name: string | null; email: string | null }

export function ReassignTask({ taskId, currentUserId, onDone }: { taskId: string; currentUserId: string | null; onDone: () => void | Promise<void> }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/owner/members").then(async (r) => (r.ok ? ((await r.json()) as { members: Member[] }).members : [])).then((m) => { if (live) setMembers(m); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  async function submit() {
    if (busy || !to || !reason.trim()) return;
    setBusy(true); setError(null);
    try {
      await governedMutation("POST", `/api/owner/tasks/${taskId}/reassign`, { newAssigneeId: to, reason: reason.trim() });
      setTo(""); setReason("");
      await onDone();
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  return (
    <form noValidate data-testid="reassign-form" className="flex flex-wrap items-end gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="flex flex-col gap-1">Reassign to
        <select value={to} onChange={(e) => setTo(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3">
          <option value="">Choose a person</option>
          {members.filter((m) => m.userId !== currentUserId).map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email ?? "Member"}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1">Reason
        <input value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
      </label>
      <Button type="submit" isLoading={busy} disabled={busy || !to || !reason.trim()}>Reassign</Button>
      {error != null && <p role="alert" data-testid="reassign-error" className="w-full text-destructive">{toOperatorSafeError(error, "action").error}</p>}
    </form>
  );
}
