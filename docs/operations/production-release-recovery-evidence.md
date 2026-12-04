# Production release recovery evidence

Tracking issue #493. This is evidence collection, not rollback authorization.

The existing protected-main production feature release captures three JSON records
in the Actions step summary and log: before migrations/deploy, after Worker health
and subscription parity, and after Shopify app release and subscription parity.
Each record contains only validated public release identifiers, source SHA, Worker
version, release mode, subscription digest/counts, Session count, and pending
migration names from preflight. The pre-deployment record is written after the initial token refresh, subscription
snapshot and migration checks, but before schema changes or Worker deployment;
it is available even if a later step fails. The final record confirms the same 100% deployed version as the Worker
job; mixed traffic, ambiguous latest deployments, drift or missing evidence fails
closed. The completed record includes the exact Shopify version name reported by
the successful CLI release step, not an independent Shopify control-plane read.
No raw provider JSON or secrets are emitted.

For an incident, preserve the run and attempt, previous and observed version IDs,
source, modes, and original baseline; check workflow job/step results independently.
The records are not cryptographic attestations, do not establish atomic provider
state, and are subject to GitHub retention. A completed record is not permission to
roll back; each record explicitly states rollbackAuthorized=false. A failed app
release or absent final record is not a verified complete release. Existing
automatic Worker rollback remains limited to its own job, and Shopify app release
failures still require separately authorized recovery.

Before any coordinated emergency rollback, independently verify current Cloudflare
version/source, the target version's bindings and compatibility with currently
applied additive migrations, merchant inventory, original subscription baseline,
and the Shopify app/config version. Obtain explicit authorization; do not reopen
the consumed historical rollback window or use a legacy version to bypass
coordination. No automatic emergency activation is introduced here.

No new workflows, secrets, schema changes, live deployment or paid infrastructure.
