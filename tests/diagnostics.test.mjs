import test from "node:test";
import assert from "node:assert/strict";
import { featureDiagnostics } from "../app/diagnostics.server.js";
import { requestReferencePermission } from "../app/permission-client.js";
import { diagnosticUrl, diagnosticReadback, permissionReadbackNotice, onboardingSteps } from "../app/connection-workspace.js";
test("diagnostics separate granted permissions from paid entitlement and optional scope gaps", async () => {
  const admin = {
    graphql: async () => ({
      json: async () => ({
        data: {
          currentAppInstallation: {
            accessScopes: [
              { handle: "write_products" },
              { handle: "write_metaobjects" },
              { handle: "write_metaobject_definitions" },
            ],
          },
          shop: { primaryDomain: { url: "https://example.com" } },
        },
      }),
    }),
  };
  const result = await featureDiagnostics(admin, false, {
    database: "reachable",
    environment: "staging",
  });
  assert.deepEqual(result.features.values.missing, []);
  assert.deepEqual(result.features.metaobjects.missing, []);
  assert.equal(result.features.metaobjects.ready, false);
  assert.deepEqual(result.features.fileReferences.missing, ["read_files"]);
  assert.equal(result.steps.find((s) => s.id === "theme").done, false);
  assert.doesNotMatch(
    JSON.stringify(result),
    /accessToken|DATABASE_URL|secret/i,
  );
});

test("optional reference requests ask only for the selected configured read scope", async () => {
  const requested = [];
  const granted = ["write_products"];
  const shopify = {
    scopes: {
      query: async () => ({
        granted: [...granted],
        optional: ["read_content", "read_files"],
      }),
      request: async (scopes) => {
        requested.push(scopes);
        granted.push(...scopes);
        return { result: "granted-all" };
      },
    },
  };
  assert.equal(
    await requestReferencePermission(shopify, "pageReferences"),
    "granted",
  );
  assert.equal(
    await requestReferencePermission(shopify, "fileReferences"),
    "granted",
  );
  assert.deepEqual(requested, [["read_content"], ["read_files"]]);
});
test("declined, unconfigured, unsupported and already-granted scopes never become false readiness", async () => {
  let calls = 0;
  const shopify = {
    scopes: {
      query: async () => ({
        granted: ["read_content"],
        optional: ["read_files"],
      }),
      request: async () => {
        calls++;
        return { result: "declined-all" };
      },
    },
  };
  assert.equal(
    await requestReferencePermission(shopify, "pageReferences"),
    "already-granted",
  );
  assert.equal(calls, 0);
  assert.equal(
    await requestReferencePermission(shopify, "fileReferences"),
    "declined",
  );
  assert.equal(calls, 1);
  await assert.rejects(
    requestReferencePermission(shopify, "customers"),
    /supported reference/,
  );
  await assert.rejects(
    requestReferencePermission({}, "fileReferences"),
    /inside Shopify Admin/,
  );
  shopify.scopes.query = async () => ({ granted: [], optional: [] });
  await assert.rejects(
    requestReferencePermission(shopify, "fileReferences"),
    /not available/,
  );
  assert.equal(calls, 1);
});
test("verified granted page and file scopes make their pickers ready under an ACTIVE plan", async () => {
  const admin = {
    graphql: async () =>
      Response.json({
        data: {
          currentAppInstallation: {
            accessScopes: [
              { handle: "read_content" },
              { handle: "read_files" },
            ],
          },
          shop: {},
        },
      }),
  };
  const result = await featureDiagnostics(admin, true);
  assert.equal(result.features.pageReferences.ready, true);
  assert.equal(result.features.fileReferences.ready, true);
});

test("META-010 successful scope modal never claims permission until provider readback confirms", async () => {
  let reads = 0;
  let prompts = 0;
  const shopify = {
    scopes: {
      query: async () => {
        reads++;
        return {
          granted: reads >= 3 ? ["read_files"] : [],
          optional: ["read_files"],
        };
      },
      request: async (scopes) => {
        assert.deepEqual(scopes, ["read_files"]);
        prompts++;
        return { result: "granted-all" };
      },
    },
  };
  assert.equal(await requestReferencePermission(shopify, "fileReferences"), "granted");
  assert.equal(prompts, 1);
  assert.equal(reads, 3);
});

test("META-010 modal granted-all without installed scope readback fails closed", async () => {
  let requests = 0;
  let reads = 0;
  const shopify = {
    scopes: {
      query: async () => {
        reads++;
        return { granted: [], optional: ["read_files"] };
      },
      request: async () => {
        requests++;
        return { result: "granted-all" };
      },
    },
  };
  await assert.rejects(
    requestReferencePermission(shopify, "fileReferences"),
    /permission is not active yet/,
  );
  assert.equal(requests, 1, "Never prompt for scope twice");
  assert.equal(reads, 4, "One preflight + three verification reads");
});

test("META-010 permission request unconfirmed response never becomes granted", async () => {
  const shopify = {
    scopes: {
      query: async () => ({ granted: [], optional: ["read_content"] }),
      request: async () => ({}),
    },
  };
  await assert.rejects(
    requestReferencePermission(shopify, "pageReferences"),
    /did not confirm permission/,
  );
});

test("META-010 unavailable or malformed Shopify installation scopes never appear as missing permissions", async () => {
  for (const scopes of [undefined, null, {}, [null], [{ handle: null }], [{ handle: 8 }], [{ handle: "" }], [{ handle: " read_files" }], [{ handle: "read files" }], [{ handle: "READ_FILES" }]]) {
    const admin = {
      graphql: async () => Response.json({
        data: {
          currentAppInstallation: scopes === undefined
            ? null : { accessScopes: scopes },
          shop: {},
        },
      }),
    };
    await assert.rejects(
      featureDiagnostics(admin, true),
      /did not confirm the installed app permissions/,
    );
  }
});

test("META-010 confirmed empty Shopify scope list differs from unreadable installation", async () => {
  const admin = {
    graphql: async () => Response.json({
      data: {
        currentAppInstallation: { accessScopes: [] },
        shop: { primaryDomain: { url: "https://example.test" } },
      },
    }),
  };
  const result = await featureDiagnostics(admin, true);
  assert.deepEqual(result.grantedScopes, []);
  assert.deepEqual(result.features.fileReferences.missing, ["read_files"]);
  assert.equal(result.features.fileReferences.ready, false);
  assert.equal(result.storefrontUrl, "https://example.test");
});


test("META-010 malformed scope lists and inherited feature keys cannot prompt or claim readiness", async () => {
  let prompts = 0;
  const shopify = { scopes: {
    query: async () => ({ granted: "read_files", optional: ["read_files"] }),
    request: async () => { prompts++; return { result: "granted-all" }; },
  } };
  for (const feature of ["constructor", "__proto__", "toString", null]) {
    await assert.rejects(requestReferencePermission(shopify, feature), /supported reference permission/);
  }
  for (const detail of [
    null, {}, { granted: "read_files", optional: ["read_files"] },
    { granted: [null], optional: ["read_files"] },
    { granted: [], optional: "read_files" },
    { granted: [], optional: [8] },
  ]) {
    shopify.scopes.query = async () => detail;
    await assert.rejects(requestReferencePermission(shopify, "fileReferences"), /did not confirm installed permissions/);
  }
  assert.equal(prompts, 0);
});

test("META-010 implied read permissions match server diagnostics without unnecessary prompts", async () => {
  const shopify = { scopes: {
    query: async () => ({ granted: ["write_files", "write_content"], optional: [] }),
    request: async () => assert.fail("Do not prompt for an implied read permission"),
  } };
  assert.equal(await requestReferencePermission(shopify, "fileReferences"), "already-granted");
  assert.equal(await requestReferencePermission(shopify, "pageReferences"), "already-granted");
});

test("META-010 malformed post-approval scope readback cannot claim permission", async () => {
  let reads = 0;
  let prompts = 0;
  const shopify = { scopes: {
    query: async () => ++reads === 1
      ? { granted: [], optional: ["read_files"] }
      : { granted: "read_files" },
    request: async () => { prompts++; return { result: "granted-all" }; },
  } };
  await assert.rejects(requestReferencePermission(shopify, "fileReferences"), /did not confirm installed permissions/);
  assert.equal(prompts, 1);
  assert.equal(reads, 2);
});

test("META-010 diagnostics deduplicate provider scopes and reject non-callable App Bridge APIs", async () => {
  const admin = { graphql: async () => Response.json({ data: {
    currentAppInstallation: { accessScopes: [{ handle: "read_files" }, { handle: "read_files" }, { handle: "write_content" }] },
  } }) };
  const result = await featureDiagnostics(admin, true);
  assert.deepEqual(result.grantedScopes, ["read_files", "write_content"]);
  assert.equal(result.features.fileReferences.ready, true);
  assert.equal(result.features.pageReferences.ready, true);
  for (const scopes of [{ query: true, request: () => {} }, { query: () => {}, request: {} }])
    await assert.rejects(requestReferencePermission({ scopes }, "fileReferences"), /inside Shopify Admin/);
});

test("META-010 permission outcome is derived from exact server readback, not modal success", () => {
  const pending = { feature: "fileReferences", label: "Files & media", result: "granted", check: "2" };
  const response = (check, missing, ready) => ({ ok: true, check, diagnostics: { features: { fileReferences: { missing, ready } } } });
  assert.equal(diagnosticReadback(response("1", [], true), "2"), null);
  assert.equal(diagnosticReadback(response("2", [], true), "2").check, "2");
  assert.equal(permissionReadbackNotice(pending, response("2", ["read_files"], false)).tone, "warning");
  assert.equal(permissionReadbackNotice(pending, response("2", [], false)).tone, "warning");
  assert.equal(permissionReadbackNotice(pending, response("2", [], true)).tone, "success");
  assert.equal(permissionReadbackNotice(pending, { ok: false, check: "2" }).tone, "error");
  assert.equal(permissionReadbackNotice({ ...pending, result: "declined" }, response("2", ["read_files"], false)).tone, "warning");
  assert.equal(permissionReadbackNotice({ ...pending, result: "error" }, response("2", [], true)).tone, "success");
  assert.equal(permissionReadbackNotice(pending, { ok: true, diagnostics: {} }).tone, "error");
  const url = new URL(diagnosticUrl("?shop=test.myshopify.com&host=abc&check=old", "2"), "https://app.invalid");
  assert.equal(url.searchParams.get("shop"), "test.myshopify.com");
  assert.equal(url.searchParams.get("host"), "abc");
  assert.equal(url.searchParams.get("check"), "2");
});

test("META-010 onboarding distinguishes verified prerequisites from manual content/theme checks", () => {
  const info = { hasActivePlan: true, features: { values: { missing: [] }, metaobjects: { missing: [] } } };
  const steps = onboardingSteps(info);
  assert.deepEqual(steps.map(s => s.status), ["verified", "verified", "manual", "manual", "manual", "manual"]);
  assert.deepEqual(onboardingSteps({ ...info, hasActivePlan: false }).map(s => s.status), ["action", "verified", "waiting", "waiting", "waiting", "waiting"]);
  assert.deepEqual(onboardingSteps({ hasActivePlan: true, features: {} }).map(s => s.status), ["verified", "action", "waiting", "waiting", "waiting", "waiting"]);
  assert.equal(steps.find(s => s.id === "value").hash, "#value-editor");
  assert.equal(steps.find(s => s.id === "plan").path, "/app/packages");
});
