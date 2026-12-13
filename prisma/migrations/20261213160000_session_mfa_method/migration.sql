-- Additive, nullable: records which factor class assured a session (per-session phishing-resistance evaluation).
ALTER TABLE "sessions" ADD COLUMN "mfa_method" TEXT;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_mfa_method_check" CHECK ("mfa_method" IS NULL OR "mfa_method" IN ('totp', 'passkey'));
