# Consolidated account-holder session (proposed 2026-12-06)

One session. Do not paste credentials, codes or identity documents into chat. Items are owner-only because they need an authenticated provider account, an attestation or a business decision.

## A. Read-only checks (≈20 min) — report back status text only
1. Intuit developer portal → app → production keys / app assessment status: not started, in review, approved, or changes requested. Note app type (external commercial; do not declare internal-only).
2. Paddle dashboard → business/seller verification and domain verification status. Alternatively save a read-only API key with `verification.read` through the environment credential form so `GET /verifications?verification_type=onboarding` can be run.
3. Confirm which Paddle account/seller identity (individual, sole trader or company) and jurisdiction the founder will use; ask Paddle support whether that identity is eligible and whether pure consulting services are permitted.
4. Channel access: which of LinkedIn, Facebook, Medium and any communities the owner can post in, and each platform's rules for inviting people to evaluate a tool.

## B. Decisions (one answer each)
1. Pricing: approve, change or withhold the $49 pilot price. Default: withheld.
2. Acquisition: confirm the 2026-11-20 policy stands (default) and whether the owner will personally message warm contacts from their own channel.
3. Legal: engage qualified legal/tax review (spend authority needed if paid) or defer paid customers. Default: defer paid customers.
4. Release hold: lift or keep for the narrow candidates needed for demonstration. Default: keep.

## C. Non-delegable provider steps
Intuit questionnaire attestations and submission; Paddle identity verification and attestations; any signature on processor agreements.

## D. Claude prepares in parallel
Intuit questionnaire answers from verified implementation (SOURCE_VERIFIED facts only, gaps marked), invitation copy for permitted channels, participant evaluation instructions and measurement forms.
