# Metafields feature work units

Execution stage for every work unit: local/development branch and local verification, then manual development-to-staging dispatch and staging verification, then reviewed development-to-main promotion and guarded live release only where applicable. An unverified local setup is never accepted as staging evidence. See `docs/development-release-flow.md`.

This queue records work and acceptance contracts. Entries alone do not prove implementation, tests or production readiness; use the linked actual evidence. No Supervisor lease, Worker claim or persistent agent runtime is claimed. It does not replace PHASE-01's rollback certification.

| ID | Module | Work unit | Dependencies | Acceptance evidence |
| --- | --- | --- | --- | --- |
| META-001 | MOD-META-CAPABILITY | Pin API version and inventory owner/type/validation/scopes/storefront matrix | Production rollback state reconciled | Primary docs plus staging GraphQL probes; unsupported entries marked |
| META-002 | MOD-META-DEFINITIONS | Record namespace/access ADR and safe migration | META-001 | Existing values retained, deletion impact reviewed |
| META-003 | MOD-META-DEFINITIONS | Standard template discover/enable and custom create/edit/delete | META-002 | Staging API contracts, pagination, errors |
| META-004 | MOD-META-VALUES | Typed editor for scalar/list/reference values | META-003 | Write/read representative types; invalid data rejected |
| META-005 | MOD-META-THEME | Theme extension Single Field block | META-004 | Theme editor plus desktop/mobile storefront, empty/private states |
| META-006 | MOD-META-THEME | Specifications block with ordering/formatting/design controls | META-005 | Two themes, multiple instances, WCAG checks |
| META-007 | MOD-META-METAOBJECTS | Definitions, entries and reference display | META-001, META-004 | Reusable content end-to-end |
| META-008 | MOD-META-BULK | Previewed CSV and resumable bulk edit | META-004, validated need | Mixed valid/invalid rows, idempotency, job bounds |
| META-009 | MOD-META-THEME | Rich media/reference/FAQ/variant blocks | META-005, META-007 | Typed renderers, variant updates, fallback |
| META-010 | MOD-META-OPERATIONS | Onboarding, permissions, entitlement and diagnostics | META-003, META-005 | Merchant task completion, server-side gate |
| META-011 | MOD-META-OPERATIONS | Staging E2E, accessibility, security, performance and release preflight | META-006, META-009, META-010 | Actual evidence in traceability, safe rollback |
| META-012 | MOD-META-OPERATIONS | Progressive production rollout | META-011, independent rollback certification | Unchanged billing/subscriptions, health, stop/rollback evidence |

At work start, map each ID into the canonical coordination/work queue using authenticated project runtime and preserve module/option/requirement links. Do not mark ready/complete from this table alone.

## Batch 1, 2, 4 implementation

Capability, definition lifecycle and Single Field/Specifications code is implemented on a development-derived feature branch. See `docs/ai/METAFIELDS-BATCH-124-REPORT.md`; META-001/002/003 representative staging acceptance is complete; META-005/006 remain `verification_required` until actual theme acceptance exists. The user authorized self-review for this batch; enforced repository/environment gates remain in effect.

## Batch table items 3, 5, 6

The latest conversation table maps 3 to META-004, 5 to META-007/008/009, and 6 to META-010. These are implemented together on a development-derived branch. See `docs/ai/METAFIELDS-BATCH-356-REPORT.md` for exact bounds, failure evidence and pending browser acceptance. This batch does not claim production release or all-type/all-owner mutation verification.


## Current completion boundary

| Work | Verified | Still required |
| --- | --- | --- |
| META-004 typed values | Complete: representative installed Staging Product, ProductVariant and Collection editor validation/save/reload/cleanup plus product scalar/list/reference/structured and stale conflict; 45 editable codec variants tested locally. See docs/evidence/metafields-value-owner-acceptance-2026-10-17.json. | No META-004 acceptance work remains; broader browser type permutations are in META-011 release preflight. |
| META-007 metaobjects | 6/9 acceptance checks (67%). Exact-development-SHA staging deployment 39249786643 at `2c8402bb6d7324baa08650ca886a478b43aab575` passed exact-SHA CI, isolated migrations, Shopify session/subscription reads, metaobject lifecycle, and the disposable Neon/Shopify contention probe with cleanup. The probe explicitly does not establish authenticated Cloudflare cross-worker browser E2E; see docs/evidence/metafields-staging-acceptance-2026-10-19.json. A controlled authenticated two-tab stale save was rejected and the private Draft fixture was restored after full-page reload; see docs/evidence/metafields-meta007-authenticated-stale-save-2026-10-19.json. | Overlapping authenticated save/delete across separately observed Workers and raw request capture; provider-verified app Pro/public transition. |
| META-008 bulk values | Durable SQLite regression coverage and representative Neon preview/apply, mixed outcomes, isolation/resume; staging write/restore readback passed. | Authenticated CSV file chooser and downloaded-file readback remain in META-011. |
| META-006 Specifications | 3/6 checks (50%); Horizon and Tinker unpublished drafts both render populated Specifications and Single Field blocks in authenticated staging previews. A second Tinker Specifications instance also saved, survived reload, rendered the same populated value, and was removed with the original draft baseline restored. A read-only Tinker mobile preview at 375 CSS px showed both populated values wrapping without visible horizontal clipping. This follow-up also showed the empty/private fallback copy contained within the default Gift Card product column in Tinker mobile and desktop editor previews. See `docs/evidence/metafields-two-theme-populated-render-2026-10-19.json`, `docs/evidence/metafields-specifications-multiinstance-roundtrip-2026-10-19.json`, `docs/evidence/metafields-specifications-mobile-375px-2026-10-19.json`, and `docs/evidence/metafields-specifications-fallback-preview-2026-10-19.json`. | Full 45-setting matrix and two-theme ordering/formatting persistence; responsive acceptance at 320px, tablet, desktop, and 200–400% zoom; keyboard and screen-reader acceptance. The fallback preview is not populated-field evidence and did not yield numeric overflow measurements. |
| META-009 specialized blocks | 2/6 checks (33%); five block source/build contracts and two-theme draft configuration readback. Staging run 39249786643 read back an ACTIVE test `starter-plan` subscription; the authenticated staging Metaobjects page says Pro unlocks public access and saving Active public entries. Existing Size guide QA fixture is Draft. See `docs/evidence/metafields-meta009-starter-public-gating-2026-10-19.json` and `docs/evidence/metafields-staging-acceptance-2026-10-19.json`. | Provider-authorized Pro/public capability for populated Media/Reference Cards/FAQ render; variant-owned refresh and responsive accessibility/performance. No subscription change authorized. |
| META-010 operations | 2/6 checks (33%); staging navigation/diagnostics and granted-scope reads. | Installed Development merchant onboarding, real tier changes, denied-scope recovery and remaining accessibility checks. |
| META-011 assurance | 4/8 checks (50%); local release checks and exact-SHA staging service/lifecycle/race acceptance passed at run 39249786643. Authenticated staging CSV content preview parsed one valid row and left Apply disabled with no Shopify write. A latest retry confirmed the file input is enabled but Playwright received neither a filechooser nor template download event; no file was uploaded and no write was applied. See `docs/evidence/metafields-staging-acceptance-2026-10-19.json` and `docs/evidence/metafields-meta011-csv-preview-2026-10-19.json`. | Full installed E2E, browser-supported CSV file chooser/import and export download events, accessibility/performance, signed privacy delivery/fulfillment, backup/recovery and independent assurance. |
| META-012 production | Not started; HELD pending explicit Live confirmation. | META-011, independent rollback/release gates and explicit Live confirmation. |

The detailed chronological truth report is `docs/ai/METAFIELDS-BATCH-356-REPORT.md`. `verification_required` means implementation exists but its full acceptance evidence is incomplete. User authorization to self-review does not bypass GitHub required checks or protected production release.

The remaining merchant/theme batch uses `docs/ai/METAFIELDS-MERCHANT-THEME-ACCEPTANCE.md`. It records the shipped-JavaScript race/recovery and safe-link findings, fixes, test boundaries and actual browser tasks. Representative installed-browser evidence closes META-004; the other browser work units remain pending.

## Release prerequisite: open pull requests and issues (2026-10-21)

Before the `development → main` release, every open PR and issue below must be merged, closed or explicitly carried forward with a reason. Dependency PRs target `main`, which the release flow does not allow; safe updates are re-applied on `development` and verified there, then the Dependabot PR is closed. Nothing here changes billing or existing subscriptions.

| Item | Target | Planned outcome | Reason / check before acting |
| --- | --- | --- | --- |
| PR #460 public FAQ staging probe | development | Merge | Green CI and staging probe reports public FAQ readback with cleanup. |
| PR #453 continuation release-record CI | development | Review, then merge or close | Rebase on current development; merge only if the validator still matches current records. |
| PR #447 prettier 3.9.10 | main | Re-apply on development, close | Minor; run lint/format. |
| PR #446, #445 typescript-eslint 8.71.2 | main | Re-apply on development, close | Minor; lint + typecheck. |
| PR #279 actions/setup-node 7.1.0 | main | Re-apply on development, close | Minor; workflow integrity validators. |
| PR #278 graphql-config 5.1.8 | main | Close as not applicable | `development` no longer lists graphql-config as a direct dependency. |
| PR #274 Shopify group | main | Re-apply on development, close | Verify auth, billing and session tests plus staging acceptance. |
| PR #273 vite 6.4.4 | main | Re-apply on development, close | Patch; build. |
| PR #201 pg 8.23.1 | main | Close for now | `pg` is pinned to 8.23.0 by the Worker-compatibility contract (`validate_staging_contract.py`, app contracts); bump only with that contract and a staging Neon run. |
| PR #444 @types/node 26 | main | Close | App runs on Node 22 (`engines`); types must stay on 22.x. |
| PR #277 eslint 10 | main | Close for now | Major; current config is eslint 8 (`.eslintrc.cjs`). Separate flat-config migration later. |
| PR #198 @prisma/adapter-pg 7 | main | Close for now | Major; must move together with `prisma`/`@prisma/client` 6.19.3. Separate Prisma 7 migration later. |
| PR #148 draft owner foundation | development | Close as superseded | Product, variant and collection owners shipped through META-003/META-004. Confirm no unique diff first. |
| PR #124 Supabase source canonicalization | main | Close as obsolete | Production moved to Cloudflare + Neon; Supabase cleanup is a separate recorded decision. |
| Issue #4 preserve subscriptions in Cloudflare migration | — | Close as completed | Production cutover, entitlement hotfix and rollback-window certification are recorded complete (`config/ai/project-state.json`). |
| Issue #68 GitHub-managed pull refs follow-up | — | Keep open | Unresolved decision outside the app release; carried forward explicitly. |

Status 2026-10-21: every row above was actioned as planned. #460 merged; #453's App Validation documentation triggers and contract test were ported into the release-record PR and #453 closed; dependency PRs closed after re-application in #461 or with the recorded reason; #148, #124 and issue #4 closed; issue #68 remains open by design.


## Resume checkpoint — 2026-12-06

Production release reliability #493 closed following verified Worker release 47582324957; network maintenance deferred to #534. No feature acceptance count changes. Current isolated staging exact source `ca856c73409b64ec99ef9851ff03acaf8ce16fa1` was accepted in run 47575717873 (direct/Worker rotation, lifecycle, retained-value and META-007 API/Neon probe passed). This is not new installed-browser evidence.

First pending acceptance batch: META-007 (6/9). Use the existing isolated staging installed app, verify its runtime/source and active extension before testing; create a disposable private Draft metaobject with two fields. Open it in two authenticated independent browser contexts; capture sanitized network request evidence for a one-field save (unchanged field omitted, no auth/cookie/merchant identifiers). Coordinate overlapping save/delete on the disposable entry, record request timing, actual independently observed Worker execution identities and outcomes; verify consistent state/guarded conflict and cleanup with independent reload/readback. If distinct Workers cannot be established, report partial evidence only. Do not fabricate concurrency from two tabs or repeat the previously passed sequential stale-save test as closure. A provider-verified Pro/public transition requires separately authorized staging entitlement/fixture; do not purchase or cancel subscriptions automatically. Use the existing test contracts and evidence file structure. No code change unless a reproducible defect is identified. Then META-009, META-006, META-010, META-011 and independently held META-012 in the existing order. Browser capability is not available through GitHub connector; operator-assisted staging browser evidence required. Do not alter production or release merely to test.

### Installed staging follow-up — December 6

Owner screenshots confirm private test definition `vsn_test_metaobject`, one Title field, Draft entry `qa-test-entry-01`, and successful create/list. Owner initially reported edit not saved, then clarified reopening Edit displays the updated title while Entries table still shows the old handle-derived display name. Correction: persisted field readback is reported successful; table presentation is defective, not a demonstrated provider update failure. Targeted UI fix prefers the actual configured display field or conventional title, shows handle separately, selects the provider-confirmed new definition, refreshes entries after successful mutation, and locates save feedback by the action. No backend auth, locks, billing or network changes. New CI and installed staging retest required; no new acceptance gate closed. Preserve only disposable test fixture until verified cleanup.

### Development continuation — December 6

PR #535 merged at `0b03d43a3a9ae02d2bcced6b77c4fb5f7d67ee0a`; postmerge App Validation 47593197638 and Quality Gates 47593197572 passed. Isolated staging deployment 47596134312 passed runtime and direct Neon/Shopify race acceptance; owner confirmed the entry title-display issue resolved (chat confirmation recorded in PR #535). Owner instructed to stop manual browser testing for now and continue development with code-level tests where possible. Existing META-007 code and staging race evidence retained; the three remaining browser/provider gates are deferred, not passed. Next code-level audit: META-009 specialized blocks. Found FAQ and Reference Cards set desktop/mobile size variables without applying them to their actual text; add scoped CSS consumers and real Liquid rendering plus CSS contract regression. This does not certify actual Shopify rendering, browser accessibility, or public entitlement. No public/billing/production changes. META-009 and all generated acceptance counts unchanged; no manual retest requested during development.

### META-006 code-level follow-up — December 6

META-009 typography candidate #536 initial head `2d96b077d2f75c6f2ed3fefd5a935e0109df3346` passed App Validation 47601052418 and Quality Gates 47601052389. Continue in the same storefront PR: Specifications fallback and editor guidance previously bypassed the configured desktop/mobile value typography. Apply the existing value class to these states and add actual Liquid regressions for escaped fallback, suppressed unsupported data, empty storefront, five-field ordering, product and collection resource overrides and typed formatting. Existing 45 setting IDs/defaults unchanged. Fresh exact-head CI required; no browser-only gate promoted, no production or billing change, no additional deployment requested.

### META-010 code-level follow-up — December 6

Combined storefront candidate #536 at `81c98ddee478ca8e08e23549688b4474c2c4accd` passed App Validation 47601610727 and Quality Gates 47601610818. In the same development batch, harden optional-reference permission client: reject malformed scope arrays and inherited feature keys, recognize implied same-resource read access from a confirmed write scope, and fail closed on malformed post-approval readback. Regression tests use synthetic App Bridge responses; no real consent, provider tier transition, subscription or public-access change. Existing acceptance counts unchanged; fresh CI and review required.

### META-011 code-level follow-up — December 6

PR #536 permission candidate `e9186df3d78182a9c32d70583f416a94e39f6682` passed App Validation 47602742810 and Quality Gates 47602742837. CSV assurance audit identified unbound boolean apply consent: an automatic apply session could survive a selected-job change and construct confirmation for another paused job. Bind manual and auto consent to job ID plus immutable input hash; recheck on every automatic chunk, reset on selection change, and disable competing job actions during apply. Preserve server-side revision, digest, entitlement and lock gates. Add pure helper regressions and UI wiring assertions. No actual merchant CSV or Shopify writes, no browser transport certification. Fresh CI required; acceptance counts unchanged, production held.

### META-011 CI and privacy review follow-up — December 6

App Validation 47603746429 failed the existing workspace switch assertion because it still expected a boolean import confirmation; Quality Gates 47603746451 passed. Preserve the native switch assertion and update its handler contract to the exact job/hash consent. Privacy review found the analogous request-ID-only client confirmation could remain selected when the reviewed request version changed. Bind consent to ID and reviewVersion, disable unavailable/busy confirmation, recheck before submission and submit the captured review version. Existing server compare-and-set, shop isolation, unreadable snapshot checks and privacy retention remain unchanged. Add regression assertions. Fresh CI required; no real privacy request fulfilled and no production change.

### META-011 CSV byte-limit follow-up — December 6

PR #536 at `02124d6f14c28058082ab3e47d61afc01c5896b5` passed App Validation 47604068258 and Quality Gates 47604068225, including lint/typecheck, contract smoke, real PostgreSQL locks, extension/app builds and disposable SQLite integration. Independent review unrecorded. Found file selection used the global cap and warned rather than preventing smaller-plan oversized uploads; pasted content had no client limit. Enforce current plan cap on metadata and actual decoded UTF-8 bytes while preserving global ceiling and stale-read protection; disable preview on oversized pasted or loaded content and announce recoverable errors inline. Preserve server limits and existing plan settings. Add helper and UI wiring regression tests. No merchant CSV writes or browser download/chooser certification; acceptance counts unchanged. Fresh exact-head CI and review required.

### META-011 privacy identifier validation — December 6

Resume from merged development `bba05dc22108f59bccfb7d68ec0a6cbe6822e166`, exact CI 47606052574/47606052617 and isolated staging 47613470639 passed. #488 declaration scope closed with later audit reconciliation; #534 stays deferred. Defensive code review found coercive identifier parsing in customer redaction and data-request handling could accept arrays, unsafe numeric IDs, malformed contacts, or punctuation-only phones, potentially broadening existing conservative unreadable-snapshot deletion. Reject malformed provided identities before DB reads or writes, preserve exact positive decimal strings and valid number IDs, and share validation across request and redaction code. Add no-read/no-delete and exact-identity regression coverage. Existing authenticated shop boundary, deletion policy, retention, and webhook authentication unchanged. No actual privacy redaction, staging or live deployment. Manual browser/provider acceptance deferred and counts unchanged. Fresh CI and review required.

### META-011 webhook scope validation — December 7

PR #537 privacy identifier candidate `c9cc64e72965a6b9bd3053667f153201e25fc89f` passed App Validation 47619588375 and Quality Gates 47619588376. Independent review unrecorded. Shopify documents app/scopes_update current as a list of scope handles (https://shopify.dev/docs/api/webhooks/latest?accordionItem=webhooks-app-scopes_update&reference=toml). Replace coercive current.toString() with strict list validation, retain explicit empty grants and existing no-session acknowledgment, validate serialized scopes before acquiring the credential transaction, and cover malformed scope responses/no DB access plus PostgreSQL lock regression. Existing credential rotation, shop isolation and uninstall behavior unchanged. No live webhook, scope change or deployment. Fresh exact-head CI and review required; manual browser/provider acceptance unchanged.

### META-011 CSV source-line diagnostics — December 7

Resume from merged development `09248b45fe33d3873b5fcdcbbffc3899e57707c1` with App Validation 47778731368 and Quality Gates 47778731598 passing. Latest staging remains the preceding `bba05dc2` candidate; #537 has not been staging-deployed. Source review found the CSV parser reported filtered record indexes as row numbers, so blank lines and quoted multiline records shifted merchant-facing preview/error locations. Track physical source record start lines (CRLF, LF and CR), retain logical row counts for plan limits and existing cursor/validation/apply contracts, and cover valid/invalid records and row bounds in regression tests. No merchant writes, billing, network, staging or production operation. Acceptance counts unchanged; fresh exact-head CI and review required. Manual browser/provider acceptance stays deferred. No durable Supervisor/Worker lease or local full-suite run claimed in this connector session.

### META-011 CSV recovery controls — December 7

PR #539 merged into development `475e6fd3908053cd9bddc68ec7a3381648a785b2` after exact-head App Validation 47882926871 and Quality Gates 47882926843 passed; author-side diff review recorded, independent review not recorded. Next code audit found synchronous Blob/anchor download failures propagated from the import UI without opening its available copy fallback, and automatic preview validation stopped on a mutation error with no explicit resume action. Add recoverable download dispatch status, matching copy fallback and accessible inline alert for template/before/proposed exports, plus guarded manual resume of the selected validating job. Preserve Blob cleanup, automatic error stop, server plan/validation/revision guards and all existing CSV data. A successful dispatch does not certify file download. Add focused helper and UI contract regressions. No merchant writes or provider, billing, staging or production actions. Counts unchanged; fresh exact-head CI and review required. No durable agent runtime or full local suite claimed.

### META-011 import request identity — December 7

PR #540 merged to development `f3f7f0a34ffde00da258e905a29297e9ecf12d24` after exact-head App Validation 47883835375 and Quality Gates 47883835369 passed; prior postmerge #539 CI 47883546203/47883546209 also green. Author-side review recorded, independent review unrecorded. Source audit found privacy deep-link id leaked into the import list API (which then returned detail instead of list/plan); stale export parameters could similarly change response type. Strip both route-specific parameters from base API URLs, preserve Shopify embedded context and add only explicitly requested detail/export parameters. Also reject missing/non-string/blank/oversized import IDs before Prisma queries (undefined could otherwise omit the id filter), and reject coercive apply/retry revision inputs. Existing shop isolation, digest, plan, CAS and consent guards remain. Add pure URL, no-read and disposable SQLite revision regressions and UI wiring checks. No actual merchant writes, billing, staging or production actions; acceptance counts unchanged. Fresh exact-head CI and review required; full local suite and durable agent runtime not claimed.

### META-011 import removal concurrency — December 7

PR #541 merged to development `1526c7d3680fdd94b73b4feed9fb32038138ceeb` after exact-head App Validation 47884753383 and Quality Gates 47884753294 passed; preceding postmerge #540 checks 47884479816/47884479716 also green. Author-side diff review recorded, independent approval unrecorded. Removal previously used the current server revision instead of the merchant-reviewed revision and cleared selection before success. Require exact numeric reviewed revision and confirmation, reject active lease, and condition deletion atomically on same shop/revision/unexpired snapshot and inactive lease. Return removed ID only on success and clear only that selected ID; preserve failed selection. Add disposable SQLite stale/invalid revision, cross-shop, active/racing/expired lease regressions and UI contract tests. Existing Shopify value data untouched; no actual merchant mutation, staging, production or billing change. Counts unchanged; fresh exact-head CI and review required. Full local suite and durable agent runtime not claimed.

### META-011 retained privacy review identity — December 8 PKT

Verified PR #542 already merged at development `ceaf4ccf3b906427a6302a3778ef3f1b4e23aec7`; exact-head App Validation 47893991493 and Quality Gates 47893991354 passed. Previous postmerge #541 checks also green; independent review unrecorded. Privacy review previously bound consent to request timestamp but not the retained import data shown to the merchant. Compute a deterministic digest over exact same-shop retained snapshot IDs and preview/result bytes, combine with the request scope and timestamp, and compare again at fulfillment before the existing request compare-and-set. Reject missing/malformed/cross-shop fulfillment IDs before reads. Keep unreadable snapshot and order guards. Add regression for changed preview/result, new/deleted imports, unrelated shop isolation and malformed request IDs. This is a point-in-time review check, not a cross-table serializable transaction or proof of merchant disclosure; concurrent snapshot changes after the retained-data read are not claimed prevented. Old open review pages must reload. No actual merchant data writes, staging, production or billing operations. Acceptance counts unchanged; exact-head CI and review required. Full local suite and durable agent runtime not claimed.

### META-011 privacy fulfillment transaction — December 8 PKT

PR #543 initially has no visible exact-head Actions or check runs; merge is blocked. Continue on the existing PR branch rather than bypassing gates. Put request and retained snapshot reads, validation, and conditional fulfillment update into one Prisma Serializable transaction, with bounded timeout and recoverable P2034 conflict handling (no automatic retry of stale merchant consent). Extend deterministic CAS adapters and disposable SQLite rollback regression. This gives a serializable fulfillment decision, not a global lock preventing later imports or independent provider disclosure evidence. PostgreSQL/Worker runtime acceptance is not claimed. Fresh CI required; no production, staging, billing or merchant data operations. Acceptance counts unchanged.

### META-011 combined import and request hardening — December 8 PKT

PR #543 cdf7fd20 and merged development ceaf4ccf received Quality Gates startup_failure (47900685832 and 47900508993), zero jobs; both workflow blobs are identical to last green #542. Retry failed-jobs endpoint rejected 403; no root cause or passing checks claimed. Keep merge gates intact. On the existing PR, bind every validation chunk to exact revision, recheck current plan row/list limits before Shopify reads, reject malformed saved preview/result/cursor structures before import lease acquisition, deduplicate automatic UI dispatch and process each completed mutation once. Shared bounded JSON rejects malformed UTF-8 and invalid size limits and preserves oversized rejection when stream cancellation fails. Regression coverage for plan changes, stale validation, corrupted results, duplicate UI scheduling, malformed UTF-8 and failed cancellation. Existing shop, consent, CAS, write and entitlement contracts retained. No staging, production, billing or merchant operation. Acceptance counts unchanged; exact-head CI and independent review remain required.

### META-011 CI regression correction — December 8 PKT

App Validation 47904033662 ran 413 contract tests: 412 passed, one failed because the pre-existing post-downgrade test double omitted resultsJson and cursor now required by checkedJobSnapshots. Supply realistic empty results, cursor, status and revision; retain the original /5 rows/ entitlement assertion and lack of write/claim capability. Lint and typecheck passed; Quality Gates 47904033679 passed. Fresh CI required. Acceptance ledger unchanged; no deployment or merchant operation.


### META-006 / META-007 / META-009 independent hardening batch — December 8 PKT

PR #543 remains blocked (latest head 5037f77c; no exact-head checks, earlier Quality Gates startup_failure with zero jobs). Use independent development branch from ceaf4ccf to avoid stacking unrelated storefront and metaobject work on unverified privacy/import changes. Variant refresh invalidates timed-out controllers even if transport ignores abort, verifies section/source/tracking identity, and rejects unsafe/coerced IDs or explicit invalid form selections. All five field-based blocks reject leading/trailing dot identities before lookup. Metaobject create/edit validates input shapes and reads own field keys only; omission of optional prototype-named fields is not a patch. Regression coverage added; no actual provider writes, production/staging changes or acceptance count changes. Fresh exact-head CI, independent review and installed-theme acceptance required.

### META-011 branch integration — December 8 PKT

PR #544 merged to development c95daa38 after exact-head App Validation 47904922987 and Quality Gates 47904923139 passed. Resolve #543's two documentation conflicts by preserving both branches' unreleased entries and appended checkpoints; all disjoint application/test changes retained. No acceptance count changes. Fresh CI on integrated head required.

### META-006 settings matrix expansion — December 8 PKT

Expand offline Liquid contract coverage: every range/color setting at both boundary configurations, independent 45-key fixture roundtrips and per-instance output, all explicit and auto source selections, hidden/empty rows, and mid-width three-to-two-column card reflow. JSON fixture serialization is not actual Shopify editor persistence; Shopify-only media output, real section dimensions, zoom, screen reader, and two-theme verification remain outstanding. Integrate on #543 after merging #544 history to avoid another documentation-only conflict. No acceptance count change until installed-theme evidence exists. Fresh exact-head CI required.

### META-010 connection recovery batch — December 8 PKT

PR #543 merged to development 98e86dfe after exact integrated head 898a610f App Validation 47906292951 and Quality Gates 47906292998 passed; #544 is also merged. Independent review unrecorded. Improve onboarding recovery without initiating merchant consent or billing: validate diagnostic scope syntax, deduplicate scope handles, reject non-callable Bridge APIs, reserve permission requests synchronously, hide stale readiness and clipboard export during refresh/failure, keep permission announcements visible even when current diagnostics unavailable, and offer dashboard status retry plus connection link. Added mock/provider and rendered UI contracts; actual installed denial/recovery and assistive technology acceptance still pending. Acceptance ledger unchanged; exact-head CI required. No staging/live operation.

### META-010 contract test correction — December 8 PKT

App Validation 48040359798: 424 contract tests passed and one failed because the new negative assertion searched the entire Help center, including instructional documentation mentioning Copy support diagnostics. Limit assertion to the actual rendered connection panel and add positive verified-readback control to ensure the copy action and readiness still render when current. Quality Gates 48040359756 passed. Development postmerge App Validation 48040067639 and Quality Gates 48040067851 passed. New exact-head CI required. Acceptance count unchanged.

### Dependency release preparation — December 8 PKT

Review all ten open Dependabot PRs targeting main; do not merge them directly. Reapply the compatible dev-only LiquidJS 10.30.1 (#484) and coordinated TypeScript ESLint 8.72.1 family (#485/#486) to development using the exact npm-generated Dependabot hunks matched uniquely against the current development package/lock files. #486 already resolves parser and the supporting family to 8.72.1; align both direct constraints. Validate JSON root declarations, unchanged package inventory and no changed runtime dependency declarations. No fresh local npm resolution available (registry DNS unavailable); exact-head npm install, lint/typecheck, full contracts/build and dependency audit evidence required before closing superseded bot PRs. Keep #487 Shopify SDK major, #482 GraphQL 17, #481/#479 React/DOM majors, #480 ESLint 10, #478 Prisma 7, and #538 protected workflow change pending compatible migration/review. No production, staging or billing changes; acceptance counts unchanged.

### Dependency and onboarding branch integration — December 8 PKT

PR #545 merged at 4de3d013 after exact head d41d2cc0 App Validation 48041918564 and Quality Gates 48041918689 passed. Prior development 98e86dfe also passed both postmerge checks. Resolve #546 documentation-only overlap preserving both changelog and work history; carry development code/test blobs exactly. Fresh integrated CI and dependency audit required; do not close bot PRs before verified merge. Installed acceptance and staging/live unchanged.

### Remaining acceptance execution preparation — December 8 PKT

PR #546 merged at b7d61d8e after exact integrated head 83f6d46c App Validation 48042509956, Dependency Security Audit 48042509833 and Quality Gates 48042509991 passed. #484/#485/#486 closed after manifest and lockfile verification. Seven major/protected dependency proposals explicitly carried forward with reasons. Add read-only acceptance packet generator mapped to canonical pending gates and actual 45-setting schema, fixture matrix, safety/approval boundaries and regression coverage. See docs/ai/METAFIELDS-ACCEPTANCE-EXECUTION.md. No actual acceptance or staging/live operation; ledger unchanged. Fresh CI required.

### Local responsive browser evidence — December 8 PKT

PR #547 merged at c2e72253 after exact-head App Validation 48043329775 and Quality Gates 48043329769 passed. Postmerge App Validation 48050809403 and Quality Gates 48050808664 passed. Executed real local Chromium 144.0.7559.96 with synthetic markup and exact development CSS blob b67bc2b21649533a7c5d6e95a2dd72a975639725 (local git hash-object matched). Eight viewport/section combinations, five specification layout/column configurations, reference cards, FAQ, max spacing/typography and long values: zero document/block overflow, expected one/two/three columns and keyboard disclosure opening. Record actual results in docs/evidence/metafields-local-css-reflow-2026-12-08.json. This is new measured CSS evidence, not actual installed theme rendering, browser zoom, screen-reader or WCAG acceptance. No new gate marked verified; no external network or staging/live change.

### Local variant DOM verification — December 8 PKT

PR #548 merged to development 33723da4 after exact-head App Validation 48051238387 and Quality Gates 48051238200 passed. Local Chromium 144.0.7559.96 executed exact shipped asset blob 09cd66c2bf985415ef134dcd60cf53cdc8f93caf, verified by git hash-object. Nine actual DOM scenarios passed across 18 mocked fetch calls. Synthetic HTTP navigation was blocked by browser policy; fallback used offline markup, native DOMParser/events and mocked transport, not real HTTP/provider evidence. See docs/evidence/metafields-local-variant-dom-2026-12-08.json. Installed theme/merchant acceptance remains held, no change to formal progress, no deployment or merchant operation. Independent review remains unrecorded.

### META-007 publishing readback and patch validation — December 8 PKT

PR #549 merged to development d8fad330; exact-head and postmerge App Validation and Quality Gates passed. Audit found publishing success previously did not require Shopify's returned publishable status, and plan list checks could read inherited field keys. Add mutation capability selection and exact requested DRAFT/ACTIVE verification where supported, strict status/returned entry identity, and object/own-key validation before plan list checks. Add mock provider/route and existing lock fixture regressions. A mismatch reports unconfirmed status and requires reload; it does not imply rollback of an already sent provider mutation. No live provider calls, entitlement changes or acceptance count changes. Exact-head CI and installed acceptance still required.

### META-007 collection integrity — December 8 PKT

PR #550 first App Validation 48061745983 passed 427 contracts and failed one because the new route regression referenced a test-local SHOP constant outside its scope. Quality Gates 48061746023 passed. Correct fixture. Expand collection verification to require boolean page metadata, bounded node counts, nonempty advancing cursors, no cyclic definition cursors or duplicate identities/types, and exact requested entry type and valid returned entry identity. Preserve opaque cursor handling and valid read-only app/Shopify definitions. Added adversarial and positive regression cases. No provider operation or formal gate completion. Fresh integrated CI required.

### META-009 shared section refresh architecture — December 8 PKT

PR #550 merged at a2c871f3 after corrected App Validation 48063692362 and Quality Gates 48063692086 passed. Replace the previous per-block fetch architecture with an in-flight request coordinator keyed by full locale/query section URL and product identity. A section response is parsed once; each consumer independently verifies block identity, section, source, track flag, product, variant and current ownership. Superseded/detached consumers release independently, the final release aborts transport immediately, an eight-second deadline retires the shared request, late responses cannot clear newer busy state, and missing/wrong blocks fail independently. Repeated equivalent theme/form events reuse pending work; no persistent HTML cache. Regression covers five blocks in one section + another section (two fetches rather than six), deduplication, mixed valid/missing/wrong response, detached subscriber, timeout/retry, cross-product isolation and prior races. Deterministic request-count reduction is not measured Shopify latency or installed acceptance. No new dependencies, API/billing changes, staging or live operation. Exact-head CI and independent review required; canonical gate counts unchanged.

### META-007 workspace lifecycle architecture — December 8 PKT

PR #551 merged at 497f81b8; exact-head App Validation 48064907069 (435/435 contracts) and Quality Gates 48064907193 passed, as did postmerge 48065234216 and 48065234052. Replace one-direction entry paging with explicit opaque cursor history, request identity echo, first/previous/next/retry and stale/error row suppression. Strip inherited API selectors from embedded URL while preserving shop/host context. Reserve a shared submission gate before fingerprinting; lock editable controls during preparation/provider mutation and read-only states, show preparation failures, preserve server-side optimistic checks and plan enforcement. Add pure page/gate tests, real loader response-contract tests and workspace assertions. No provider operations, new entitlement behavior, staging deployment or installed acceptance claim. Exact-head CI and independent review required; acceptance counts unchanged.

### META-007 workspace accessibility lint correction

PR #552 initial App Validation 48066654331 failed lint only: jsx-a11y flags the intentionally keyboard-focusable scrolling entries region. Apply the same narrowly scoped documented exception already used by Plans; preserve labelled region and keyboard access, update assertion to check the explicit attribute despite multiline comment. Quality Gates 48066654329 passed. Fresh complete CI required.

Register workspace helper regressions through the existing metaobjects contract entrypoint, since test:contracts enumerates test files explicitly. No manifest/dependency changes; exact-head CI must include these three cases.

### META-011 bulk review and interrupted-job recovery — December 8 PKT

Development 497f81b8 passed postmerge App Validation 48065234216 and Quality Gates 48065234052. Independently branch while #552 workspace CI is corrected. Replace the fixed first-200-row display with full snapshot review by status, resource/field/CSV line search, bounded page sizes, previous/next, per-result totals and phase-aware progress. Memoize CSV projections. Expose observed active/expiry lease fields without token; disable stale/active mutation controls, require re-confirmation for resumed running jobs, support stopping automatic apply after the current chunk (not rollback/cancellation of an in-flight Shopify operation), retain digest conflict protection and CAS. Retry preparation also respects current leases and claim boundary aligns with removal. Add 525-row projection tests, isolated SQLite/mock provider expired-running recovery and workspace contracts. No schema/entitlement changes or actual merchant operations; full snapshot transfer still exists, installed CSV/browser performance acceptance pending. Fresh CI required; no formal progress increase.

### Workspace integration

PR #552 merged at 86c87bf3 after exact-head 440/440 contracts and App Validation 48067208614 / Quality Gates 48067208566 passed. Integrate its unchanged code/test blobs and both branches' independent workspace assertions, changelog, and checkpoints before rerunning CI on the combined #553 candidate.

### META-011 incremental apply transport — December 8 PKT

#553 integrated candidate 89ff66da initially failed App Validation 48067829227 for a single unescaped JSX apostrophe; Quality Gates 48067829207 passed. Correct wording. Extend the major import workspace with opt-in result-patch-v1 on apply: exact persisted revision/hash/cursor and inactive lease required; at most ten result entries rather than entire preview/result arrays, legacy/default full responses unchanged. Client reconciles only an exact reviewed base and aligned result identities, preserves retry outcomes, avoids explicit redundant full-detail/list reloads for intermediate chunks, and stops auto apply on malformed/ambiguous responses until fresh readback. Actual router revalidation may still transfer full detail; validation responses, initial load, database snapshot persistence and server-side definition drift checks remain unchanged. Add real SQLite/mock-provider patch reconstruction, payload size comparison, stale/malformed rejection, retry preservation and workspace contracts. No installed provider activity, schema, billing or acceptance count changes. Exact-head CI required.

Author review removed the unused destructuring binding in the compact response merger to keep eslint recommended no-unused-vars intact. No behavior change.

App Validation 48072521806 passed lint/typecheck, 444/446 contract tests (including new SQLite compact-result and review fixtures). Two older source assertions needed relocation to the extracted ImportReview component and the explicit cache-clear step before removal selection. Update those assertions without removing primary header, removal consent or selection guarantees. Fresh integrated CI required.

### META-010 guided onboarding and permission recovery — December 8 PKT

PR #553 merged at 4c307374; exact-head App Validation 48072879608 (446/446 contracts) and Quality Gates 48072879529 passed. Build actionable onboarding checklist from verified plan and core permissions, with manual content/theme verification clearly separate, direct dashboard entry points and connection panel ahead of long guides. Scope consent outcomes wait for matching server diagnostics readback; approved modal alone never claims picker readiness, failures/declines still refresh, correlation IDs echo on success/failure without affecting auth, and plan-required status remains distinct. Reuse existing UI components and no persistent checkbox claim. Pure and SSR contracts added. No actual billing/provider permission requests or deployment; installed acceptance and independent review remain pending. Exact-head CI required.
