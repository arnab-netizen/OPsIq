# OpsIQ

OpsIQ is being built as a comprehensive, owner-controlled business operating intelligence and execution system: it helps owners start, operate, recover, improve, grow and scale a business while progressively reducing their workload. This README separates four things so none is mistaken for another: the permanent objective, what is verified and reachable today, what is preview or restricted, and what must still be completed.

**[Live beta: o-ps-iq.vercel.app](https://o-ps-iq.vercel.app)**

## A. Permanent product objective

The authoritative statement is [`docs/opsiq-governance/PERMANENT_PRODUCT_OBJECTIVE.md`](docs/opsiq-governance/PERMANENT_PRODUCT_OBJECTIVE.md). In short:

- Every domain runs one governed lifecycle: Business Facts, Business Condition, Diagnosis, Alternative Evaluation, Decision, Authority Validation, Approval or Standing Policy, Execution, Monitoring, Proof, Outcome, Learning, Reassessment.
- Owner-controlled does not mean owner-executed. Material decisions stay with the owner; routine authorized work is meant to be delegated or automated where it is safe and justified.
- Domains are completed one at a time. That is a sequencing strategy and does not reduce the scope.
- Scope: finance and cash protection, sales, marketing, customers, operations and SOPs, staff and training, procurement, inventory, equipment, compliance, risk, opportunities, startup, strategy, and remote or multi-location ownership.

## B. Verified and reachable today (controlled beta)

Start Here onboarding, Home dashboard, Money / Sales / Operations diagnosis, Actions and Tasks, Evidence & Trust, Results (recorded outcomes), Vendors, Customer records, a QuickBooks Online read-only connection, and user accounts.

Today an individual owner approves and carries out their own actions. This is a current limit of the beta and not a design principle: team invitations are disabled until a secure invitation lifecycle exists. OpsIQ does not send, change or execute anything in a business without owner approval.

## C. Preview or restricted

Reachable but not yet part of the core beta workflow: Recovery, Strategy, Marketing & Campaigns, Compliance, Procurement, and Starting Up. Some further capabilities exist in the codebase as services or APIs without a customer-facing screen, and are not offered as available. An AI Copilot and additional third-party integrations are not yet customer-facing.

## D. Still to be completed

Secure team invitations and delegated execution with independent proof review, learning and scheduled reassessment across every domain, remote and multi-location operations, offline capture, and live billing. Each restriction and its closure condition are recorded in the objective document. Nothing in this section is available today.

## How it works

```
facts -> condition -> diagnosis -> decision -> approval -> execution -> proof -> outcome -> learning -> reassessment
```

The beta currently exercises the first part of this loop for one owner: a deterministic diagnosis engine (with an optional LLM-assisted layer) ranks findings into one governed owner decision, attaches a recommended action, and records the verified outcome so it can inform later diagnoses.

## Tech stack

- [Next.js](https://nextjs.org/) 16 (App Router) + [React](https://react.dev/) 19
- [TypeScript](https://www.typescriptlang.org/), strict mode
- [Prisma](https://www.prisma.io/) 7 + PostgreSQL ([Neon](https://neon.tech/) in production)
- [Zod](https://zod.dev/) for schema validation
- [Vitest](https://vitest.dev/) for testing, [Playwright](https://playwright.dev/) for browser/e2e
- Deployed on [Vercel](https://vercel.com/)

## Local development

Requires Node 20 (see `.nvmrc`) and a local or hosted PostgreSQL instance.

```bash
npm install
cp .env.example .env
# edit .env — at minimum, set DATABASE_URL
npm run db:migrate:deploy
npm run db:generate
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Environment variables

See [`.env.example`](.env.example) for the full, documented list. Only `DATABASE_URL`, `NODE_ENV`, and `NEXT_PUBLIC_APP_URL` are required to boot and serve the core customer journey (signup, login, diagnosis) — everything else (Stripe billing, AI providers, external connectors, observability) is optional and fails closed (disabled, not broken) when unset.

Never commit real credentials. `.env.example` and `.env.staging.example` should only ever contain placeholder values.

## Database setup

```bash
npm run db:migrate:deploy   # apply pending migrations
npm run db:generate         # generate the Prisma client
npm run db:studio           # browse the DB with Prisma Studio
```

## Running tests

```bash
npm test              # fast suite, no DB required
TEST_WITH_DB=true npm run test:all   # full suite including DB-backed tests
```

Tests that need a real database only run when `TEST_WITH_DB=true` is set; the default `npm test` run does not require `DATABASE_URL`.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability. Please do not open a public issue for security reports.

## Contributing

This repository is public so the code is inspectable, but it is not currently accepting external code contributions. See [CONTRIBUTING.md](CONTRIBUTING.md) for details, and feel free to open issues for bugs or questions.

## License

This source repository may be publicly viewable, but it is **not open source**. All copyright in this repository remains with the project owner. No open-source license (or any other license) is granted by this repository: viewing the code does not give you permission to reuse, redistribute, modify, or commercially exploit it.

Your ability to view, fork, or star this repository on GitHub is governed by [GitHub's Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), which are unaffected by anything in this repository. That platform-level ability to view or fork is separate from, and does not itself grant, any copyright license to the code.

If you're interested in licensing this software for another use, contact the project owner.
