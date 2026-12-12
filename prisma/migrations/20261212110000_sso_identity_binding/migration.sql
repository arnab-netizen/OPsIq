-- SSO hardening: browser-bound, config-bound login transactions and issuer/subject identity binding. Additive; the SSO tables were created in the unapplied 20261212100000, so the new NOT NULL columns have no existing rows to backfill.
DELETE FROM "sso_login_states";
ALTER TABLE "sso_login_states" ADD COLUMN "browser_binding_hash" TEXT NOT NULL;
ALTER TABLE "sso_login_states" ADD COLUMN "config_binding" TEXT NOT NULL;
ALTER TABLE "sso_login_states" ADD COLUMN "link_user_id" UUID;
CREATE TABLE "user_sso_identities" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "issuer" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_login_at" TIMESTAMP(3),
  CONSTRAINT "user_sso_identities_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "user_sso_identities_workspace_id_issuer_subject_key" ON "user_sso_identities"("workspace_id", "issuer", "subject");
CREATE UNIQUE INDEX "user_sso_identities_workspace_id_user_id_issuer_key" ON "user_sso_identities"("workspace_id", "user_id", "issuer");
ALTER TABLE "user_sso_identities" ADD CONSTRAINT "user_sso_identities_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
