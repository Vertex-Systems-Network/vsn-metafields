# Remaining acceptance execution packet

Generate a read-only, exact-schema task packet before the next authorized acceptance session:

```sh
node scripts/metafields/prepare-acceptance.mjs > /tmp/vsn-acceptance-packet.json
```

This derives all pending gate IDs directly from the canonical ledger and every Specifications setting from the shipped Liquid schema. It rejects an unmapped gate or changed 45-setting schema. It does not open a browser, connect to a store, change the ledger or generate acceptance evidence. Fixture names are placeholders, not actual Shopify resource IDs. Resolve them only on a verified isolated test shop.

## Execution order and evidence

1. Verify exact development source, green CI, authorized environment, test identity, database and extension version. No production customer data.
2. META-006: execute the generated 45-setting matrix on the two unpublished themes, with two independent block instances. Change one setting at a time with otherwise valid fixtures; save/reload and compare output; restore and confirm reload. Test interaction combinations, all layouts, typed formatting, 320px/tablet/desktop and actual browser zoom and keyboard/screen-reader behavior.
3. META-007 and META-009: isolated entry and storefront fixtures; record actual overlapping Worker requests and sanitized one-field update payload, variant/network behavior, typed provider render and cleanup. Public/Pro access requires provider-confirmed entitlement and owner consent.
4. META-010: installed development onboarding, denied-scope recovery and accessibility. Provider tier transition approval is a user action.
5. META-011: full merchant integration, native CSV file chooser/download bytes, measured accessibility/performance and authorized privacy/recovery verification. Record partial failures honestly; never promote a mock result into provider evidence.
6. META-012: held until META-011, independent rollback assurance and explicit production authorization. Do not dispatch staging or production as a consequence of generating this packet.

For each executed check record the exact SHA, app/extension and environment, actual result, artifacts, reviewer identity, fixture cleanup/restoration or no-mutation proof. Use the repository's existing evidence and review process; only update the ledger when every part of a composite gate is verified. Avoid including tokens, raw cookies, customer data or merchant secrets.

## Dependency closeout

PR #546 merged to development b7d61d8e, with App Validation 48042509956, Quality Gates 48042509991 and Dependency Security Audit 48042509833 passed. #484/#485/#486 closed after verified manifest/lockfile readback. The remaining seven bot proposals are explicitly carried forward, not merged into main:

| Proposal | Reason held | Required migration |
| --- | --- | --- |
| #487 Shopify SDK | Offline token coordination patch pins router 3.0.2 and integrity; router 4 changes Polaris default and webhook refresh behavior | UI/types/Prisma session-storage subset merged in #558; compatible API/core subset proposed; independent protected patch review and router migration with installed embedded UI remain |
| #482 GraphQL 17 | Major change to existing GraphQL 16/provider integration | Verify schema, provider contracts and dependency peer compatibility |
| #481/#479 React 19 | React/DOM and types must move together | Coordinated rendering/hydration, embedded UI, build and browser acceptance |
| #480 ESLint 10 | Existing React Hooks plugin supports 8 only; React, JSX a11y and import plugins declare through 9 | Flat config bridge proposed on current pins; coordinated plugin and major ESLint compatibility remains required |
| #478 Prisma 7 | Client, CLI and adapter all pinned to 6.19.3 | Coordinated schema/client/adapter migration, Node and Worker/session/DB certification |
| #538 setup-node | Touches protected release workflows; development already has v7.1.0 in audit workflow | Review pinned action and authorized workflow update separately |

These are compatibility holds, not findings that newer versions are unsafe. High/critical dependency audit passed for the merged candidate; monitor future security advisories. No protected workflow changes or runtime major upgrades in this packet.
