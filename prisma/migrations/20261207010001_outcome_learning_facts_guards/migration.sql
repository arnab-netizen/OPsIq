-- Guards for outcome_learning_facts (functions/triggers: not additive-batch eligible; applied through the owner-gated path after the table migration).
-- A correction must supersede the head of the same workspace/outcome/fact chain.
CREATE FUNCTION outcome_learning_fact_chain_check() RETURNS TRIGGER AS $$
DECLARE prev RECORD;
BEGIN
  IF NEW."evidence_ref" !~ '^proof:[0-9a-fA-F-]{36}$' THEN
    RAISE EXCEPTION 'outcome_learning_facts: evidence_ref must reference a proof (proof:<uuid>)' USING ERRCODE = 'check_violation';
  END IF;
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

