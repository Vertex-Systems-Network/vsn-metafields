// Explicit, reviewed compatibility patch for the pinned Shopify router.
// Only adds two opt-in storage hooks at the original offline OAuth call sites.
// No auth validation, online exchange, afterAuth or non-opt-in behavior changes.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const PACKAGE = "@shopify/shopify-app-react-router";
const VERSION = "3.0.2";
const INTEGRITY = "sha512-h33VBhK1OimAnGmB1SIHOOMC8q7Ce/Dxr/2/OxEZeJAXT6zF3p83ADDJoWwCHoY7vTdk6Jrf+W/VoVzS37eEiw==";

function replaceExactlyOnce(source, pattern, replacement, label) {
  const matches = [...source.matchAll(new RegExp(pattern.source, "g"))];
  if (matches.length !== 1) throw new Error("Unexpected pinned SDK source: " + label);
  return source.replace(pattern, replacement);
}

export function patchRefresh(source) {
  const marker = "/* vsn-offline-refresh-hook-v1 */";
  if (source.includes(marker)) {
    if (source.split(marker).length !== 2 ||
        !source.includes("return config.sessionStorage.vsnRefreshOfflineSession(shop,"))
      throw new Error("Invalid existing refresh patch.");
    return source;
  }
  // Matches the compiled form of the reviewed 3.0.2 source, including
  // Rollup's ESM or CJS default-import property spelling.
  return replaceExactlyOnce(source,
    /const offlineSession = await ([\w$.]+)\(\s*params,\s*shop,\s*session\.refreshToken,?\s*\);\s*await config\.sessionStorage\.storeSession\(offlineSession\);\s*return offlineSession;/,
    (original, callee) => marker + "\n" +
      "        if (typeof config.sessionStorage.vsnRefreshOfflineSession === 'function') {\n" +
      "            return config.sessionStorage.vsnRefreshOfflineSession(shop, ({ refreshToken: currentRefreshToken }) => " +
      callee + "(params, shop, currentRefreshToken));\n" +
      "        }\n        " + original,
    "offline refresh");
}

export function patchExchange(source) {
  const marker = "/* vsn-offline-exchange-hook-v1 */";
  if (source.includes(marker)) {
    if (source.split(marker).length !== 2 ||
        !source.includes("return config.sessionStorage.vsnExchangeOfflineSession(shop,"))
      throw new Error("Invalid existing exchange patch.");
    return source;
  }
  return replaceExactlyOnce(source,
    /const\s*\{\s*session:\s*offlineSession\s*\}\s*=\s*await exchangeToken\((\{\s*request,\s*sessionToken,\s*shop,\s*requestedTokenType:\s*[\w$.]+\.OfflineAccessToken,?\s*\})\);\s*await config\.sessionStorage\.storeSession\(offlineSession\);/,
    (original, args) => marker + "\n" +
      "            const offlineSession = await (async () => {\n" +
      "                if (config.future.expiringOfflineAccessTokens && typeof config.sessionStorage.vsnExchangeOfflineSession === 'function') {\n" +
      "                    return config.sessionStorage.vsnExchangeOfflineSession(shop, async () => (await exchangeToken(" + args + ")).session);\n" +
      "                }\n                " + original + "\n" +
      "                return offlineSession;\n" +
      "            })();",
    "offline token exchange");
}

export function applyPinnedSdkPatch(root = process.cwd(), { check = false } = {}) {
  const dir = resolve(root, "node_modules", PACKAGE);
  const installed = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(resolve(root, "package-lock.json"), "utf8"));
  const entry = lock.packages["node_modules/" + PACKAGE];
  if (installed.name !== PACKAGE || installed.version !== VERSION ||
      entry?.version !== VERSION || entry.integrity !== INTEGRITY)
    throw new Error("Shopify SDK changed; review the offline coordination patch before updating.");
  // Prepare all four edits before touching any file. Check both package
  // module formats, because Node and the Worker bundler can resolve differently.
  const edits = [];
  for (const [format, ext] of [["esm", "mjs"], ["cjs", "js"]]) {
    for (const [relative, transform] of [
      ["helpers/ensure-offline-token-is-not-expired", patchRefresh],
      ["authenticate/admin/strategies/token-exchange", patchExchange],
    ]) {
      const file = resolve(dir, "dist", format, "server", relative + "." + ext);
      const original = readFileSync(file, "utf8");
      const next = transform(original);
      if (check && next !== original) throw new Error("Required pinned SDK patch not installed.");
      edits.push({ file, original, next });
    }
  }
  for (const { file, original, next } of edits) {
    if (next !== original) writeFileSync(file, next);
    const syntax = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (syntax.status !== 0) throw new Error("Patched Shopify SDK failed syntax validation.");
  }
  console.log("pinned_shopify_offline_sdk_patch=pass");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  applyPinnedSdkPatch(process.cwd(), { check: process.argv.includes("--check") });
}
