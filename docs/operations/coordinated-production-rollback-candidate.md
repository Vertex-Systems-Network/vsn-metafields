# Coordinated production rollback candidate validation

Tracking issue #493. This is an offline source/evidence check, not an emergency
deployment workflow. It intentionally fails closed when no earlier complete
coordinated release exists (including the first bootstrap).

After separately authenticating the original Actions run and attempt logs and
confirming the protected main commit from GitHub, export the exact JSON records
from the completed prior release and the incident's pre-deployment checkpoint.
Do not edit or substitute the original incident subscription baseline. From a
trusted full repository checkout, run:

```sh
node scripts/cloudflare/validate-coordinated-rollback-candidate.mjs --inspect \
  owner/repository EXACT_PROTECTED_MAIN_SHA prior-complete.json incident-before.json
```

The validator requires the prior record's observed Worker version, exact source
and coordinated mode to match the incident's recorded previous live version.
It checks exact local Git commit objects and ancestry through the supplied main
SHA. It conservatively rejects any incident with pending migrations, or source
differences in Prisma, Shopify app configuration, extensions, Wrangler config
or certified environment bindings. It requires the coordinated runtime files
to exist at both source commits. No checkout changes or network/provider calls.

The two JSON inputs are untrusted until independently authenticated. The tool
cannot certify GitHub branch protection, the actual currently active Cloudflare
deployment or stored version bindings, the applied production migration checksums,
database schema/data compatibility, live Shopify version, merchant token validity,
or subscription parity. Even unchanged source contracts do not prove runtime or
data compatibility. Every successful result explicitly marks these checks unverified
and rollbackAuthorized=false. The original incident baseline is retained, not
replaced by the earlier release's potentially stale merchant count.

Before any recovery action, obtain separate authorization and independently verify
the actual Cloudflare target version, live database migration state and compatibility,
current Shopify version, and subscription baseline. If the first coordinated
bootstrap failed or live evidence is absent, escalate instead of using the old
historical rollback window. Do not reset a durable refresh claim or restore an old
credential pair. No new workflow, manual secrets, infrastructure, billing changes
or live deployment are authorized by this document.
