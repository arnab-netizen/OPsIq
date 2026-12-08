-- Persistent engagement experiments. Additive new table; no existing data touched.
CREATE TABLE "engagement_experiments" (
  "id" TEXT NOT NULL,
  "workspace_id" UUID NOT NULL,
  "engagement_id" UUID NOT NULL,
  "status" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "document" JSONB NOT NULL,
  "linked_decision_id" TEXT,
  "linked_action_id" TEXT,
  "linked_recommendation_id" TEXT,
  "created_by" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "engagement_experiments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "engagement_experiments_status_check" CHECK ("status" IN ('draft','approved','active','completed','analyzed','archived'))
);
CREATE INDEX "engagement_experiments_workspace_id_engagement_id_idx" ON "engagement_experiments"("workspace_id", "engagement_id");
CREATE INDEX "engagement_experiments_workspace_id_status_idx" ON "engagement_experiments"("workspace_id", "status");
