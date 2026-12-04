# Production refresh disconnect hardening

Tracking #493. Candidate only; no activation.

Both Worker configs opt into incoming Request.signal without changing the existing
compatibility date. The authenticated production refresh handler registers its
operation using the existing execution context waitUntil before admitting OAuth.
An aborted request stops admitting work before claim, before inventory, after lock
acquisition, before OAuth, and after the credential transaction. Once a provider
rotation starts, the client signal is deliberately not forwarded to OAuth or the
database: a returned token pair must be persisted under the shared lock before any
new work. A disconnect cannot be treated as verified success or permission to retry.
The existing durable cooldown stays intact. A shared required-scope validator
rejects missing/duplicate scopes before claim and is used by health and reconciliation.

Cloudflare documents at most 30 seconds of waitUntil grace following disconnect
or response completion; platform shutdown, network failure or transaction timeouts
can still interrupt persistence. This is best-effort protection, not a durable
queue or guarantee of recovering a lost OAuth response. The existing 120-second
admission budget and 15-minute claim remain unchanged. No new service, secret,
migration, workflow or paid infrastructure. Live platform cancellation and
maximum inventory/subrequest timing remain unverified; do not activate production
until the approved staging/recovery acceptance is complete. See:
https://developers.cloudflare.com/workers/platform/limits/
https://developers.cloudflare.com/workers/configuration/compatibility-flags/
