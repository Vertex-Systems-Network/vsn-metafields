# @shopify/shopify-app-template-react-router

## Unreleased
- Preserve bulk import review filters while processing, scope failed actions to the reviewed job, reserve manual and automatic submissions synchronously, and reject unrelated full readback snapshots before continuation.
- Upgrade Shopify API 15.1.3, session storage core 7.0.5 and lossless-json 4.3.4 for OAuth request-body log redaction, retaining the pinned router and testing actual SDK refresh/exchange with a synthetic intercepted transport.
- Upgrade Shopify App Bridge 4.3.1, bridge types 0.7.5, Polaris types 2.0.0 and Prisma session-storage 11.0.5 while retaining the exact reviewed router, Shopify API and Prisma 6 pins; verify session adapter and offline coordination contracts.
- Coordinate React and React DOM 19.3.1, React types 19.3.0 and GraphQL 17.0.2 in one runtime migration candidate, with exact lockfile and rendering/schema-tooling regression coverage.
- Declare standard globalThis consistently in the lint configuration and remove redundant inline declarations without changing Worker runtime code.
- Adopt ESLint flat configuration using the current locked parser and plugin versions, with effective-rule parity checks, existing source scope and legacy fallback; prepare for major lint-toolchain upgrades without weakening quality gates.
- Centralize all five storefront block owner and field resolution into shared isolated Liquid snippets, including Specifications row identities; preserve existing saved schema settings and suppress variant tracking when product identity is absent.
- Add guided connection onboarding, verified prerequisite versus manual setup distinctions, dashboard entry points, and request-correlated server confirmation after optional permission consent. Preserve existing plan and scope enforcement.
- Reduce bulk apply response size using opt-in revision-bound result patches; reconcile exact snapshots in the workspace, skip redundant explicit intermediate reloads and block continuation after ambiguous responses until refresh.
- Refactor bulk import review into a paginated, filterable full-job workspace with result counts, phase progress, lease-aware recovery, stale-detail action guards, and a stop-after-current-chunk control. Preserve exact preview consent and compare-digest semantics.
- Keep the Metaobjects scrollable entries region keyboard-focusable using the established narrowly scoped accessibility lint exception.
- Refactor Metaobjects workspace pagination and mutation lifecycle: opaque cursor history, request-bound page responses, previous/next/retry, stale-row suppression, synchronous async-fingerprint reservation, locked read-only/busy controls and recovery notices. Add unit, route and workspace regression tests.
- Replace independent per-block storefront variant fetches with an in-flight section request coordinator, sharing transport and DOM parsing by page/product/section/variant while retaining per-block cancellation, identity validation and recovery. Add shared-response regressions and deterministic request-count coverage.
- Reject malformed metaobject collection pages, repeated definition cursors, duplicate identities and wrong-type entries; fix the new route test's missing shop fixture.
- Verify Shopify's returned metaobject publishing state on create/update, reject malformed status and mutation IDs, and validate only explicitly supplied list fields at the route boundary.
- Record real local Chromium DOM variant-refresh regression results on the exact shipped asset with controlled mock transport, including timeout and recovery; preserve installed-theme acceptance boundary.
- Record local Chromium reflow measurements for eight viewport/section configurations using the exact merged storefront stylesheet and synthetic content fixtures; retain installed-theme acceptance boundary.
- Add an offline remaining-acceptance packet generator and canonical-gate/schema regression tests; document dependency closeout and exact evidence requirements.
- Update development-only LiquidJS to 10.30.1 and the coordinated TypeScript ESLint family to 8.72.1 using context-verified Dependabot lockfile changes; retain existing runtime dependency versions.
- Scope the connection refresh regression to the actual diagnostics panel, with positive verified-readback controls, rather than matching unrelated instructional help text.
- Improve onboarding connection recovery: reject malformed/duplicate scope readback, guard overlapping permission prompts, hide stale readiness while checking or after failure, preserve accessible notices and add dashboard retry/diagnostics navigation.
- Expand Specifications tests across every range/color boundary, all resource sources and two independently serialized 45-setting fixtures; reflow three-column cards to two columns in mid-width containers.
- Align the post-downgrade apply regression fixture with the validated persisted job shape, retaining the plan-limit rejection assertion.
- Require exact revisions and current plan limits for resumed CSV validation, deduplicate automatic chunk dispatch and mutation handling, reject unreadable saved snapshot structures before claiming jobs, and harden bounded JSON UTF-8 and cancellation handling; add focused regressions.
- Run privacy fulfillment request/snapshot verification and conditional completion in one serializable transaction; require fresh review on transaction conflicts and verify rollback on failure.
- Bind privacy fulfillment review versions to the exact request scope and retained same-shop preview/result snapshot bytes; reject stale review after import changes and malformed fulfillment IDs, with regression coverage.
- Harden storefront variant timeout and response identity checks, reject invalid/coerced selection IDs and malformed field identities across all five blocks, and prevent malformed metaobject inputs or inherited properties from becoming unintended field edits; add regression coverage.
- Bind saved import removal to the reviewed revision and an atomic inactive-lease check; preserve selected job on failed removal and clear only the confirmed removed job, with concurrency regressions.
- Isolate import list/detail URLs from privacy deep-link selection and stale export parameters; reject malformed import job IDs before database reads and require exact numeric apply/retry revisions, with regression coverage.
- Recover from synchronous CSV template/snapshot download failures by exposing the matching copyable CSV and accessible feedback; add explicit resume for failed chunked preview validation and regression coverage.
- Preserve physical CSV source line numbers in import previews and validation errors after blank records or multiline quoted fields, including CRLF/LF/CR regression coverage.
- Validate Shopify scope-update webhook arrays and serialized handles before changing stored offline session scopes; add malformed-payload and lock regressions.
- Reject malformed privacy webhook identifiers before request persistence or customer redaction; preserve exact decimal IDs and add no-read/no-delete regressions.
- Enforce plan-specific CSV byte limits during file selection and pasted-content preview with recoverable inline feedback; add regression tests.
- Bind privacy fulfillment confirmation to the reviewed request version and retain import switch regression coverage with exact preview consent.
- Bind CSV import apply consent and automatic continuation to the exact reviewed job and input hash; prevent job switches during apply and add regression coverage.
- Harden optional-reference permission requests against malformed provider scope responses and inherited feature names; align implied read grants with server diagnostics and add regression tests.
- Apply Specifications value typography to fallback and editor guidance; cover five-field ordering, resource overrides and typed formatting with Liquid regressions.
- Apply existing desktop/mobile typography options to FAQ question/answer and Reference Card text; add Liquid/CSS regression coverage.
- Align the META-010 Draft-reset regression assertion with the guarded Metaobjects success effect; preserve all reset and publication-safety checks.
- Correct Metaobjects entry labels after title edits, show handles separately, select a newly created definition, refresh entries after confirmed mutations, and show mutation feedback near the action; add regression coverage.
- Record verified production Worker-mode release, close reliability issue #493, defer allowlist reconciliation to #534, and resume META-007 installed-browser acceptance without changing feature acceptance counts or runtime code.
- Record successful production bootstrap and the subsequent HTTP 429; add separately confirmed Worker-mode read-only recovery inspection to the existing release workflow, with live-mode guard and contract tests. No runtime, claim, cooldown, billing or network change.
- Record the successful #530 implementation CI and independent-review blocker in the ordered release reliability handoff; no runtime or deployment changes.
- Add explicitly confirmed single-session legacy recovery canary with commit-before-proof and no deployment; validate effective Shopify granted scopes without changing requested permissions.
- Correct isolated staging/production scope-proof test fixtures and maintain current repository resume checkpoint.

## 2026.02.09
- Add declarative product metafield definition and demonstrate metafield usage in the product creation flow
- Add declarative metaobject definition and demonstrate metaobject upsert in the product creation flow

## 2026.01.08
- [#170](https://github.com/Shopify/shopify-app-template-react-router/pull/170) - Update React Router minimum version to v7.12.0

## 2025.12.11

- [#151](https://github.com/Shopify/shopify-app-template-react-router/pull/151) Update `@shopify/shopify-app-react-router` to v1.1.0 and `@shopify/shopify-app-session-storage-prisma` to v8.0.0, add refresh token fields (`refreshToken` and `refreshTokenExpires`) to Session model in Prisma schema, and adopt the `expiringOfflineAccessTokens` flag for enhanced security through token rotation. See [expiring vs non-expiring offline tokens](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/offline-access-tokens#expiring-vs-non-expiring-offline-tokens) for more information.

## 2025.10.10

- [#95](https://github.com/Shopify/shopify-app-template-react-router/pull/95) Swap the product link for [admin intents](https://shopify.dev/docs/apps/build/admin/admin-intents).

## 2025.10.02

- [#81](https://github.com/Shopify/shopify-app-template-react-router/pull/81) Add shopify global to eslint for ui extensions

## 2025.10.01

- [#79](https://github.com/Shopify/shopify-app-template-react-router/pull/78) Update API version to 2025-10.
- [#77](https://github.com/Shopify/shopify-app-template-react-router/pull/77) Update `@shopify/shopify-app-react-router` to V1.
- [#73](https://github.com/Shopify/shopify-app-template-react-router/pull/73/files) Rename @shopify/app-bridge-ui-types to @shopify/polaris-types

## 2025.08.30

- [#70](https://github.com/Shopify/shopify-app-template-react-router/pull/70/files) Upgrade `@shopify/app-bridge-ui-types` from 0.2.1 to 0.3.1.

## 2025.08.17

- [#58](https://github.com/Shopify/shopify-app-template-react-router/pull/58) Update Shopify & React Router dependencies.  Use Shopify React Router in graphqlrc, not shopify-api
- [#57](https://github.com/Shopify/shopify-app-template-react-router/pull/57) Update Webhook API version in `shopify.app.toml` to `2025-07`
- [#56](https://github.com/Shopify/shopify-app-template-react-router/pull/56) Remove local CLI from package.json in favor of global CLI installation
- [#53](https://github.com/Shopify/shopify-app-template-react-router/pull/53) Add the Shopify Dev MCP to the template

## 2025.08.16

- [#52](https://github.com/Shopify/shopify-app-template-react-router/pull/52) Use `ApiVersion.July25` rather than `LATEST_API_VERSION` in `.graphqlrc`.

## 2025.07.24

- [14](https://github.com/Shopify/shopify-app-template-react-router/pull/14/files) Add [App Bridge web components](https://shopify.dev/docs/api/app-home/app-bridge-web-components) to the template.

## July 2025

Forked the [shopify-app-template repo](https://github.com/Shopify/shopify-app-template-remix)

# @shopify/shopify-app-template-remix

## 2025.03.18

-[#998](https://github.com/Shopify/shopify-app-template-remix/pull/998) Update to Vite 6

## 2025.03.01

- [#982](https://github.com/Shopify/shopify-app-template-remix/pull/982) Add Shopify Dev Assistant extension to the VSCode extension recommendations

## 2025.01.31

- [#952](https://github.com/Shopify/shopify-app-template-remix/pull/952) Update to Shopify App API v2025-01

## 2025.01.23

- [#923](https://github.com/Shopify/shopify-app-template-remix/pull/923) Update `@shopify/shopify-app-session-storage-prisma` to v6.0.0

## 2025.01.8

- [#923](https://github.com/Shopify/shopify-app-template-remix/pull/923) Enable GraphQL autocomplete for Javascript

## 2024.12.19

- [#904](https://github.com/Shopify/shopify-app-template-remix/pull/904) bump `@shopify/app-bridge-react` to latest
-
## 2024.12.18

- [875](https://github.com/Shopify/shopify-app-template-remix/pull/875) Add Scopes Update Webhook
## 2024.12.05

- [#910](https://github.com/Shopify/shopify-app-template-remix/pull/910) Install `openssl` in Docker image to fix Prisma (see [#25817](https://github.com/prisma/prisma/issues/25817#issuecomment-2538544254))
- [#907](https://github.com/Shopify/shopify-app-template-remix/pull/907) Move `@remix-run/fs-routes` to `dependencies` to fix Docker image build
- [#899](https://github.com/Shopify/shopify-app-template-remix/pull/899) Disable v3_singleFetch flag
- [#898](https://github.com/Shopify/shopify-app-template-remix/pull/898) Enable the `removeRest` future flag so new apps aren't tempted to use the REST Admin API.

## 2024.12.04

- [#891](https://github.com/Shopify/shopify-app-template-remix/pull/891) Enable remix future flags.

## 2024.11.26

- [888](https://github.com/Shopify/shopify-app-template-remix/pull/888) Update restResources version to 2024-10

## 2024.11.06

- [881](https://github.com/Shopify/shopify-app-template-remix/pull/881) Update to the productCreate mutation to use the new ProductCreateInput type

## 2024.10.29

- [876](https://github.com/Shopify/shopify-app-template-remix/pull/876) Update shopify-app-remix to v3.4.0 and shopify-app-session-storage-prisma to v5.1.5

## 2024.10.02

- [863](https://github.com/Shopify/shopify-app-template-remix/pull/863) Update to Shopify App API v2024-10 and shopify-app-remix v3.3.2

## 2024.09.18

- [850](https://github.com/Shopify/shopify-app-template-remix/pull/850) Removed "~" import alias

## 2024.09.17

- [842](https://github.com/Shopify/shopify-app-template-remix/pull/842) Move webhook processing to individual routes

## 2024.08.19

Replaced deprecated `productVariantUpdate` with `productVariantsBulkUpdate`

## v2024.08.06

Allow `SHOP_REDACT` webhook to process without admin context

## v2024.07.16

Started tracking changes and releases using calver
