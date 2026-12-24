import { randomUUID } from "crypto";
import { db } from "@/lib/db";

/**
 * A workspace in which `userId` is an ACTIVE member (owner role). Finance and budget verification now re-check the verifier's standing inside
 * the deciding transaction, so a fixture that records a verification must give the verifier a real, current membership instead of a bare user id.
 * The user row must already exist.
 */
export async function workspaceWithActiveMember(userId: string): Promise<string> {
  const id = randomUUID();
  await db.workspace.create({ data: { id, name: "member-ws", slug: `mw-${id.slice(0, 8)}-${id.slice(9, 13)}` } });
  await db.workspaceMembership.create({ data: { userId, workspaceId: id, role: "owner", isActive: true } });
  return id;
}
