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
release flags and exact source SHA. The candidate wiring exposes this through the existing
Production Feature Release workflow with a separate Worker-only inspection confirmation.
Use only within a separately authorized recovery operation with the existing protected
production environment. It uses repeatable-read READ ONLY, bounded aggregate queries and no Shopify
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

## Separately authorized legacy recovery canary (candidate)

Read-only inspection 47516548761 found six expired access tokens and six stored
scope mismatches, with refresh tokens present and unexpired according to storage.
An expired-token HTTP 401 cannot prove network access. Shopify documents that a
write scope includes read access to the same resource (https://shopify.dev/docs/api/usage/access-scopes).
Keep the certified requested scope string unchanged, but evaluate granted access
using that implication in the Worker and read-only SQL inspection. This is not
proof that the six observed scope mismatches were only redundant read grants.

After reviewed promotion, green main CI and exact matching live staging acceptance,
the existing Production Feature Release workflow has a separately authorized mode:
`release_mode=recover-canary`, `confirm=RECOVER_ONE_PRODUCTION_OFFLINE_SESSION`,
exact current main SHA. Requires healthy legacy runtime, certified production
identity, bounded canonical inventory and read-only preflight. Chooses the same
lexicographically first shop, not the next expired shop. At most one OAuth attempt
per invocation, commits the returned pair before checking Shopify app identity,
actual granted scopes and read-only subscription access. A fresh valid pair is not
rotated. No migrations, billing or Shopify/Worker release, or network change.
No merchant domain, raw response or token is printed by the canary CLI. Legacy
SDK does not participate in the shared lock, so CAS/ambiguous commit still require
inspection and operator reconciliation. A failed proof may leave a committed
replacement pair; preserve it. A passing canary proves one shop from one runner,
not all six shops, historical subscription parity or future runner egress.
Never rerun automatically, and never treat canary success as bootstrap approval.

## Worker-mode HTTP 429 after successful bootstrap

Bootstrap 47569439720 succeeded; six merchant sessions ready, 12 Session rows,
three active subscriptions unchanged against its pre-deploy digest. Subsequent
Worker release 47570424274 failed HTTP 429 before baseline, migration or deploy.
The 15-minute refresh cooldown is consistent with timing; the client did not
capture a specific response code. Do not reset claims, force expiry or retry blindly.

After reviewed promotion of this candidate and green exact main CI, dispatch
`release_mode=inspect-worker`, `confirm=INSPECT_PRODUCTION_WORKER_RECOVERY`,
with current exact main SHA. It validates healthy live Worker mode, logs observed
live source separately, and invokes the existing aggregate read-only SQL inspection.
It does not call Shopify, request signed refresh/audit, modify claims, run OAuth,
perform migrations, deploy a Worker or publish Shopify. Legacy modes are rejected
on a Worker runtime. Missing gate schema fails closed for Worker inspection.
An elapsed cooldown or healthy stored inventory alone is not retry authorization.
Preserve bootstrap evidence and review separately before any subsequent release.
