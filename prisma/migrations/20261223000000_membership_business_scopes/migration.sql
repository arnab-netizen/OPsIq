-- Additive: explicit whole-business assignment of a member (GAP-1/GAP-2 of the A-08 business-delegation reconciliation).
-- No existing table or row is changed; nothing is backfilled (existing site scopes are NOT widened to whole-business authority).
CREATE TABLE "membership_business_scopes" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_business_scopes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "membership_business_scopes_user_id_business_id_key" ON "membership_business_scopes"("user_id", "business_id");
CREATE INDEX "membership_business_scopes_workspace_id_business_id_idx" ON "membership_business_scopes"("workspace_id", "business_id");

-- Composite foreign keys: the membership and the business must belong to the SAME workspace as the row (database-enforced).
ALTER TABLE "membership_business_scopes" ADD CONSTRAINT "membership_business_scopes_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships"("workspace_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "membership_business_scopes" ADD CONSTRAINT "membership_business_scopes_business_id_workspace_id_fkey" FOREIGN KEY ("business_id", "workspace_id") REFERENCES "owner_businesses"("id", "workspace_id") ON DELETE CASCADE ON UPDATE CASCADE;
