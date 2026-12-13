import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import legacy from "./.eslintrc.cjs";

// Transitional flat configuration. Translate the established presets instead
// of weakening rules while their publishers add newer ESLint peer support.
const baseDirectory = fileURLToPath(new URL(".", import.meta.url));
const compat = new FlatCompat({
  baseDirectory,
  resolvePluginsRelativeTo: baseDirectory,
  recommendedConfig: js.configs.recommended,
  allConfig: js.configs.all,
});

export default [
  {
    // Legacy invocation used .gitignore and did not discover dot directories
    // or .mjs files by default. Keep that scope; .mjs tests/scripts run through
    // their existing explicit Node contract and release checks.
    ignores: [
      "**/.*", "**/node_modules/**", "**/*.mjs",
      "build/**", "app/build/**", "public/build/**", "public/_dev/**",
      "app/public/build/**", "prisma/generated/**", "extensions/*/dist/**",
    ],
  },
  ...compat.config(legacy),
];
