const REQUIRED = ["read_products", "write_products", "read_orders", "write_metaobjects", "write_metaobject_definitions"];

// Use one contract before claiming, at runtime health, and before OAuth.
export function validProductionRefreshScopes(value) {
  if (typeof value !== "string" || !/^[a-z_]+(?:,[a-z_]+)*$/.test(value)) return false;
  const granted = value.split(",");
  return new Set(granted).size === granted.length && REQUIRED.every(scope => granted.includes(scope));
}
