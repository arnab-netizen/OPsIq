import { db } from "@/lib/db";

/**
 * Server-side proof that the caller is the workspace OWNER (membership role "owner",
 * active, not removed/suspended/offboarded). OWNER_MANAGE alone is not owner proof:
 * a membership with role "admin" also holds that capability. Owner-only mutations
 * (safety-gate opt-out, approval memory, standing instructions, SOP approve/retire)
 * must pass this result — never a literal `true` — as `actorIsOwner`.
 */
export async function isActiveWorkspaceOwner(workspaceId: string, userId: string): Promise<boolean> {
  if (!workspaceId || !userId) return false;
  const m = await db.workspaceMembership.findFirst({
    where: { workspaceId, userId, role: "owner", isActive: true, removedAt: null, suspendedAt: null, offboardedAt: null },
    select: { id: true },
  });
  return m !== null;
}
