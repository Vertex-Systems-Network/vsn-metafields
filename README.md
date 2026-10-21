<p align="center"><img src="public/vsn-mark.png" alt="VSN | Metafields" width="96"></p>

<h1 align="center">VSN | Metafields</h1>

<p align="center">Custom data. Clean storefront.<br>Metafields, metaobjects, bulk CSV and theme blocks, all managed from one Shopify-native workspace.</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.2.4-615BA8">
  <img alt="Shopify Admin API" src="https://img.shields.io/badge/Admin%20API-2026--07-5F8CC4">
  <img alt="Runtime" src="https://img.shields.io/badge/runtime-Cloudflare%20Workers-5BC8D6">
  <img alt="License" src="https://img.shields.io/badge/license-commercial-17251B">
</p>

---

## Overview

VSN | Metafields is an embedded Shopify app. Merchants use it to add structured product information to their store and show it on the storefront, with no theme code. It is built on Shopify's own Admin GraphQL API and Polaris web components, so everything it creates appears in Shopify admin as native metafields and metaobjects.

## Features

| Area | What merchants get |
| --- | --- |
| **Metafield definitions** | Create, edit, pin and remove product metafield definitions. Choose from Shopify's native types, add validation rules and set storefront access. |
| **Values** | Typed inputs with live validation. Every saved value is read back from Shopify to confirm it. Supports references, lists, files, measurements and ratings. |
| **Metaobjects** | Define reusable structured content (FAQs, specs, size guides) and manage its entries. Public storefront publishing is available on Premium and above. |
| **Bulk CSV** | Import and export values through CSV. Each file is checked for duplicates and conflicts before anything is written, then "apply all valid rows" writes the rest. Large files are processed in chunks. |
| **Theme app blocks** | Five Online Store 2.0 blocks: single field, specifications, FAQ, media gallery and reference cards. |
| **Help center** | A built-in guide with screenshots, plus diagnostics for scopes and permissions. |

## Plans

All plans are billed in USD every 30 days and include a 5-day free trial. Plans are defined in [`app/billing-config.js`](app/billing-config.js) and must match the Partner Dashboard.

| Plan | Price | Rows per CSV import | Items per list value | Fields per metaobject definition | Public metaobjects |
| --- | ---: | ---: | ---: | ---: | :---: |
| Lite | $10 | 2 | 4 | 1 | — |
| Starter | $20 | 5 | 8 | 2 | — |
| Growth | $40 | 20 | 32 | 5 | — |
| **Premium** (`pro-plan`) | $60 | 100 | 128 | 25 | ✓ |
| Business | $80 | 500 | 128 | 25 | ✓ |
| Advanced | $100 | 1,000 | 128 | 25 | ✓ |
| Enterprise | $150 | 5,000 | 128 | 25 | ✓ |
| Unlimited | $250 | Unlimited | 128 | 25 | ✓ |

Unlimited has no plan limit on import rows; a single CSV file is still capped at 10,000 rows for request safety. Shopify App Pricing display names map to these same tiers. Existing subscriptions are never changed by the app.

## Tech stack

- **App:** React Router 7, React 18 and Polaris web components, embedded with App Bridge
- **Runtime:** Cloudflare Workers (`wrangler`); retention runs from traffic in production and on an hourly cron in staging
- **Database:** Neon PostgreSQL with Prisma 6 (`@prisma/adapter-pg`); the Shopify session store is `PrismaSessionStorage`
- **Storefront:** a theme app extension in [`extensions/vsn-storefront`](extensions/vsn-storefront)
- **Shopify:** Admin GraphQL API 2026-07, expiring offline access tokens, and the Billing API with an App Pricing fallback

## Getting started

Requirements: Node.js 22, npm, the Shopify CLI and a Shopify Partner development store.

```bash
npm ci
npm run db:local:setup      # local SQLite database
npm run dev                 # local server
npm run dev:shopify         # run inside a dev store (uses shopify.app.local.toml)
```

Copy `shopify.app.local.example.toml` to `shopify.app.local.toml` and fill in your own development app. Secrets go in the environment, never in source control. See [docs/local-database.md](docs/local-database.md) for details.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run lint` / `npm run typecheck` | ESLint and TypeScript checks |
| `npm run test:contracts` | Contract tests for app, billing, CSV, storefront and UI |
| `npm run build` | Prisma generate and the React Router production build |
| `npm run check:release` | Every local gate a release requires |
| `npm run deploy` | Guarded; only allows `--config local` |

## Environments and release flow

| Environment | Branch | How it deploys |
| --- | --- | --- |
| Local | feature branch | `npm run dev` / `npm run dev:shopify` |
| Staging | `development` | Cloudflare Staging Deploy workflow (separate app, store and Neon endpoint) |
| Production | `main` | The manual **Production Feature Release** workflow |

1. Feature branches open PRs into `development`. CI must be green.
2. Staging is deployed from `development` and verified.
3. A `development` → `main` release PR is merged. Only `development` may target `main`.
4. **Production Feature Release** is dispatched with the exact `main` SHA. It enforces these guards:
   - green CI on that SHA, plus Neon identity and scope checks
   - a read-only subscription snapshot taken before and after
   - additive-only Prisma migrations, with the Session row count preserved
   - a Worker health check that confirms the commit SHA and plan metadata
   - automatic Worker rollback to the previous version if any check fails
   - a Shopify app version release only after the Worker is verified

More detail: [docs/development-release-flow.md](docs/development-release-flow.md).

## Safety guarantees for existing merchants

- The app never creates, changes or cancels billing or subscriptions during a release.
- Required Shopify scopes stay the same, so merchants are not asked to re-approve the app.
- Database migrations are additive only, and Session rows must be unchanged after a migration.
- Tests never run against the production database.

## Project structure

```
app/                    React Router routes, server logic, billing, CSV and plan limits
app/routes/             Admin pages (app.*) and API, auth and webhook routes
extensions/vsn-storefront/  Theme app extension (5 blocks)
prisma/                 Schema and additive migrations
workers/app.js          Cloudflare Worker entry (fetch + scheduled retention)
scripts/                Release, database, probe and governance tooling
tests/                  Contract and governance tests
docs/                   Release flow, operations, security, ADRs and evidence
.github/workflows/      CI, staging and production workflows
```

## Engineering status

This project follows the ANPOS protocol (see [AGENTS.md](AGENTS.md)). Work units and evidence live in [`config/ai`](config/ai). Earlier checkpoints and production migration records are in [docs/engineering-history.md](docs/engineering-history.md).

<!-- META_PENDING_ACCEPTANCE_PROGRESS_START -->
## Pending task acceptance progress — evidence-based

Each percentage = **verified acceptance checks / defined checks**, rounded to the nearest whole percent. This measures acceptance evidence coverage, **not engineering effort or deployment readiness**. Closed units are excluded. Live remains held.

| Task | Verified checks | Progress bar | % | Next unverified gate |
| --- | ---: | --- | ---: | --- |
| META-007 — Metaobject lifecycle | 6/9 | `███████░░░` | **67%** | Authenticated installed Cloudflare Worker overlapping save/delete race |
| META-009 — Specialized storefront blocks | 2/6 | `███░░░░░░░` | **33%** | Two-theme real populated public storefront render acceptance |
| META-006 — Specifications block | 3/6 | `█████░░░░░` | **50%** | All 45 settings, ordering, formatting, multiple instances and persistence |
| META-010 — Onboarding, permissions and diagnostics | 2/6 | `███░░░░░░░` | **33%** | Installed existing Development/local Shopify app complete merchant onboarding |
| META-011 — Staging E2E and release assurance | 4/8 | `█████░░░░░` | **50%** | Full installed staging merchant and two-theme E2E |
| META-012 — Production/Live rollout (held) | 0/5 | `░░░░░░░░░░` | **0%** | META-011 complete and exact staging release certified |

**Overall verified complete: 6/12 (50%).** This overall figure counts only fully closed units; pending-gate progress must not be added to it.

Full gate definitions and evidence references: [pending acceptance progress](config/ai/pending-acceptance-progress.json).
<!-- META_PENDING_ACCEPTANCE_PROGRESS_END -->

## Security and support

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). Licensing: [COMMERCIAL-LICENSING.md](COMMERCIAL-LICENSING.md).

© Vertex Systems Network
