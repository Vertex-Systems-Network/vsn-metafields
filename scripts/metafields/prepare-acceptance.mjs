import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// Offline preparation only. No network, credentials, Shopify writes or evidence promotion.
const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(resolve(root, path), "utf8");

const cases = {
  "META-007/cross_worker_e2e": ["staging", "Disposable private entry; overlapping authenticated save/delete with independent Worker request observations; verify stale rejection and cleanup."],
  "META-007/raw_browser_payload": ["staging", "Capture sanitized browser request for a one-field update; prove untouched fields omitted and preserved by provider readback."],
  "META-007/public_tier_transitions": ["owner-authorized staging", "Provider-confirmed entitlement; verify private/public consent and Draft/Active transitions; restore disposable fixture."],
  "META-009/two_theme_public_render": ["staging", "Compare populated storefront renders on unpublished Horizon and Tinker; capture exact app/extension SHA, theme and fixture."],
  "META-009/variant_refresh": ["staging", "Rapid A/B/A selections, empty-to-populated, failed section request, recovery; capture network timings and correct displayed variant."],
  "META-009/typed_media_references": ["staging", "Actual Shopify filters render image/video/reference/FAQ fixtures; unsupported and incomplete values stay hidden or use configured fallback."],
  "META-009/accessibility_perf": ["staging", "Two themes, keyboard/axe/manual review, mobile and desktop overflow, section request counts and latency; record measured results."],
  "META-006/settings_45": ["staging", "Exercise generated settings matrix with two independent instances, persist/reload, verify output, restore both unpublished drafts."],
  "META-006/responsive_matrix": ["staging", "320px, tablet and desktop; 200%/400% browser zoom; measure overflow within theme section; check all three layouts."],
  "META-006/wcag_keyboard_screenreader": ["staging", "Verify keyboard focus, accessible labels, link behavior, screen-reader output and error recovery; retain actual observations."],
  "META-010/installed_dev_app": ["development", "Verify fresh installation on authorized development shop, complete guide, definition, typed value and draft theme block."],
  "META-010/authorized_tier_transitions": ["owner-authorized staging", "Obtain provider-confirmed Starter/Growth/Pro states; verify limits and access transitions without automated financial approval."],
  "META-010/permission_denials": ["owner-authorized staging", "Use isolated non-granted session; record refusal, failed readback, recovery and verified permission after authorized approval."],
  "META-010/responsive_a11y": ["staging", "Dashboard, guide, forms and connection recovery at narrow widths and zoom; keyboard and screen-reader checks."],
  "META-011/full_installed_e2e": ["staging", "Execute full merchant task flow and two-theme integration using exact candidate SHA; capture provider readback and cleanup."],
  "META-011/csv_file_transport": ["staging", "Observe native file selection, immutable preview, actual download and file bytes; verify CSV roundtrip and restore disposable values."],
  "META-011/a11y_performance": ["staging", "Measure app and storefront responsiveness, accessibility and network costs, including errors and busy states."],
  "META-011/security_privacy_rollback": ["staging + independent review", "Authorized signed privacy webhook delivery/fulfillment, security and isolated rollback/recovery proof; do not use genuine customer data."],
  "META-012/staging_release_certified": ["release hold", "All META-011 checks verified at exact staging source; independent review of evidence."],
  "META-012/rollback_certified": ["release hold", "Independent protected rollback certification and stop criteria; no production rollback operation without authorization."],
  "META-012/authorized_promotion": ["explicit production approval", "Reviewed exact staging candidate promotion to main and recorded owner production authorization."],
  "META-012/progressive_deploy": ["explicit production approval", "Guarded progressive release of approved immutable candidate, with health and stop/rollback checks."],
  "META-012/live_postrelease": ["explicit production approval", "Post-release provider/session/billing parity, health and privacy readbacks; record rollback watch results."],
};

function choices(setting) {
  if (setting.type === "range") return [...new Set([setting.min, setting.default, setting.max])];
  if (setting.type === "select") return setting.options.map((option) => option.value);
  if (setting.type === "checkbox") return [true, false];
  if (setting.type === "color") return [...new Set([setting.default, "#123456", "#f0e0d0"])];
  if (setting.type === "product" || setting.type === "collection") return [null, { fixture: setting.type + "-A" }, { fixture: setting.type + "-B" }];
  if (setting.type === "text") {
    if (/^key_[1-5]$/.test(setting.id)) return ["", "material", "custom.material", "custom.missing"];
    if (setting.id === "namespace") return ["custom", "vsn_acceptance"];
    return [...new Set(["", setting.default, "QA " + setting.id + " <&>"].filter((value) => typeof value === "string"))];
  }
  throw new Error("No acceptance strategy for setting: " + setting.id);
}

export function prepareAcceptance(ledger, schema) {
  const settings = schema.settings.filter((setting) => setting.id);
  if (settings.length !== 45 || new Set(settings.map((setting) => setting.id)).size !== settings.length)
    throw new Error("Specifications settings changed; review the matrix.");
  const pending = ledger.units.flatMap((unit) => unit.checks.filter((check) => !check.verified).map((check) => {
    const id = unit.id + "/" + check.id;
    if (!Object.hasOwn(cases, id)) throw new Error("Unmapped acceptance gate: " + id);
    const [environment, procedure] = cases[id];
    return { id, label: check.label, environment, procedure, status: "not_executed",
      requiredEvidence: ["exact_source_sha", "actual_observations", "result", "reviewer", "artifact_paths", "cleanup_or_no_mutation"] };
  }));
  if (new Set(pending.map((item) => item.id)).size !== pending.length)
    throw new Error("Duplicate acceptance gate.");
  return {
    kind: "acceptance_preparation_only",
    executionAllowed: false,
    verifiedModules: ledger.overall_verified_complete,
    totalModules: ledger.overall_total,
    pending,
    specifications: {
      themes: ["Horizon (unpublished)", "Tinker (unpublished)"],
      instances: ["A", "B"],
      layouts: ["rows", "table", "cards"],
      viewportWidths: [320, 768, 1280],
      browserZoomPercent: [100, 200, 400],
      settingMatrix: settings.map((setting) => ({ id: setting.id, type: setting.type, values: choices(setting) })),
      perCaseEvidence: ["original_value", "temporary_value", "persisted_reload_value", "rendered_output", "restored_value", "restored_reload_value"],
    },
  };
}

export function loadAcceptancePacket() {
  const ledger = JSON.parse(read("config/ai/pending-acceptance-progress.json"));
  const match = read("extensions/vsn-storefront/blocks/vsn-specifications.liquid").match(/{% schema %}([\s\S]*?){% endschema %}/);
  if (!match) throw new Error("Specifications schema missing.");
  return prepareAcceptance(ledger, JSON.parse(match[1]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(loadAcceptancePacket(), null, 2));
}
