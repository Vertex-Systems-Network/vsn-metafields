// Request identity is only a client correlation value; authentication and
// actual permissions always come from the server's current installation.
export function diagnosticUrl(search, check) {
  const query = new URLSearchParams(search);
  query.delete("check");
  if (check !== undefined) query.set("check", check);
  return "/app/api/diagnostics?" + query;
}
export function diagnosticReadback(response, check) {
  if (!response || (check != null && response.check !== check)) return null;
  return response;
}
export function permissionReadbackNotice(outcome, response) {
  if (!outcome || !response) return null;
  const label = outcome.label;
  if (response.ok !== true || !response.diagnostics) return {
    tone: "error",
    text: label + ": could not verify the installed permission. Refresh status before using the picker.",
  };
  const state = response.diagnostics.features?.[outcome.feature];
  if (!state || !Array.isArray(state.missing)) return {
    tone: "error", text: label + ": installed permission status is unavailable.",
  };
  if (!state.missing.length) return {
    tone: state.ready === true ? "success" : "warning",
    text: state.ready === true
      ? label + " is ready. Shopify installation and plan verified."
      : label + " permission is granted. Activate the app plan to use this picker.",
  };
  if (outcome.result === "declined") return {
    tone: "warning", text: label + " permission was declined. You can enable it later.",
  };
  return {
    tone: outcome.result === "error" ? "error" : "warning",
    text: label + ": Shopify has not confirmed the installed permission. Refresh status or reopen the app before retrying.",
  };
}
const SETUP = [
  { id: "plan", label: "Activate the existing app plan", path: "/app/packages", action: "View plans", verified: true },
  { id: "scopes", label: "Confirm product and metaobject permissions", path: "/app/guide", hash: "#connection", action: "Review permissions", verified: true },
  { id: "definition", label: "Create or enable a definition", path: "/app", hash: "#definition-editor", action: "Create a field", verified: false },
  { id: "value", label: "Choose a resource and save a typed value", path: "/app", hash: "#value-editor", action: "Open value editor", verified: false },
  { id: "theme", label: "Add an app block in a compatible theme", path: "/app/guide", hash: "#storefront", action: "Theme setup guide", verified: false },
  { id: "verify", label: "Preview desktop/mobile and variant changes", path: "/app/guide", hash: "#storefront", action: "Verification guide", verified: false },
];
export function onboardingSteps(info) {
  const plan = info?.hasActivePlan === true;
  const core = ["values", "metaobjects"].every(key =>
    Array.isArray(info?.features?.[key]?.missing) && info.features[key].missing.length === 0);
  return SETUP.map(step => ({
    ...step,
    status: step.id === "plan" ? (plan ? "verified" : "action") :
      step.id === "scopes" ? (core ? "verified" : "action") :
      plan && core ? "manual" : "waiting",
  }));
}
