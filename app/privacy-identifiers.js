// Preserve exact Shopify decimal identifiers without coercing arrays, objects or
// unsafe JSON numbers into a different customer/order identity.
export function privacyNumericId(value) {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value > 0 ? String(value) : "";
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? value : "";
}

export function privacyContact(value, kind) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new RangeError("Invalid privacy contact identifier.");
  const text = value.trim();
  if (!text) return "";
  const valid = kind === "email"
    ? text.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(text)
    : text.length <= 32 && /^\+?[0-9 ()-]+$/.test(text) && text.replace(/\D/g, "").length >= 7;
  if (!valid) throw new RangeError("Invalid privacy contact identifier.");
  return kind === "email" ? text.toLowerCase() : text;
}
