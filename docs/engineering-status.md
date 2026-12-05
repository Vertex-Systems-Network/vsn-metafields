# Engineering status

Evidence-driven acceptance progress for the remaining ANPOS work units. `scripts/check_meta_acceptance_progress.py` generates and checks the table below.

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

## Active release reliability work

For the current Shopify release IP reliability effort, read [active engineering handoff](operations/shopify-release-reliability-handoff.md) and GitHub issue #493 before resuming. This is separate from the generated META acceptance table above.
