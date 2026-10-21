import { spawnSync } from "node:child_process";
import process from "node:process";

// The default shopify.app.toml still pins the retired Railway URL for cutover
// contracts. Deploying it would point the live app at a dead host, so local
// deploys must name a non-production config; production ships via workflows.
const ALLOWED = new Set(["local"]);
const args = process.argv.slice(2);
const index = args.findIndex((arg) => arg === "--config" || arg === "-c");
const inline = args.find((arg) => arg.startsWith("--config="));
const config = inline ? inline.slice("--config=".length) : args[index + 1];

if (!config || (index === -1 && !inline)) {
  throw new Error(
    "Refusing default shopify.app.toml deploy. Use `npm run deploy -- --config local`; " +
      "staging and production deploy only through their GitHub workflows.",
  );
}
if (!ALLOWED.has(config)) {
  throw new Error(`Refusing local deploy of config "${config}". Allowed: ${[...ALLOWED].join(", ")}.`);
}

const result = spawnSync("shopify", ["app", "deploy", ...args], { stdio: "inherit" });
process.exit(result.status ?? 1);
