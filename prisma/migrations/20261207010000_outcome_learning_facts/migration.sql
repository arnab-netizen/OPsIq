-- Additive: append-only human attestation of positive learning-gate facts (owner-approved, reuse-first).
CREATE TABLE "outcome_learning_facts" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "business_id" UUID NOT NULL,
  "outcome_id" TEXT NOT NULL,
  "task_key" TEXT NOT NULL,
  "fact_key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "provenance" TEXT NOT NULL,
  "attested_by_id" UUID NOT NULL,
  "evidence_ref" TEXT NOT NULL,
  "uncertainty" TEXT,
  "supersedes_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outcome_learning_facts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outcome_learning_facts_fact_key_check" CHECK ("fact_key" IN ('QUALITY','ATTRIBUTION','PROFIT_CONFIDENCE')),
  CONSTRAINT "outcome_learning_facts_provenance_check" CHECK ("provenance" IN ('INDEPENDENT','SELF_ATTESTED','UNKNOWN'))
);
CREATE UNIQUE INDEX "outcome_learning_facts_supersedes_id_key" ON "outcome_learning_facts"("supersedes_id");
CREATE INDEX "outcome_learning_facts_workspace_id_outcome_id_fact_key_idx" ON "outcome_learning_facts"("workspace_id","outcome_id","fact_key");
CREATE INDEX "outcome_learning_facts_workspace_id_business_id_idx" ON "outcome_learning_facts"("workspace_id","business_id");

-- One chain root per workspace/outcome/fact (duplicate first attestations are rejected; corrections supersede the head).
CREATE UNIQUE INDEX "outcome_learning_facts_chain_root_key" ON "outcome_learning_facts"("workspace_id","outcome_id","fact_key") WHERE "supersedes_id" IS NULL;
