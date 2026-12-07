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
  CONSTRAINT "outcome_learning_facts_provenance_check" CHECK ("provenance" IN ('INDEPENDENT','SELF_ATTESTED','UNKNOWN')),
  CONSTRAINT "outcome_learning_facts_evidence_check" CHECK (length(btrim("evidence_ref")) > 0)
);
CREATE UNIQUE INDEX "outcome_learning_facts_supersedes_id_key" ON "outcome_learning_facts"("supersedes_id");
CREATE INDEX "outcome_learning_facts_workspace_id_outcome_id_fact_key_idx" ON "outcome_learning_facts"("workspace_id","outcome_id","fact_key");
CREATE INDEX "outcome_learning_facts_workspace_id_business_id_idx" ON "outcome_learning_facts"("workspace_id","business_id");

-- A correction must supersede the head of the same workspace/outcome/fact chain.
CREATE FUNCTION outcome_learning_fact_chain_check() RETURNS TRIGGER AS $$
DECLARE prev RECORD;
BEGIN
  IF NEW."supersedes_id" IS NOT NULL THEN
    SELECT "workspace_id","outcome_id","fact_key" INTO prev FROM "outcome_learning_facts" WHERE "id" = NEW."supersedes_id";
    IF NOT FOUND OR prev."workspace_id" <> NEW."workspace_id" OR prev."outcome_id" <> NEW."outcome_id" OR prev."fact_key" <> NEW."fact_key" THEN
      RAISE EXCEPTION 'outcome_learning_facts: a correction must supersede a fact of the same workspace, outcome and key'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;
CREATE TRIGGER outcome_learning_facts_chain BEFORE INSERT ON "outcome_learning_facts"
  FOR EACH ROW EXECUTE FUNCTION outcome_learning_fact_chain_check();

-- Reuse the existing append-only guard (UPDATE never; DELETE only under an authorised privacy erasure of this business).
CREATE TRIGGER outcome_learning_facts_append_only BEFORE UPDATE OR DELETE ON "outcome_learning_facts"
  FOR EACH ROW EXECUTE FUNCTION owner_outcome_persistence_append_only();

-- One chain root per workspace/outcome/fact (duplicate first attestations are rejected; corrections supersede the head).
CREATE UNIQUE INDEX "outcome_learning_facts_chain_root_key" ON "outcome_learning_facts"("workspace_id","outcome_id","fact_key") WHERE "supersedes_id" IS NULL;
