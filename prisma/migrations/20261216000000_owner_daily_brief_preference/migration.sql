-- Additive: opt-in per-owner preference for the in-app daily briefing (default OFF; absent row = not opted in).
CREATE TABLE "owner_daily_brief_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspace_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "owner_daily_brief_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "owner_daily_brief_preferences_workspace_id_user_id_key" ON "owner_daily_brief_preferences"("workspace_id", "user_id");
CREATE INDEX "owner_daily_brief_preferences_enabled_idx" ON "owner_daily_brief_preferences"("enabled");
