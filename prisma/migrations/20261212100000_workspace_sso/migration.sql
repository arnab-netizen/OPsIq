-- Per-workspace OIDC SSO: configuration (secret encrypted at rest) and single-use login state. Additive.
CREATE TABLE "workspace_sso_configs" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "issuer" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "client_secret_enc" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "created_by_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "workspace_sso_configs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "workspace_sso_configs_workspace_id_key" ON "workspace_sso_configs"("workspace_id");
ALTER TABLE "workspace_sso_configs" ADD CONSTRAINT "workspace_sso_configs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "sso_login_states" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "state_hash" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "code_verifier_enc" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "browser_binding_hash" TEXT NOT NULL,
  "config_binding" TEXT NOT NULL,
  "link_user_id" UUID,
  CONSTRAINT "sso_login_states_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sso_login_states_state_hash_key" ON "sso_login_states"("state_hash");
CREATE INDEX "sso_login_states_expires_at_idx" ON "sso_login_states"("expires_at");
ALTER TABLE "sso_login_states" ADD CONSTRAINT "sso_login_states_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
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
