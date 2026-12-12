-- Multi-location scope (additive): two new tables and one nullable column on delegated_tasks. No backfill; existing tasks keep location_id NULL (workspace-wide).
CREATE TABLE "workspace_locations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMP(3),
    CONSTRAINT "workspace_locations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workspace_locations_status_check" CHECK ("status" IN ('ACTIVE','ARCHIVED'))
);
CREATE UNIQUE INDEX "workspace_locations_workspace_id_name_key" ON "workspace_locations"("workspace_id", "name");
CREATE INDEX "workspace_locations_workspace_id_status_idx" ON "workspace_locations"("workspace_id", "status");
ALTER TABLE "workspace_locations" ADD CONSTRAINT "workspace_locations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "membership_location_scopes" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "membership_location_scopes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "membership_location_scopes_user_id_location_id_key" ON "membership_location_scopes"("user_id", "location_id");
CREATE INDEX "membership_location_scopes_workspace_id_location_id_idx" ON "membership_location_scopes"("workspace_id", "location_id");
ALTER TABLE "membership_location_scopes" ADD CONSTRAINT "membership_location_scopes_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "workspace_locations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delegated_tasks" ADD COLUMN "location_id" UUID;
