# Website acquisition engineering — decision package (2026-12-17)

Branch `claude/opsiq-website-acquisition-hiy8vb`, based on main `8e9ad295` (PR #746 merged). Local only: no push, CI, merge, deploy or production change. Deployment suppressed in `vercel.json`.

## 1. Verified baseline
- Production deployment `dpl_CMkKGnPaWFzR2HYZNxNDWfHeKqw6`, built from `c807a485` on `release/firsttry-3-0-0-page-status-2` (Vercel API, READY, target production). Not on main. Production is LIVE_PROVEN for what that commit contains and nothing from PR #746.
- PR #746 features: ENGINEERING_VERIFIED_RELEASE_PENDING. RELEASE_HOLD active, Gate 2 not executed.
- PR #747 (`ab79a7c9`, draft, base = production baseline, 9 files): owner-policy admission copy. Main has a *different* mode-neutral variant (unresolved → plain `/signup` "Get started"), which contradicts the owner policy (direct signup only when OPEN_BETA is positively established).
- Vercel project has no custom firewall config. From this container every request to opsiq.solutions returned a Vercel bot challenge (403, `x-vercel-mitigated: challenge`); live HTML/robots/sitemap therefore UNVERIFIED here, and crawler reachability (Googlebot, Bingbot, OAI-SearchBot, Claude-SearchBot, PerplexityBot) is UNKNOWN. Needs a Search Console URL Inspection / Bing check by the owner.
- Live billing: not open (Pricing says so; `PUBLIC_PRICE_DISPLAY` is null).

## 2. Confirmed defects fixed in this candidate (see commit)
1. Unresolved-admission CTA contradicted owner policy on main (restored PR #747 behaviour; main's WCAG underline test kept).
2. No noindex on API, signed-in and account-utility routes, or on non-production deployments → `X-Robots-Tag` via `next.config.ts` (rendered-header test, includes sitemap-overlap negative control). Verified on a built server: `/login`, `/dashboard`, `/api/*` carry it; `/about`, `/pricing` do not.
3. Homepage showed only the diagnosis loop; added "One owner-controlled system, built step by step" with explicit Available-today vs In-development lists (no dates/prices/guarantees; test pins this).
4. Pricing meta description implied a purchasable plan; body now states free beta / not yet purchasable; prose links underlined (WCAG 1.4.1).

## 3. Reused, unchanged
Sitemap generator (already accurate, no `/pay`, no duplicates), resource JSON-LD (Article, WebApplication, FAQPage, BreadcrumbList), canonical metadata, Vercel Analytics allowlist, Clarity consent policy, existing demo/screenshot/calculators.

## 4. Validation (local)
`tsc --noEmit` clean; `lint:ratchet` pass (12 changed files, 0 changed-file errors; raw `npm run lint` not claimed clean: repo baseline 1741 errors); `npm run build` succeeds; vitest 4 files/82 + 2 files/55 + seo/indexing-policy 4 = all pass. NOT run: `root-route-admission-pool-starvation-hostile.db.test.ts` (needs a migrated disposable DB; the migrate command was blocked by the sandbox classifier) and Playwright/axe.

## 5. Not done / limitations
- Competitor inspection, search-demand research, Core Web Vitals field data, Search Console/Bing data: not obtainable from this container (outbound blocked or no credentials) → UNKNOWN, not zero.
- Analytics allowlist still excludes `/signup`, `/login`, `/pricing`; widening it changes a privacy-reviewed policy and needs owner sign-off. Absence of pageviews there is not zero visits.
- Funnel events (`public_start_free_clicked` etc.) exist; no new instrumentation added.
- Copy hypotheses (headline wording) not tested with customers.

## 6. Release compatibility
This candidate is on main. Production baseline differs, so a website-only release means cherry-picking items 2–4 onto `release/firsttry-3-0-0-page-status-2` together with PR #747 (item 1 is already in #747). `next.config.ts`, `LandingPage.tsx`, `pricing/page.tsx` do not touch core engineering paths. Main convergence: merge #747's presentation files over main's, as done here.

## 7. Owner-only decisions (minimum)
1. Authorise pushing this branch (and CI) — or tell me to fold items 2–4 into a baseline-based branch alongside #747.
2. `robots.ts` currently allows GPTBot, CCBot and Google-Extended (model-training crawlers); no recorded owner content-use decision exists (UNVERIFIED). Search crawlers (OAI-SearchBot, PerplexityBot, Googlebot, Bingbot) do not depend on that. Decide whether to keep or block training crawlers; Claude-SearchBot is not listed (falls under `*` allow).
3. Whether to add `/signup`, `/login`, `/pricing` to the analytics allowlist.

## 8. Addendum — execution control 2026-12-17
**Environment safety.** The shell inherits `DATABASE_URL`/`TEST_DATABASE_URL` pointing at remote Neon staging (`OPSIQ_DB_TARGET=staging`). The repository guard refused them; every test/build/server run here overrides BOTH with a disposable loopback Postgres 16 (`opsiq_web_test`). No remote database, Paddle, Resend or Vercel write was performed (Vercel and Neon use was read-only API listing).

**File ownership boundary (website vs core).** Website owns: `src/components/landing/*`, `src/domain/beta/public-presentation.ts`, `src/lib/public-admission-client.ts`, `src/app/{pricing,signup,about,beta,terms,privacy,refund-policy,resources,tools,agency}`, `content/resources/*`, `src/services/public-site/*`, `next.config.ts` header rules for indexing, `vercel.json` branch suppression, `src/__tests__/seo/*`. Shared files touched (single-line or additive; core must not be reverted by them): `next.config.ts`, `vercel.json`. Not touched: schema, services/auth, approvals, billing, owner-mode, scheduler.

**Rendered accessibility audit (built server, axe wcag2a/2aa/21aa/22aa, iPhone 390px and desktop 1280px, 12 public routes).** Zero violations on 11 routes; one confirmed defect: `/signup` "Beta registration isn't open" notice contrast 4.34:1 (needs 4.5) — fixed (`text-foreground`). No horizontal overflow, one h1 and 200 status on every route. Caveat: the admission lookup fails against the empty local DB, so the OPEN_BETA and INVITE_ONLY signup states were not rendered by axe; manual-entry page has the same muted-on-muted pattern but is authenticated and unaudited.

**Research status (network-limited, all UNVERIFIED unless stated).** Fetched: Claude pricing page (segments, free tier, prices published, no outcome-led hero) and Anthropic's crawler page (ClaudeBot=training, Claude-SearchBot=search, Claude-User=user fetch; all honour robots.txt). Search-snippet only: OpenAI separates OAI-SearchBot (ChatGPT search) from GPTBot (training), so blocking GPTBot does not remove search inclusion; Perplexity-User generally ignores robots.txt; Google-Extended is a token that third parties say does not affect Search; Bing AI Performance report in public preview since 2026-02-10. NOT reachable: openai.com, developers.google.com, asana.com, G2, Capterra, Reddit — competitor onboarding/complaints, Google/Bing official text, search demand and Vercel's preview-noindex behaviour remain UNVERIFIED. Owner action: allow those hosts for the session or run the checks directly.
Practical conclusion: `robots.ts` need not allow training crawlers for search visibility; Claude-SearchBot, Googlebot and Bingbot are covered by `*`. Whether to block GPTBot/CCBot/Google-Extended/ClaudeBot remains an owner content-use decision.

## 9. Status ledger
| Status | State | Evidence |
|---|---|---|
| WEBSITE_LOCAL_IMPLEMENTATION_COMPLETE | NO (partial) | 5 corrections implemented; research-driven items (comparison copy, signup page title, funnel instrumentation, content plan) not done |
| WEBSITE_LOCAL_VALIDATION_COMPLETE | NO (partial) | tsc, lint:ratchet, build, 95+82+55+4 vitest, axe on 12 routes pass; admission DB test, OPEN_BETA/INVITE_ONLY rendered states and Lighthouse not run |
| WEBSITE_HOSTED_ACCEPTANCE_COMPLETE | NO | not pushed; no hosted preview |
| WEBSITE_PRODUCTION_RELEASE_COMPLETE | NO | RELEASE_HOLD; owner-only |
| WEBSITE_COMMERCIAL_EFFECTIVENESS_PROVEN | NO / UNKNOWN | no field analytics, Search Console or Bing data available |
