import test from "node:test";
import assert from "node:assert/strict";
import { build, transformSync } from "esbuild";
import { createRequire } from "node:module";
import React from "react";
import { renderToString } from "react-dom/server";
import { resolve } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { HELP_TOPICS } from "../app/help-content.js";
import { HELP_SCREENSHOTS, WORKSPACE_SCREENSHOTS, THEME_SCREENSHOTS } from "../app/help-screenshots.js";
import { THEME_HELP } from "../app/theme-help.js";
import { APP_NAME, APP_VERSION, appDisplayName, appEnvironmentTag, appDisplayVersion } from "../app/product-config.js";
import { requestAppName } from "../app/product-identity.server.js";
import { productionReleaseMode } from "../app/production-release-mode.server.js";
import { getWorkspaceContentLayout } from "../app/workspace-content-layout.js";

const require = createRequire(import.meta.url);
const cache = new Map();
async function renderRoute(name, fetchers = [], exportName = "default", props = {}) {
  if (!cache.has(name))
    cache.set(
      name,
      (
        await build({
          entryPoints: [resolve(`app/routes/${name}`)],
          bundle: true,
          platform: "node",
          format: "cjs",
          jsx: "automatic",
          write: false,
          external: [
            "react",
            "react/jsx-runtime",
            "react-router",
            "prop-types",
          ],
        })
      ).outputFiles[0].text,
    );
  const module = { exports: {} };
  let index = 0;
  const router = {
    useNavigation: () => ({ state: "idle" }),
    useFetchers: () => [],
    useLocation: () => ({
      search: "?shop=example.myshopify.com&host=embedded",
      pathname: "/app",
    }),
    useFetcher: () => ({
      state: "idle",
      load: () => {},
      submit: () => {},
      ...fetchers[index++],
    }),
    Link: ({ to, children, ...props }) =>
      React.createElement(
        "a",
        { ...props, href: `${to.pathname}${to.search || ""}${to.hash || ""}` },
        children,
      ),
    NavLink: ({ to, children, className }) =>
      React.createElement(
        "a",
        {
          href: `${to.pathname}${to.search || ""}`,
          className: className({ isActive: to.pathname === "/app" }),
          "aria-current": to.pathname === "/app" ? "page" : undefined,
        },
        children,
      ),
  };
  new Function("require", "module", "exports", cache.get(name))(
    (id) => (id === "react-router" ? router : require(id)),
    module,
    module.exports,
  );
  return renderToString(
    React.createElement(module.exports[exportName], props),
  ).replace(/<!--.*?-->/g, "");
}
test("Metaobjects first render does not dereference an absent entries response", async () => {
  assert.match(
    await renderRoute("app.metaobjects.jsx"),
    /Loading your definitions/,
  );
  assert.match(
    await renderRoute("app.metaobjects.jsx", [
      { data: { ok: true, definitions: [], types: [] } },
    ]),
    /Your first reusable content collection/,
  );
});
test("deployment identity overrides optimized build mode for app titles", () => {
  assert.equal(requestAppName({ cloudflare: { env: { APP_ENV: "staging", NODE_ENV: "production" } } }), `${APP_NAME} (Staging)`);
  assert.equal(requestAppName({ cloudflare: { env: { APP_ENV: "production", NODE_ENV: "development" } } }), APP_NAME);
  assert.equal(requestAppName({ cloudflare: { env: { APP_ENV: "local" } } }), `${APP_NAME} (Dev)`);
  assert.equal(appDisplayName("development"), `${APP_NAME} (Dev)`);
  assert.equal(appDisplayName(undefined), APP_NAME);
});
test("actual page loaders, metadata and health use trusted server identity, ignoring URL overrides", async () => {
  const { PRO_PLAN } = await import("../app/billing-config.js");
  const load = (file) => {
    const module = { exports: {} };
    const code = transformSync(readFileSync(resolve(file), "utf8"), { loader: "jsx", format: "cjs" }).code;
    const deps = {
      "react-router": {},
      "@shopify/shopify-app-react-router/server": {},
      "@shopify/shopify-app-react-router/react": {},
      "@shopify/app-bridge-react": {},
      "../shopify.server": { authenticate: { admin: async () => ({}) } },
      "../../shopify.server": { login: () => {} },
      "../db.server": {},
      "../components/Workspace": {},
      "../styles/workspace.css": {},
      "./styles.module.css": {},
      "../product-config": { APP_NAME, APP_VERSION: "test-version" },
      "../../product-config": { APP_NAME },
      "../product-identity.server": { requestAppName },
      "../../product-identity.server": { requestAppName },
      "../billing-config": { PRO_PLAN },
      "../production-release-mode.server.js": { productionReleaseMode },
    };
    new Function("require", "module", "exports", code)((id) => { assert.ok(id in deps, id); return deps[id]; }, module, module.exports);
    return module.exports;
  };
  const app = load("app/routes/app.jsx"), landing = load("app/routes/_index/route.jsx"), health = load("app/routes/healthz.jsx");
  for (const APP_ENV of ["local", "staging", "production"]) {
    const context = { cloudflare: { env: { APP_ENV, NODE_ENV: "production", APP_COMMIT_SHA: "tested-sha", SHOPIFY_API_SECRET: "must-not-leak" } } };
    const request = new Request("https://example.invalid/?APP_ENV=production&title=attacker");
    for (const route of [app, landing]) {
      const data = await route.loader({ request, context });
      assert.equal(data.appName, appDisplayName(APP_ENV));
      assert.equal(route.meta({ data })[0].title, data.appName);
    }
    const response = await health.loader({ context });
    const data = await response.json();
    assert.equal(data.displayName, appDisplayName(APP_ENV));
    assert.equal(data.commitSha, "tested-sha");
    assert.equal(data.productionReleaseMode, APP_ENV === "production" ? "legacy" : undefined);
    assert.equal(data.plan.amount, 60);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.ok(!JSON.stringify(data).includes("must-not-leak"));
  }
  const origin = "https://ci-prod.example.workers.dev";
  const enabled = { APP_ENV: "production", APP_COMMIT_SHA: "a".repeat(40),
    VSN_DB_TARGET: "neon", SHOPIFY_APP_URL: origin, PRODUCTION_APP_URL: origin,
    SHOPIFY_API_KEY: "ci-prod", PRODUCTION_SHOPIFY_API_KEY: "ci-prod",
    SHOPIFY_API_SECRET: "must-not-leak", STAGING_APP_URL: "https://ci-stage.example.workers.dev",
    STAGING_SHOP: "ci-stage.myshopify.com", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
    STAGING_NEON_ENDPOINT_ID: "ep-ci-stage",
    DATABASE_URL: "postgresql://ci:db-secret@ep-ci-prod-pooler.region.neon.tech/db",
    DIRECT_URL: "postgresql://ci:db-secret@ep-ci-prod.region.neon.tech/db",
    SCOPES: "read_products,write_products,read_orders,write_metaobjects,write_metaobject_definitions",
    VSN_COORDINATED_OFFLINE_AUTH: "1", VSN_PRODUCTION_WORKER_AUDIT: "1", VSN_PRODUCTION_WORKER_REFRESH: "1" };
  for (const [env, expected] of [[enabled, "worker"],
    [{ ...enabled, VSN_PRODUCTION_WORKER_REFRESH: "0" }, "invalid"],
    [{ ...enabled, DIRECT_URL: enabled.DATABASE_URL }, "invalid"]]) {
    const response = await health.loader({ context: { cloudflare: { env } } });
    const data = await response.json();
    assert.equal(data.productionReleaseMode, expected);
    assert.equal(data.commitSha, enabled.APP_COMMIT_SHA);
    assert.equal(data.plan.amount, 60);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.doesNotMatch(JSON.stringify(data), /must-not-leak|db-secret|ci-stage\.myshopify\.com|ep-ci-prod|ci-prod\.example/);
  }
});
test("workspace server rendering uses the same environment title in its header and footer", async () => {
  for (const environment of ["local", "staging", "production"]) {
    const appName = appDisplayName(environment);
    const html = await renderRoute("../components/Workspace.jsx", [], "Workspace", { appName });
    assert.ok(html.includes(`aria-label="${appName} home"`));
    assert.equal((html.match(new RegExp(`<span>${appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span>`, "g")) || []).length, 2);
    if (environment === "production") assert.doesNotMatch(html, /\(Dev\)|\(Staging\)/);
  }
});
test("Metaobjects renders failed or malformed catalog responses without an application crash", async () => {
  assert.match(
    await renderRoute("app.metaobjects.jsx", [
      { data: { ok: false, error: "Plan required" } },
    ]),
    /Plan required/,
  );
  assert.match(
    await renderRoute("app.metaobjects.jsx", [
      { data: { ok: true, definitions: {}, types: {} } },
    ]),
    /Your first reusable content collection/,
  );
});
test("three plan cards show real limits and retain existing ACTIVE test Pro access", async () => {
  const html = await renderRoute("app.packages.jsx", [
    {
      data: {
        ok: true,
        subscriptions: [{ status: "ACTIVE", name: "pro-plan", test: true }],
      },
    },
  ]);
  for (const text of [
    "Starter",
    "Growth",
    "Premium",
    "$20",
    "$40",
    "$60",
    "100",
    "128",
    "25",
    "Current plan",
    "Test subscription",
  ])
    assert.ok(html.includes(text), text);
  assert.match(html, /shop=example/);
});
test("help center and import initial state render their real recovery and empty guidance", async () => {
  const guide = await renderRoute("app.guide.jsx");
  assert.match(guide, /Search guides and troubleshooting/);
  assert.match(guide, /Continue to Shopify plan approval/);
  assert.match(guide, /id="storefront"/);
  const html = await renderRoute("app.import.jsx", [
    { data: { ok: true, jobs: [] } },
  ]);
  assert.match(html, /No saved imports yet/);
});
test("beginner help explains each screen and labels conceptual diagrams honestly", async () => {
  const guide = await renderRoute("app.guide.jsx");
  assert.equal((guide.match(/src="\/help\/[a-z]+\.svg"/g) || []).length, 7);
  assert.match(guide, /Your first example: care instructions/);
  assert.match(guide, /Plain-language glossary/);
  assert.match(guide, /not a screenshot of the current app/);
  assert.match(guide, /ownerType,ownerId,namespace,key,type,value_json/);
  for (const topic of HELP_TOPICS) {
    assert.ok(topic.where && topic.preview.alt);
    assert.ok(topic.result && topic.sections.length && topic.mistakes.length);
    for (const section of topic.sections)
      for (const row of section.rows) {
        assert.equal(row.length, 3);
        assert.ok(row.every(Boolean));
      }
    assert.match(
      readFileSync(resolve(`public${topic.preview.src}`), "utf8"),
      /<title>.+illustrated walkthrough<\/title>/,
    );
  }
});
test("theme documentation covers every shipped block option and its actual default", () => {
  const directory = resolve("extensions/vsn-storefront/blocks");
  const files = readdirSync(directory).filter((name) =>
    name.endsWith(".liquid"),
  );
  assert.equal(THEME_HELP.length, files.length);
  for (const file of files) {
    const schema = JSON.parse(
      readFileSync(resolve(directory, file), "utf8").match(
        /{% schema %}([\s\S]*?){% endschema %}/,
      )[1],
    );
    const block = THEME_HELP.find(
      (item) => item.id === file.replace(".liquid", ""),
    );
    assert.equal(block.title, schema.name);
    assert.deepEqual(
      block.settings.map((item) => item.id),
      schema.settings.filter((item) => item.id).map((item) => item.id),
    );
    for (const setting of schema.settings.filter((item) => item.id)) {
      const help = block.settings.find((item) => item.id === setting.id);
      assert.equal(help.label, setting.label);
      assert.ok(help.description);
      if (Object.hasOwn(setting, "default"))
        assert.ok(help.details.includes(`Default: ${setting.default}`));
      for (const choice of setting.options || [])
        assert.ok(help.details.includes(choice.label));
    }
  }
});
test("workspace sidebar preserves embedded context without the workspace menu toggle", async () => {
  const html = await renderRoute(
    "../components/Workspace.jsx",
    [],
    "Workspace",
  );
  assert.match(html, /<aside class="vsn-sidebar">/);
  assert.match(html, /aria-label="Collapse navigation"/);
  assert.doesNotMatch(html, /Workspace menu/);
  assert.match(html, /aria-label="Workspace"/);
  const workspaceSource = readFileSync("app/components/Workspace.jsx", "utf8");
  assert.match(workspaceSource, /onNavigate=\{\(\) => setCollapsed\(false\)\}/);
  assert.match(html, /aria-current="page"/);
  assert.equal((html.match(/class="vsn-nav-link/g) || []).length, 6);
  assert.equal((html.match(/shop=example.myshopify.com/g) || []).length, 9);
  assert.ok(html.indexOf("<aside") < html.indexOf('class="vsn-content"'));
  for (const route of [
    "app.metaobjects.jsx",
    "app.import.jsx",
    "app.packages.jsx",
    "app.guide.jsx",
  ])
    assert.match(await renderRoute(route), /<s-page inline-size="large"/);
});
test("permission status is separated into cards with specific page and file actions", async () => {
  const guide = await renderRoute("app.guide.jsx", [
    {
      data: {
        ok: true,
        diagnostics: {
          apiVersion: "2026-07",
          environment: "staging",
          database: "reachable",
          hasActivePlan: true,
          importJobCount: 0,
          features: {
            values: { ready: true, missing: [] },
            metaobjects: { ready: true, missing: [] },
            pageReferences: { ready: false, missing: ["read_content"] },
            fileReferences: { ready: false, missing: ["read_files"] },
          },
        },
      },
    },
  ]);
  for (const text of [
    "Product &amp; collection values",
    "Pages &amp; articles",
    "Files &amp; media",
    "Enable page references",
    "Enable file references",
    "Technical connection details",
  ])
    assert.ok(guide.includes(text), text);
});
test("initial route fetches include visible skeletons and the Pro comparison discloses gated features", async () => {
  for (const name of [
    "app.metaobjects.jsx",
    "app.import.jsx",
    "app.packages.jsx",
    "app.guide.jsx",
  ])
    assert.match(await renderRoute(name), /vsn-skeleton/);
  const html = await renderRoute("app.packages.jsx");
  assert.match(html, /Recommended/);
  assert.match(html, /Compare every plan/);
  assert.match(html, /<strong>Unlimited<\/strong> rows per CSV/);
  assert.match(html, /Public metaobjects · Premium and above/);
  assert.match(html, /Failed-import retry preparation/);
});


test("actual Help screenshots cover every topic and block with valid dated JPEG assets", async () => {
  const html = await renderRoute("app.guide.jsx");
  const screenshots = [...WORKSPACE_SCREENSHOTS];
  for (const topic of HELP_TOPICS) {
    assert.ok(HELP_SCREENSHOTS[topic.id]?.length, topic.id);
    screenshots.push(...HELP_SCREENSHOTS[topic.id]);
  }
  for (const block of THEME_HELP) {
    assert.ok(THEME_SCREENSHOTS[block.id], block.id);
    screenshots.push(THEME_SCREENSHOTS[block.id]);
  }
  for (const screenshot of screenshots) {
    assert.match(html, new RegExp(screenshot.src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const bytes = readFileSync(resolve("public", screenshot.src.slice(1)));
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.ok(screenshot.width > 0 && screenshot.height > 0);
    assert.ok(
      screenshot.version === "1.2.3" || screenshot.version === APP_VERSION,
      `Unknown screenshot capture version: ${screenshot.version}`,
    );
    assert.ok(Number.isFinite(Date.parse(screenshot.capturedAt)));
  }
  assert.match(html, /Actual Staging app/);
  assert.match(html, /Concept diagram/);
  assert.doesNotMatch(await renderRoute("app.packages.jsx"), /✓ Public metaobject publishing/);
});


test("workspace shows only environment in non-production and only version in production", async () => {
  for (const [environment, label] of [["development", "Dev"], ["staging", "Stag"]]) {
    const workspace = await renderRoute("../components/Workspace.jsx", [], "Workspace", {
      environment,
    });
    assert.match(workspace, new RegExp(`class="vsn-environment"[^>]*>${label}</span>`));
    assert.doesNotMatch(workspace, /class="vsn-version"/);
  }

  const liveWorkspace = await renderRoute("../components/Workspace.jsx", [], "Workspace", {
    environment: "production",
  });
  assert.doesNotMatch(liveWorkspace, /class="vsn-environment"/);
  assert.match(liveWorkspace, /aria-label="App version 1\.1\.0">v1\.1\.0<\/span>/);
});

test("Metafields uses Stock Down Sort content width and top-level Shopify approval", async () => {
  const styles = readFileSync("app/styles/workspace.css", "utf8");
  const client = readFileSync("app/billing-client.js", "utf8");
  const packages = readFileSync("app/routes/app.packages.jsx", "utf8");
  const workspace = readFileSync("app/components/Workspace.jsx", "utf8");
  const index = readFileSync("app/routes/app._index.jsx", "utf8");

  assert.ok(styles.includes(".vsn-content main > s-page"));
  assert.ok(styles.includes("inline-size: calc(100% - 18px) !important;"));
  assert.ok(styles.includes("@media (min-width: 901px)"));
  assert.ok(styles.includes(".vsn-environment"));
  assert.match(styles, /\.vsn-workspace-progress \.vsn-loading-state \{[^}]*border-block: none;/s);
  assert.match(styles, /\.vsn-workspace-progress \{[^}]*border-block: none;/s);
  assert.equal(styles.includes("min(6vw, 96px) + 32px"), false);
  assert.deepEqual(
    getWorkspaceContentLayout({ contentLeft: 459, contentWidth: 891, bodyLeft: 476 }),
    { inlineSize: 787, translateX: 35 },
  );
  assert.equal(appEnvironmentTag("development"), "dev");
  assert.equal(appEnvironmentTag("staging"), "stag");
  assert.equal(appEnvironmentTag("production"), "ver");
  assert.equal(appDisplayVersion("development"), APP_VERSION);
  assert.equal(appDisplayVersion("staging"), APP_VERSION);
  assert.equal(appDisplayVersion("production"), "1.1.0");
  const imports = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(imports, /<s-switch\s+label=\{\x60Apply only valid rows/);
  assert.match(imports, /onChange=\{\(event\) => setConfirmed\(event\.currentTarget\.checked\s*\?\s*\{ id: job\.id, inputHash: job\.inputHash \} : null\)\}/);
  assert.doesNotMatch(imports, /<s-checkbox[^>]*Apply only valid rows/);
  assert.match(imports, /importRows \?\? "checking"/);
  assert.doesNotMatch(imports, /importRows \|\| "up to 100"/);
  const appRoute = readFileSync("app/routes/app.jsx", "utf8");
  assert.match(appRoute, /vsn-auth-redirect/);
  assert.match(appRoute, /error\.status >= 300 && error\.status < 400/);
  assert.match(index, /<s-switch\s+label="Pin in Shopify admin"\s+checked=\{pin\}/);
  assert.match(index, /<s-table-header listSlot="primary">Name<\/s-table-header>/);
  assert.match(index, /onChange=\{\(event\) => setPin\(event.currentTarget.checked\)\}/);
  assert.doesNotMatch(index, /<s-checkbox[^>]*label="Pin in Shopify admin"/);
  assert.ok(workspace.includes("getWorkspaceContentLayout"));
  assert.ok(workspace.includes("new ResizeObserver(applyContentGutters)"));
  assert.ok(workspace.includes('Array.from(main.children)'));
  assert.equal(workspace.includes("Workspace menu"), false);
  assert.ok(styles.includes(".vsn-sidebar .vsn-navigation {\n    display: flex;"));
  assert.equal(packages.includes("pageRef"), false);
  assert.equal(packages.includes("vsn-plans-page"), false);
  assert.ok(client.includes('open(confirmationUrl, "_top")'));
  assert.ok(packages.includes("openBillingApproval(response.confirmationUrl, window.open.bind(window))"));
  assert.equal(packages.includes("reserveBillingApproval"), false);
});

test("META-010 successful metaobject mutation returns editor to Draft, never inherits Active", () => {
  const source = readFileSync("app/routes/app.metaobjects.jsx", "utf8");
  const effect = source.match(/useEffect\(\(\) => \{\n    if \(mutation\.state !== "idle" \|\| !mutation\.data\?\.success \|\|[\s\S]*?\n  \}, \[mutation\.state, mutation\.data, mutationAction, selectedType, load, requestPage, url\]\);/)?.[0];
  assert.ok(effect, "Metaobject success effect must remain explicit and guarded");
  const guard = effect.indexOf("handledMutation.current === mutation.data) return;");
  const handled = effect.indexOf("handledMutation.current = mutation.data;");
  assert.ok(guard >= 0 && handled > guard, "Ignore incomplete, failed or already handled mutations");
  for (const reset of [
    'setEditing(null)', 'setValues({})', 'setHandle("")',
    'setStatus("DRAFT")', 'setPublicConfirm(false)',
  ]) assert.ok(effect.indexOf(reset) > handled, reset);
  assert.match(source, /const \[editing, setEditing\] = useState\(null\),/);
  assert.match(source, /\[status, setStatus\] = useState\("DRAFT"\)/);
  assert.doesNotMatch(effect, /setStatus\("ACTIVE"\)/);
});

test("META-010 failed Shopify permission modal refreshes server diagnostics and announces errors", () => {
  const guide = readFileSync(resolve("app/routes/app.guide.jsx"), "utf8");
  const panel = readFileSync(resolve("app/components/ConnectionPanel.jsx"), "utf8");
  const onRequest = guide.slice(guide.indexOf("onRequest={async (feature) => {"), guide.indexOf("onCopy={async"));
  assert.match(onRequest, /result = await requestReferencePermission/);
  assert.match(onRequest, /finally \{[\s\S]*?load\(diagnosticUrl\(location\.search, request\)\)/);
  assert.match(guide, /permissionReadbackNotice\(pending, readback\)/);
  assert.match(panel, /role=\{permissionMessage\.tone === "error" \? "alert" : "status"\}/);
});

test("plan comparison scroll region is keyboard reachable and contains its hidden label", async () => {
  const html = await renderRoute("app.packages.jsx", [
    { data: { ok: true, subscriptions: [{ status: "ACTIVE", name: "growth-plan" }] } },
  ]);
  assert.match(html, /class="vsn-table-wrap" role="region" aria-label="[^"]+" tabindex="0"/);
  assert.match(html, /vsn-visually-hidden"> \(current plan\)/);
  assert.match(readFileSync("app/styles/workspace.css", "utf8"), /\.vsn-table-wrap \{ position: relative; \}/);
});


test("Metaobjects route displays the persisted field label and refreshes after confirmed saves", () => {
  const source = readFileSync(resolve("app/routes/app.metaobjects.jsx"), "utf8");
  assert.ok(source.includes("metaobjectEntryLabel(definition, entry)"));
  assert.ok(source.includes('setDefinitionId(saved.id)'));
  assert.ok(source.includes('saved.type === mutation.data.type'));
  assert.ok(source.includes('requestPage(selectedType)'));
  assert.ok(source.includes('mutationAction === "saveEntry" && mutationNotice'));
});

test("META-011 import UI binds manual and automatic apply to consent and prevents job switches during apply", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /const confirmedInput = importApplyInput\(job, confirmed\)/);
  assert.match(source, /const autoInput = importApplyInput\(job, autoApply\)/);
  assert.match(source, /autoInput && job\.status === "paused"/);
  assert.match(source, /: importApplyInput\(job, autoApply\);\s*if \(!input\) return;/);
  assert.match(source, /if \(submit\(confirmedInput\)\) setAutoApply\(confirmed\)/);
  assert.match(source, /value=\{selected\}\s*disabled=\{busy \|\| Boolean\(autoApply\)\}/);
  assert.match(source, /checked=\{Boolean\(confirmedInput\)\}/);
  assert.match(source, /setConfirmed\(null\);\s*setAutoApply\(null\);\s*setVisibleExport\(null\)/);
  assert.doesNotMatch(source, /setAutoApply\(true\)/);
});


test("META-011 import preview enforces plan bytes for files and pasted CSV", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /fileSelection\.current\.read\(file, maxBytes\)/);
  assert.match(source, /new TextEncoder\(\)\.encode\(csv\)\.byteLength/);
  assert.match(source, /const oversized = csvBytes > maxBytes/);
  assert.match(source, /disabled=\{!csv \|\| oversized \|\| busy \|\| Boolean\(autoApply\)\}/);
  assert.match(source, /if \(!csv \|\| oversized \|\| busy \|\| autoApply\) return;/);
  assert.match(source, /role="alert">\s*\{oversized \|\| fileError === "oversized"/);
});

test("META-011 import download failure opens the matching copy fallback and announces recovery", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /const dispatched = tryDownloadCsv\(filename, source\)/);
  assert.match(source, /if \(!dispatched\) \{\s*if \(kind === "template"\) setShowTemplate\(true\);\s*else setVisibleExport\(kind\)/);
  for (const kind of ["template", "before", "proposed"])
    assert.ok(source.includes('requestDownload("' + kind + '"'));
  assert.match(source, /role="alert">\s*The browser could not start the download/);
});

test("META-011 failed automatic validation exposes explicit guarded resume for the selected job", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /job\.status === "validating" && currentFailure && \(/);
  assert.match(source, /if \(actionBlocked\) return;\s*submit\(\{ action: "validate", id: job\.id, revision: job\.revision \}\)/);
  assert.match(source, /Resume validation/);
});

test("META-011 import list and detail use isolated embedded-context URLs", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /\(params = \{\}\) => importApiUrl\(location\.search, params\)/);
  assert.match(source, /load\(url\(\)\)/);
  assert.match(source, /if \(selected\) loadDetail\(url\(\{ id: selected \}\)\)/);
});

test("META-011 saved import removal sends the reviewed revision and clears selection only after success", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  const api = readFileSync("app/routes/app.api.bulk.jsx", "utf8");
  assert.match(source, /if \(mutation\.data\?\.ok\) \{[\s\S]*?if \(mutation\.data\.removedId\) \{[\s\S]*?mutation\.data\.removedId !== ticket\.id[\s\S]*?setMutationSnapshot\(null\);\s*setSelected\(\(current\) => current === mutation\.data\.removedId \? "" : current\)/);
  const handler = source.slice(source.indexOf('tone="critical"\n              disabled={actionBlocked'));
  assert.match(handler, /action: "remove",\s*id: job\.id,\s*revision: job\.revision,\s*confirm:/);
  assert.doesNotMatch(handler, /setSelected\(""\)/);
  assert.match(api, /const removedId = await removeImportJob\(db, session\.shop, input\);\s*return featureJson\(\{ ok: true, removedId/);
});

test("META-011 automatic import dispatch deduplicates revisions and handles each successful mutation once", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /canAutoSubmitImportChunk\(nextChunk, job, lastChunk\.current, mutationSnapshot\)/);
  assert.match(source, /gate\.current\.reserve\(input, input\.id === job\?\.id \? job : null\)[\s\S]*?if \(!ticket\) return false;[\s\S]*?lastChunk\.current = key;[\s\S]*?mutation\.submit/);
  assert.match(source, /action: "validate", id: job\.id, revision: job\.revision/);
  assert.match(source, /mutation\.state !== "idle" \|\| handledMutation\.current === mutation\.data/);
});

test("META-010 diagnostics hide stale readiness and copy controls during refresh or failed readback", async () => {
  const stale = { ok: true, diagnostics: {
    environment: "staging", hasActivePlan: true,
    features: { fileReferences: { ready: true, missing: [] } },
  } };
  const refreshing = await renderRoute("app.guide.jsx", [{ data: stale, state: "loading" }]);
  assert.match(refreshing, /Checking your connection and permissions/);
  const panel = (html) => {
    const start = html.indexOf('<section id="connection"');
    assert.ok(start >= 0, "Connection panel must be rendered");
    const end = html.indexOf("</section>", start);
    assert.ok(end > start);
    return html.slice(start, end);
  };
  assert.doesNotMatch(panel(refreshing), /Copy support diagnostics|class="vsn-badge ready"/);
  const failed = await renderRoute("app.guide.jsx", [{ data: { ...stale, ok: false, error: "Readback failed" } }]);
  assert.match(failed, /Readback failed/);
  assert.doesNotMatch(panel(failed), /Copy support diagnostics|class="vsn-badge ready"/);
  const verified = await renderRoute("app.guide.jsx", [{ data: stale }]);
  assert.match(panel(verified), /Copy support diagnostics/);
  assert.match(panel(verified), /class="vsn-badge ready"/);
  const guide = readFileSync("app/routes/app.guide.jsx", "utf8");
  assert.match(guide, /if \(permissionInFlight\.current \|\| checking \|\| !info \|\|[\s\S]*?Object\.hasOwn\(REFERENCE_PERMISSIONS, feature\)\) return;/);
  assert.match(guide, /permissionInFlight\.current = true/);
  const dashboard = readFileSync("app/routes/app._index.jsx", "utf8");
  assert.match(dashboard, /Retry connection check/);
  assert.match(dashboard, /hash: "#connection"/);
});

test("META-011 import workspace uses full review pagination and lease-aware recovery controls", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  const review = readFileSync("app/components/ImportReview.jsx", "utf8");
  assert.match(source, /<ImportReview key=\{job\.id\} job=\{job\}/);
  assert.doesNotMatch(source, /ROW_PREVIEW_LIMIT/);
  assert.match(source, /const actionBlocked = busy \|\| !jobCurrent \|\| leaseActive/);
  assert.match(source, /Stop after current chunk/);
  assert.match(source, /Resume confirmed import/);
  assert.match(review, /Previous rows/);
  assert.match(review, /Next rows/);
  assert.match(review, /Review rows by result/);
  assert.match(review, /<progress aria-label=/);
  assert.match(review, /aria-label="Import preview rows"[\s\S]*?tabIndex=\{0\}/);
});

test("META-007 workspace binds rows and navigation to the current requested page, and freezes editor before async preparation", () => {
  const source = readFileSync("app/routes/app.metaobjects.jsx", "utf8");
  assert.match(source, /entries\.state === "idle" &&\s*metaobjectPageMatches\(selectedPage, entries\.data\)/);
  assert.match(source, /const selectedEntries = pageReady \? entries\.data\.nodes : \[\]/);
  assert.match(source, /Previous entries/);
  assert.match(source, /Retry page/);
  assert.match(source, /aria-label="Metaobject entries"[\s\S]*?tabIndex=\{0\}/);
  assert.match(source, /const busy = preparing \|\| mutation\.state !== "idle"/);
  assert.match(source, /await submissionGate\.current\.run\([\s\S]*?await metaobjectEntryFingerprint\(snapshot\)/);
  assert.match(source, /disabled=\{entryLocked\}/);
  assert.match(source, /disabled=\{definitionLocked\}/);
  assert.match(source, /Object\.hasOwn\(values, field\.key\)/);
});

test("META-011 import continuation reconciles compact results and does not replay an ambiguous mutation", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /reconcileImportResult\(ticket\.snapshot, mutation\.data\.job, ticket\.action\)/);
  assert.match(source, /transfer: "result-patch-v1"/);
  assert.match(source, /if \(!updated\) \{[\s\S]*?setAutoApply\(null\);[\s\S]*?setRecoveryRequired\(Boolean\(ticket\.id\)\);[\s\S]*?loadDetail\(url\(\{ id: ticket\.id \}\)\)/);
  assert.match(source, /!recoveryRequired && handledMutation\.current === mutation\.data/);
  assert.match(source, /latestImportSnapshot\(selected, detail\.data, mutationSnapshot\)/);
});

test("META-010 verified connection exposes guided setup without claiming manual work is complete", async () => {
  const html = await renderRoute("app.guide.jsx", [{ data: { ok: true, diagnostics: {
    environment: "staging", database: "reachable", hasActivePlan: true,
    features: { values: { ready: true, missing: [] }, metaobjects: { ready: true, missing: [] } },
  } } }]);
  assert.match(html, /2 of 2 connection prerequisites verified/);
  assert.match(html, /Verify manually/);
  assert.match(html, /href="\/app\?shop=example.myshopify.com&amp;host=embedded#definition-editor"/);
  assert.match(html, /Theme setup guide/);
  const api = readFileSync("app/routes/app.api.diagnostics.jsx", "utf8");
  assert.match(api, /const identity = check === null \? \{\} : \{ check \}/);
  assert.match(api, /\.\.\.identity,\s*diagnostics:/);
  assert.match(api, /\.\.\.\(await response\.json\(\)\), \.\.\.identity/);
});

test("META-011 import workspace keeps review mounted while busy and scopes errors to the selected job", () => {
  const source = readFileSync("app/routes/app.import.jsx", "utf8");
  assert.match(source, /const currentFailure = importFailureForJob\(failure, job\)/);
  assert.match(source, /!busy && detail\.state === "idle" && !currentFailure/);
  assert.match(source, /<ImportReview key=\{job\.id\} job=\{job\} updating=\{busy \|\| !jobCurrent\}/);
  assert.match(source, /if \(busy \|\| autoApply \|\| gate\.current\.pending\) return;/);
  assert.match(source, /gate\.current\.release\(ticket\)/);
  assert.doesNotMatch(source, /\[list, detail, mutation\]\.map/);
});
