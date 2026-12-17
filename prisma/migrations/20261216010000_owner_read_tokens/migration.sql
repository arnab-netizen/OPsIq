-- Additive: revocable, expiring, read-only agent credentials (sha256 at rest, workspace-scoped).
CREATE TABLE "owner_read_tokens" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "owner_read_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "owner_read_tokens_token_hash_key" ON "owner_read_tokens"("token_hash");
CREATE INDEX "owner_read_tokens_workspace_id_idx" ON "owner_read_tokens"("workspace_id");
ALTER TABLE "owner_read_tokens" ADD CONSTRAINT "owner_read_tokens_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
