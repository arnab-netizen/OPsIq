-- Bind LOGIN passkey ceremonies to their MFA login challenge. Additive nullable column on a table created in the unapplied 20261212050000.
ALTER TABLE "passkey_challenges" ADD COLUMN "binding_hash" TEXT;
