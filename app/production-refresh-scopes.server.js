const REQUIRED = ["read_products", "write_products", "read_orders", "write_metaobjects", "write_metaobject_definitions"];

// Use one contract before claiming, at runtime health, and before OAuth.
export function validProductionRefreshScopes(value) {
  if (typeof value !== "string" || !/^[a-z_]+(?:,[a-z_]+)*$/.test(value)) return false;
  const granted = value.split(",");
  return new Set(granted).size === granted.length && REQUIRED.every(scope => granted.includes(scope));
}

// Shopify write access includes read access to the same resource. The certified
// requested-scope contract above stays exact; only granted-scope proof uses
// this implication. Never infer write access from a read grant.
export function hasGrantedProductionScopes(value, required) {
  const list = typeof value === "string" ? value.split(",").map(s => s.trim()) : value;
  if (!Array.isArray(list) || !Array.isArray(required) || !required.length ||
      !list.every(s => typeof s === "string" && /^[a-z_]+$/.test(s)) ||
      !required.every(s => typeof s === "string" && /^[a-z_]+$/.test(s))) return false;
  const granted = new Set(list);
  return required.every(s => granted.has(s) ||
    (s.startsWith("read_") && granted.has("write_" + s.slice(5))));
}
