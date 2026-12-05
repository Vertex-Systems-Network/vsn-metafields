# Production Worker refresh recovery (candidate)

Tracking: #493. No production execution is authorized by this document.

A failed signed refresh can occur before OAuth, after provider rotation but before
persistence, after commit but before verification, or after partial multi-shop
completion. An HTTP failure or cooldown expiry is not evidence that retrying is safe.
Do not restore a previous token pair, delete the claim, rerun OAuth blindly, reinstall
a merchant, downgrade to legacy, or mutate billing.

## Read-only inspection

The new `scripts/cloudflare/inspect-production-refresh-recovery.mjs --inspect`
uses a certified production identity, existing direct Neon URL, explicit coordinated
release flags and exact source SHA. Use only within a separately authorized recovery
operation with the existing protected production environment; it is not wired into a
workflow. It uses repeatable-read READ ONLY, bounded aggregate queries and no Shopify
calls. It returns counts of malformed/duplicate session rows, missing pairs, expired
refresh/access credentials, near-expiry access, missing scopes, and remaining durable
claim cooldown. No shop names, session IDs, tokens or raw errors are emitted. Inventory
over the 20-shop limit is incomplete; counts are bounded, not a complete inventory.

A green stored-credentials result does not prove provider validity, absence of an
in-flight SDK operation, subscription parity, or authorization to retry. All results
explicitly state provider_verified=false and retry_authorized=false. Compare a signed
read-only audit against the already captured release baseline when the Worker is
healthy and the audit claim allows it. Never create a replacement baseline to mask
changed subscriptions. If credentials may have been consumed remotely without a
durable commit, escalate for separately authorized Shopify recovery; a database
snapshot cannot reconstruct a lost provider response.

## Emergency version recovery

The feature workflow already records the single previous Worker version and exact
served SHA/mode; its automatic rollback verifies that identity. If that rollback fails,
freeze releases and retain the run evidence. The historical pre-hotfix version is not
a certified coordinated recovery target. A separate reviewed recovery procedure must
establish the exact compatible Worker version/source, current database compatibility,
subscription baseline and explicit approval before any rollback. Do not reopen the
consumed historical cutover window or modify the IP allowlist.

No new secrets, workflow, migration, paid service or live deployment is introduced.
Disposable Postgres and offline test coverage are required; live behavior remains
unverified.

## Legacy/bootstrap runner HTTP 403

Run 47503830454 failed in the direct production token refresh before subscription
snapshot, migration or deployment. The failure was after the rotated pair's
transaction committed and before its read-only Shopify verification succeeded.
Preserve that pair; do not restore an earlier pair or rerun blindly. The exact
403 reason (network restriction versus other Shopify authorization) is not proven.
Verify the existing approved Shopify network access for the runner and the live
merchant credential state through a separately authorized recovery operation.

The direct helper now performs an all-inventory read-only Admin GraphQL
preflight before any OAuth rotation, including expired access credentials.
HTTP 403 or other non-401 failures stop admission; HTTP 401 is not proof that
a new token will be accepted. Explicit `--preflight` uses the existing
protected production environment, makes no OAuth calls and writes no Session
rows. It does not authorize retry, prove all credentials usable, or eliminate
the initial bootstrap runner egress requirement. It cannot establish a prior
subscription baseline after the failed run. This does not relax Shopify's
network policy or introduce another egress route.

## Manual read-only inspection for the failed legacy bootstrap

After reviewed promotion of the inspection code and exact-main CI, use the existing
Production Feature Release workflow on main with `release_mode=inspect`,
`confirm=INSPECT_PRODUCTION_RELEASE_RECOVERY`, and the exact main source SHA.
Only the separate inspection job runs. It uses existing production credentials,
loads certified identity, derives the existing direct URL, and reports aggregate
legacy inventory before a read-only Admin API preflight. No migration, OAuth,
Worker deployment, subscription mutation, Shopify release or retry is authorized.
If the release gate table is absent, cooldown and claim state are explicitly
unknown (null); no schema repair occurs. A 401 preflight is not provider proof,
and even a fully successful inspection cannot recreate a prior subscription baseline.
Run the production release only under separate explicit authorization after recovery
review; do not assume a fresh runner has the same network access.
