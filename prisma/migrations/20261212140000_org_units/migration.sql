-- Optional organisation structure (additive; no backfill; solopreneur workspaces have no rows).
CREATE TABLE "org_units" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent_id" UUID,
    "business_id" UUID,
    "shared_service" BOOLEAN NOT NULL DEFAULT false,
    "serves_business_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "legal_details" JSONB,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMP(3),
    CONSTRAINT "org_units_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "org_units_kind_check" CHECK ("kind" IN ('LEGAL_ENTITY','DEPARTMENT','TEAM')),
    CONSTRAINT "org_units_status_check" CHECK ("status" IN ('ACTIVE','ARCHIVED'))
);
CREATE UNIQUE INDEX "org_units_workspace_id_kind_name_key" ON "org_units"("workspace_id", "kind", "name");
CREATE INDEX "org_units_workspace_id_status_idx" ON "org_units"("workspace_id", "status");
ALTER TABLE "org_units" ADD CONSTRAINT "org_units_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "org_units" ADD CONSTRAINT "org_units_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "org_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "org_unit_members" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "is_lead" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "org_unit_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "org_unit_members_unit_id_user_id_key" ON "org_unit_members"("unit_id", "user_id");
CREATE INDEX "org_unit_members_workspace_id_user_id_idx" ON "org_unit_members"("workspace_id", "user_id");
ALTER TABLE "org_unit_members" ADD CONSTRAINT "org_unit_members_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "org_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;
