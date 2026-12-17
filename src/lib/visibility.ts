import { db } from "@/lib/db";
import { ForbiddenError } from "@/infra/errors";

export async function assertEngagementAccess(
  userId: string,
  engagementId: string,
  workspaceId: string
): Promise<void> {
  // A malformed id can never be a member engagement; refuse it here (no DB error, no existence leak).
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(engagementId)) {
    throw new ForbiddenError(`User does not have access to engagement: ${engagementId}`);
  }
  const membership = await db.engagementMembership.findFirst({
    where: {
      userId,
      engagementId,
      isActive: true,
      engagement: { workspaceId },
    },
  });

  if (!membership) {
    throw new ForbiddenError(
      `User does not have access to engagement: ${engagementId}`
    );
  }
}
