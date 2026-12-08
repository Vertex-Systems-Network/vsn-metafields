import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import {
  PLANS,
  PRO_PLAN,
  PLAN_BY_ID,
  planFromSubscriptions,
} from "../app/billing-config.js";
import {
  getPlanEntitlement,
  assertPlanCount,
  assertListValue,
  assertPlanFeature,
} from "../app/plan-limits.server.js";
import {
  featureJson,
  featureError,
  boundedJson,
} from "../app/feature-request.server.js";
import { previewImport, runImportChunk } from "../app/bulk-values.server.js";
import { exportValueCsv } from "../app/bulk-csv.js";
import { createHash } from "node:crypto";
import { REFERENCE_TYPES } from "../app/value-types.js";

const adminFor = (subscriptions) => ({
  graphql: async () =>
    Response.json({
      data: { currentAppInstallation: { activeSubscriptions: subscriptions } },
    }),
});
const starter = PLAN_BY_ID["starter-plan"];
test("tiers strictly increase capacity while preserving the current Pro contract", () => {
  assert.deepEqual(PRO_PLAN, {
    id: "pro-plan",
    name: "pro-plan",
    amount: 60,
    currencyCode: "USD",
    interval: "EVERY_30_DAYS",
    trialDays: 5,
  });
  assert.deepEqual(PLANS.map((p) => p.id), [
    "lite-plan", "starter-plan", "growth-plan", "pro-plan",
    "business-plan", "advanced-plan", "enterprise-plan", "unlimited-plan",
  ]);
  for (let i = 1; i < PLANS.length; i++) {
    assert.ok(PLANS[i - 1].amount < PLANS[i].amount);
    assert.ok(PLANS[i - 1].limits.importRows < PLANS[i].limits.importRows);
    for (const key of Object.keys(PLANS[0].limits))
      assert.ok(PLANS[i - 1].limits[key] <= PLANS[i].limits[key]);
  }
  assert.deepEqual(PLAN_BY_ID["pro-plan"].limits, {
    importRows: 100,
    listItems: 128,
    metaobjectFields: 25,
  });
  assert.equal(PLAN_BY_ID["pro-plan"].amount, 60);
  assert.equal(PLANS.at(-1).unlimited, true);
});
test("entitlements use actual ACTIVE Shopify names; cancelled tiers cannot increase limits", async () => {
  for (const plan of PLANS)
    assert.equal(
      (
        await getPlanEntitlement(
          adminFor([{ name: plan.name, status: "ACTIVE", test: true }]),
        )
      ).id,
      plan.id,
    );
  assert.equal(
    planFromSubscriptions([
      { name: "pro-plan", status: "CANCELLED" },
      { name: starter.name, status: "ACTIVE" },
    ]).id,
    starter.id,
  );
  assert.equal(
    planFromSubscriptions([{ name: "older-provider-plan", status: "ACTIVE" }])
      .id,
    "pro-plan",
  );
  assert.equal(
    planFromSubscriptions([{ name: "pro-plan", status: "PENDING" }]),
    null,
  );
  await assert.rejects(getPlanEntitlement(adminFor([])), /active plan/);
  for (const payload of [
    { errors: [{ message: "no" }] },
    { data: {} },
    { data: { currentAppInstallation: { activeSubscriptions: {} } } },
  ]) {
    await assert.rejects(
      getPlanEntitlement({ graphql: async () => Response.json(payload) }),
      /Could not verify/,
    );
  }
});
test("limits accept the boundary and deny overflow with an actionable 403", () => {
  for (const plan of PLANS)
    for (const [key, count] of Object.entries(plan.limits)) {
      assert.doesNotThrow(() => assertPlanCount(plan, key, count, "items"));
      assert.throws(
        () => assertPlanCount(plan, key, count + 1, "items"),
        (error) => error.code === "plan_limit" && error.status === 403,
      );
    }
  assert.doesNotThrow(() => assertListValue(starter, "boolean", "false"));
  assert.doesNotThrow(() =>
    assertListValue(
      starter,
      "list.single_line_text_field",
      JSON.stringify(Array(starter.limits.listItems).fill("a")),
    ),
  );
  assert.throws(
    () =>
      assertListValue(
        starter,
        "list.single_line_text_field",
        JSON.stringify(Array(starter.limits.listItems + 1).fill("a")),
      ),
    /8 items/,
  );
  assert.throws(
    () => assertListValue(starter, "list.single_line_text_field", "{}"),
    /JSON list/,
  );
});

function serverRoute(file, deps) {
  const code = transformSync(
    readFileSync(new URL(`../app/routes/${file}`, import.meta.url), "utf8"),
    { format: "cjs", loader: "jsx" },
  ).code;
  const module = { exports: {} };
  new Function("require", "module", "exports", code)(
    (id) => {
      if (id === "../metaobject-entry-lock.server" && !(id in deps))
        return { withMetaobjectEntryLock: async (_, __, mutate) => mutate() };
      if (id === "../metaobject-entry-fingerprint" && !(id in deps))
        return {
          assertExpectedEntryFingerprint(value) {
            if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
              throw new RangeError("Reload the selected entry before editing.");
          },
        };
      if (!(id in deps)) throw new Error(`Unmocked dependency: ${id}`);
      return deps[id];
    },
    module,
    module.exports,
  );
  return module.exports;
}
const jsonRequest = (body) =>
  new Request("https://staging.invalid/app/api/metaobjects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const helpers = { featureJson, featureError, boundedJson };
const limits = {
  getPlanEntitlement,
  assertPlanCount,
  assertListValue,
  assertPlanFeature,
};
test("actual metaobject route rejects over-limit definitions before any Shopify mutation", async () => {
  let writes = 0;
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": {
      authenticate: {
        admin: async () => ({
          admin: adminFor([{ name: starter.name, status: "ACTIVE" }]),
        }),
      },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {
      graph: async () => ({
        metafieldDefinitionTypes: [{ name: "single_line_text_field" }],
      }),
    },
    "../metaobjects.server": {
      createMetaobjectDefinition: async () => {
        writes++;
        return { id: "saved" };
      },
    },
    "../feature-request.server": helpers,
  });
  const denied = await route.action({
    request: jsonRequest({
      action: "createDefinition",
      fields: Array(starter.limits.metaobjectFields + 1).fill({}),
    }),
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "plan_limit");
  assert.equal(writes, 0);
  assert.equal(
    (
      await route.action({
        request: jsonRequest({
          action: "createDefinition",
          fields: Array(starter.limits.metaobjectFields).fill({}),
        }),
      })
    ).status,
    200,
  );
  assert.equal(writes, 1);
});
test("metadata editing and removal of existing larger definitions are preserved after downgrade", async () => {
  let edits = 0;
  const definition = {
    id: "gid://shopify/MetaobjectDefinition/1",
    type: "guide",
    editable: true,
    fieldDefinitions: Array(25).fill({
      key: "title",
      type: { name: "single_line_text_field" },
    }),
  };
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": {
      authenticate: {
        admin: async () => ({
          admin: adminFor([{ name: starter.name, status: "ACTIVE" }]),
        }),
      },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {},
    "../metaobjects.server": {
      listMetaobjectDefinitions: async () => [definition],
      updateMetaobjectDefinition: async () => {
        edits++;
      },
      removeEmptyMetaobjectDefinition: async () => {
        edits++;
      },
    },
    "../feature-request.server": helpers,
  });
  for (const action of ["updateDefinition", "deleteDefinition"]) {
    assert.equal(
      (
        await route.action({
          request: jsonRequest({
            action,
            definitionId: definition.id,
            type: definition.type,
          }),
        })
      ).status,
      200,
    );
  }
  assert.equal(edits, 2);
});
test("actual value-save route denies an oversized list without writing or verifying references", async () => {
  let writes = 0;
  const definition = { type: "list.single_line_text_field" };
  const route = serverRoute("app.api.values.jsx", {
    "../shopify.server": {
      authenticate: {
        admin: async () => ({
          admin: adminFor([{ name: starter.name, status: "ACTIVE" }]),
        }),
      },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {},
    "../value-types": {},
    "../metafield-values.server": {
      findValueDefinition: async () => definition,
      readResourceValue: async () => null,
      validateValueInput: (_, __, ___, value) => value,
      verifyReferences: async () => {
        writes++;
      },
      mutateValue: async () => {
        writes++;
      },
    },
  });
  const body = new FormData();
  for (const [key, value] of Object.entries({
    actionType: "set",
    ownerType: "PRODUCT",
    ownerId: "gid://shopify/Product/1",
    namespace: "custom",
    key: "details",
    compareDigest: "",
    value: JSON.stringify(Array(17).fill("x")),
  }))
    body.set(key, value);
  const response = await route.action({
    request: new Request("https://staging.invalid/app/api/values", {
      method: "POST",
      body,
    }),
  });
  assert.equal(response.status, 403);
  assert.equal(writes, 0);
});
test("oversized preview and post-downgrade apply stop before DB claims or Shopify writes", async () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    ownerType: "PRODUCT",
    ownerId: `gid://shopify/Product/${i + 1}`,
    namespace: "custom",
    key: "care",
    type: "single_line_text_field",
    value: "x",
    valid: true,
  }));
  await assert.rejects(
    previewImport({}, {}, "s.myshopify.com", exportValueCsv(rows), starter),
    /5 rows/,
  );
  const rowsJson = JSON.stringify(rows);
  const job = {
    id: "job",
    rowsJson,
    resultsJson: "[]",
    cursor: 0,
    status: "preview",
    revision: 1,
    inputHash: createHash("sha256").update(rowsJson).digest("hex"),
  };
  const db = { metafieldJob: { findFirst: async () => job } };
  await assert.rejects(
    runImportChunk({}, db, "s.myshopify.com", { id: "job" }, starter),
    /5 rows/,
  );
});

test("META-007 authenticated route preserves raw omitted keys and ignores forged shop/plan", async () => {
  const SHOP = "staging-oath3rth.myshopify.com";
  const definition = {
    id: "gid://shopify/MetaobjectDefinition/7",
    type: "vsn_qa_20261004",
    editable: true,
    access: { storefront: "NONE" },
    capabilities: { publishable: { enabled: true } },
    fieldDefinitions: [
      { key: "title", required: true, type: { name: "single_line_text_field" } },
      { key: "optional_qa_note", required: false, type: { name: "single_line_text_field" } },
    ],
  };
  const entryId = "gid://shopify/Metaobject/17";
  const digest = "a".repeat(64);
  const locks = [];
  const mutations = [];
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": {
      authenticate: {
        admin: async () => ({
          admin: adminFor([{ name: "growth-plan", status: "ACTIVE" }]),
          session: { shop: SHOP },
        }),
      },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {},
    "../metaobjects.server": {
      listMetaobjectDefinitions: async () => [definition],
      saveMetaobjectEntry: async (_, __, input) => {
        mutations.push(input);
        return { id: entryId };
      },
      removeMetaobjectEntry: async (_, __, input) => {
        mutations.push(input);
      },
    },
    "../metaobject-entry-lock.server": {
      withMetaobjectEntryLock: async (shop, id, write) => {
        locks.push({ shop, id });
        return write();
      },
    },
    "../feature-request.server": helpers,
  });
  const body = {
    action: "saveEntry",
    definitionId: definition.id,
    type: definition.type,
    id: entryId,
    handle: "test",
    updatedAt: "2026-10-17T14:22:00Z",
    expectedDigest: digest,
    values: { title: "Edited title only" },
    status: "DRAFT",
    shop: "forged-store.myshopify.com",
    plan: "pro-plan",
  };
  const response = await route.action({ request: jsonRequest(body) });
  assert.equal(response.status, 200);
  assert.deepEqual(mutations[0].values, { title: "Edited title only" });
  assert.equal(
    Object.hasOwn(mutations[0].values, "optional_qa_note"), false,
    "Unchanged sibling field must remain omitted in the routed payload",
  );
  assert.deepEqual(locks[0], { shop: SHOP, id: entryId });
  assert.equal(mutations.length, 1);

  const noDigest = await route.action({
    request: jsonRequest({ ...body, expectedDigest: undefined }),
  });
  assert.equal(noDigest.status, 400);
  assert.match((await noDigest.json()).error, /Reload the selected entry/);
  assert.equal(mutations.length, 1, "Malformed snapshot cannot write");

  // Never promote a client-supplied plan claim to the authenticated app's
  // subscription. The provider still reports Growth for this shop.
  definition.access.storefront = "PUBLIC_READ";
  const forgedPro = await route.action({
    request: jsonRequest({
      ...body,
      status: "ACTIVE",
      confirmPublic: "PUBLISH:" + definition.type + ":" + body.handle,
    }),
  });
  assert.equal(forgedPro.status, 403);
  assert.equal((await forgedPro.json()).code, "plan_limit");
  assert.equal(mutations.length, 1, "Client Pro claim cannot publish");

  const deleteResponse = await route.action({
    request: jsonRequest({
      ...body, action: "deleteEntry",
      confirm: "DELETE_ENTRY:" + entryId + ":test",
    }),
  });
  assert.equal(deleteResponse.status, 200);
  assert.deepEqual(locks[1], { shop: SHOP, id: entryId });
  assert.equal(mutations.length, 2);
});

test("public metaobject writes require provider-verified Pro; drafts, metadata and removal remain usable", async () => {
  let writes = 0;
  let planName = "growth-plan";
  const definition = {
    id: "definition",
    type: "guide",
    editable: true,
    access: { storefront: "PUBLIC_READ" },
    capabilities: { publishable: { enabled: true } },
    fieldDefinitions: [],
  };
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": {
      authenticate: {
        admin: async () => ({
          admin: adminFor([{ name: planName, status: "ACTIVE" }]),
          session: { shop: "staging-oath3rth.myshopify.com" },
        }),
      },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {
      graph: async () => ({ metafieldDefinitionTypes: [] }),
    },
    "../metaobjects.server": {
      listMetaobjectDefinitions: async () => [definition],
      saveMetaobjectEntry: async () => {
        writes++;
      },
      createMetaobjectDefinition: async () => {
        writes++;
      },
      updateMetaobjectDefinition: async () => {
        writes++;
      },
      removeMetaobjectEntry: async () => {
        writes++;
      },
    },
    "../feature-request.server": helpers,
  });
  const entry = {
    action: "saveEntry",
    definitionId: "definition",
    type: "guide",
    status: "ACTIVE",
    values: {},
    id: "gid://shopify/Metaobject/1",
    plan: "pro-plan",
    expectedDigest: "a".repeat(64),
  };
  assert.equal(
    (await route.action({ request: jsonRequest(entry) })).status,
    403,
  );
  assert.equal(
    (
      await route.action({
        request: jsonRequest({
          action: "createDefinition",
          storefront: "PUBLIC_READ",
          fields: [{}],
        }),
      })
    ).status,
    403,
  );
  assert.equal(writes, 0);
  for (const action of ["updateDefinition", "deleteEntry"])
    assert.equal(
      (await route.action({ request: jsonRequest({ ...entry, action }) }))
        .status,
      200,
    );
  assert.equal(
    (
      await route.action({
        request: jsonRequest({ ...entry, status: "DRAFT" }),
      })
    ).status,
    200,
  );
  definition.capabilities.publishable.enabled = false;
  assert.equal(
    (
      await route.action({
        request: jsonRequest({ ...entry, status: "DRAFT" }),
      })
    ).status,
    403,
  );
  definition.capabilities.publishable.enabled = true;
  planName = "pro-plan";
  assert.equal(
    (await route.action({ request: jsonRequest(entry) })).status,
    200,
  );
  assert.equal(writes, 4);
});
test("failed-import retry denies lower tiers before touching saved jobs and ignores a client Pro claim", async () => {
  let databaseReads = 0;
  const route = serverRoute("app.api.bulk.jsx", {
    "../shopify.server": {
      authenticate: {
        admin: async () => ({
          admin: adminFor([{ name: "growth-plan", status: "ACTIVE" }]),
          session: { shop: "s.myshopify.com" },
        }),
      },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../db.server": {
      createPrismaClient: () => ({ $disconnect: async () => {} }),
    },
    "../bulk-values.server": {
      readJob: async () => {
        databaseReads++;
      },
    },
    "../bulk-csv": { CSV_MAX_BYTES: 5000000 },
    "../feature-request.server": helpers,
  });
  const response = await route.action({
    request: jsonRequest({ action: "retry", id: "job", plan: "pro-plan" }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "plan_limit");
  assert.equal(databaseReads, 0);
});


test("resource and reference searches preserve Shopify syntax as bounded GraphQL variables", async () => {
  for (const file of ["app.api.values.jsx", "app.api.references.jsx"]) {
    const queries = [];
    const route = serverRoute(file, {
      "../shopify.server": { authenticate: { admin: async () => ({ admin: {} }) } },
      "../active-plan.server": { hasActivePlan: async () => true },
      "../definitions.server": { graph: async (_, operation, variables) => {
        assert.match(operation, /query:\$query/);
        queries.push(variables.query);
        return { products: { nodes: [{ id: "gid://shopify/Product/1", title: "The Complete Snowboard" }] } };
      } },
      "../metafield-values.server": { OWNER_GIDS: { PRODUCT: "Product" } },
      "../value-types": {},
      "../plan-limits.server": {},
      "../feature-request.server": helpers,
    });
    const requestFor = (search) => new Request("https://staging.invalid/app/api/search?" + new URLSearchParams({
      mode: "resources", ownerType: "PRODUCT", type: "product_reference", search,
    }));
    for (const [input, expected] of [
      ["snowboard", "snowboard"],
      [' title:"Cotton Shirt" OR title:Snow* ', 'title:"Cotton Shirt" OR title:Snow*'],
      ["عنوان*", "عنوان*"],
      ["  ", null],
    ]) {
      const response = await route.loader({ request: requestFor(input) });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).ok, true);
      assert.equal(queries.at(-1), expected);
    }
    const count = queries.length;
    const denied = await route.loader({ request: requestFor("x".repeat(121)) });
    assert.equal(denied.status, 400);
    assert.match((await denied.json()).error, /120 characters/);
    assert.equal(queries.length, count);
  }
});

test("actual value route labels lookup, validation and conflict errors with the selected field", async () => {
  const identity = {
    ownerType: "PRODUCT",
    ownerId: "gid://shopify/Product/1",
    namespace: "qa",
    key: "care",
  };
  let existing = null,
    writes = 0;
  const route = serverRoute("app.api.values.jsx", {
    "../shopify.server": {
      authenticate: { admin: async () => ({ admin: {} }) },
    },
    "../active-plan.server": { hasActivePlan: async () => true },
    "../plan-limits.server": { getPlanEntitlement: async () => PRO_PLAN },
    "../definitions.server": {},
    "../value-types": {},
    "../metafield-values.server": {
      findValueDefinition: async () => ({ type: "single_line_text_field" }),
      readResourceValue: async () => existing,
      validateValueInput: () => {
        throw new RangeError("Text violates min length 3.");
      },
      mutateValue: async () => {
        writes++;
      },
    },
  });
  for (const [saved, status, message] of [
    [null, 400, /min length 3/],
    [{ compareDigest: "newer" }, 409, /changed since you loaded/],
  ]) {
    existing = saved;
    const body = new FormData();
    for (const [key, value] of Object.entries({
      ...identity,
      actionType: "set",
      compareDigest: "",
      value: "ab",
    }))
      body.set(key, value);
    const response = await route.action({
      request: new Request("https://staging.invalid/app/api/values", {
        method: "POST",
        body,
      }),
    });
    assert.equal(response.status, status);
    const payload = await response.json();
    for (const [key, value] of Object.entries(identity))
      assert.equal(payload[key], value);
    assert.match(payload.error, message);
  }
  const loaderRoute = serverRoute("app.api.values.jsx", {
    "../shopify.server": {
      authenticate: { admin: async () => ({ admin: {} }) },
    },
    "../active-plan.server": { hasActivePlan: async () => true },
    "../plan-limits.server": {},
    "../definitions.server": {},
    "../value-types": {},
    "../metafield-values.server": {
      findValueDefinition: async () => {
        throw new RangeError("Definition not found.");
      },
    },
  });
  const result = await loaderRoute.loader({
    request: new Request(
      "https://staging.invalid/app/api/values?" + new URLSearchParams(identity),
    ),
  });
  assert.equal(result.status, 400);
  const error = await result.json();
  for (const [key, value] of Object.entries(identity))
    assert.equal(error[key], value);
  assert.equal(writes, 0);
});

test("actual file picker excludes IDs rejected by the file-reference codec", async () => {
  const ids = ["MediaImage", "GenericFile", "Video", "ExternalVideo", "Product"].map((owner, i) => `gid://shopify/${owner}/${i + 1}`);
  const route = serverRoute("app.api.references.jsx", {
    "../shopify.server": { authenticate: { admin: async () => ({ admin: {} }) } },
    "../active-plan.server": { hasActivePlan: async () => true },
    "../definitions.server": { graph: async () => ({files: {nodes: ids.map(id => ({id, alt: id}))}}) },
    "../feature-request.server": helpers,
    "../value-types": {REFERENCE_TYPES},
  });
  const response = await route.loader({ request: new Request("https://staging.invalid/app/api/references?type=file_reference") });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.references.map(row => row.id), ids.slice(0, 3));
});

test("META-007 route obtains Shopify session shop and locks existing-entry edit before save", async () => {
  const shop = "staging-oath3rth.myshopify.com";
  const id = "gid://shopify/Metaobject/1007";
  const definition = {
    id: "gid://shopify/MetaobjectDefinition/1007",
    type: "vsn_qa_guide",
    editable: true,
    access: { storefront: "NONE" },
    capabilities: { publishable: { enabled: true } },
    fieldDefinitions: [],
  };
  const calls = [];
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": {
      authenticate: { admin: async () => ({
        admin: adminFor([{ name: "starter-plan", status: "ACTIVE" }]),
        session: { shop },
      }) },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {},
    "../metaobjects.server": {
      listMetaobjectDefinitions: async () => [definition],
      saveMetaobjectEntry: async () => { calls.push("mutation"); return { id }; },
    },
    "../metaobject-entry-lock.server": {
      withMetaobjectEntryLock: async (shopArg, idArg, fn) => {
        assert.equal(shopArg, shop);
        assert.equal(idArg, id);
        calls.push("lock");
        return fn();
      },
    },
    "../feature-request.server": helpers,
  });
  const response = await route.action({
    request: jsonRequest({
      action: "saveEntry",
      definitionId: definition.id,
      type: definition.type,
      id,
      handle: "qa",
      updatedAt: "old",
      expectedDigest: "a".repeat(64),
      values: {},
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["lock", "mutation"]);
});


test("META-007 delete route shares existing-entry lock and fails closed when the lock fails", async () => {
  const shop = "staging-oath3rth.myshopify.com";
  const id = "gid://shopify/Metaobject/1007";
  const definition = {
    id: "gid://shopify/MetaobjectDefinition/1007",
    type: "vsn_qa_guide",
    editable: true,
    access: { storefront: "NONE" },
    capabilities: { publishable: { enabled: true } },
    fieldDefinitions: [],
  };
  const calls = [];
  let deny = false;
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": {
      authenticate: { admin: async () => ({
        admin: adminFor([{ name: "starter-plan", status: "ACTIVE" }]),
        session: { shop },
      }) },
    },
    "../active-plan.server": {},
    "../plan-limits.server": limits,
    "../definitions.server": {},
    "../metaobjects.server": {
      listMetaobjectDefinitions: async () => [definition],
      removeMetaobjectEntry: async () => { calls.push("delete"); },
    },
    "../metaobject-entry-lock.server": {
      withMetaobjectEntryLock: async (shopArg, idArg, fn) => {
        assert.equal(shopArg, shop);
        assert.equal(idArg, id);
        calls.push("lock");
        if (deny) throw new Error("Lock acquisition failed");
        return fn();
      },
    },
    "../feature-request.server": helpers,
  });
  const request = () => jsonRequest({
    action: "deleteEntry",
    definitionId: definition.id,
    type: definition.type,
    id,
    confirm: "DELETE_ENTRY:" + id + ":qa",
    updatedAt: "version-1",
    expectedDigest: "a".repeat(64),
  });
  let response = await route.action({ request: request() });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["lock", "delete"]);
  deny = true;
  response = await route.action({ request: request() });
  assert.notEqual(response.status, 200);
  assert.deepEqual(calls, ["lock", "delete", "lock"]);
});

test("every plan's advertised limits are exactly what the server enforces", async () => {
  const csvRow = (i) => ({
    ownerType: "PRODUCT",
    ownerId: `gid://shopify/Product/${i}`,
    namespace: "vsn_test",
    key: "care",
    type: "single_line_text_field",
    value: "x",
  });
  for (const plan of PLANS) {
    // Shopify maps each active subscription name back to this exact tier.
    assert.equal(planFromSubscriptions([{ name: plan.name, status: "ACTIVE" }]).id, plan.id);
    const { listItems, metaobjectFields, importRows } = plan.limits;
    const list = (n) => JSON.stringify(Array(n).fill("a"));
    assert.doesNotThrow(() => assertListValue(plan, "list.single_line_text_field", list(listItems)));
    assert.throws(
      () => assertListValue(plan, "list.single_line_text_field", list(listItems + 1)),
      (e) => e.code === "plan_limit",
      plan.id,
    );
    assert.doesNotThrow(() => assertPlanCount(plan, "metaobjectFields", metaobjectFields, "fields"));
    assert.throws(
      () => assertPlanCount(plan, "metaobjectFields", metaobjectFields + 1, "fields"),
      (e) => e.code === "plan_limit",
      plan.id,
    );
    await assert.rejects(
      previewImport({}, {}, "s.myshopify.com",
        exportValueCsv(Array.from({ length: importRows + 1 }, (_, i) => csvRow(i))), plan),
      /allows|rows/,
      plan.id,
    );
    for (const feature of ["publicMetaobjects", "retryImports"]) {
      const check = () => assertPlanFeature(plan, feature, feature);
      if (plan.features[feature]) assert.doesNotThrow(check, plan.id);
      else assert.throws(check, (e) => e.code === "plan_limit", plan.id);
    }
  }
  // Features unlock exactly from Premium (pro-plan) upward.
  const premium = PLANS.findIndex((p) => p.id === "pro-plan");
  PLANS.forEach((p, i) => assert.equal(p.features.publicMetaobjects, i >= premium, p.id));
});

test("META-011 bounded JSON rejects malformed UTF-8 and oversized input even when stream cancellation fails", async () => {
  const malformed = Uint8Array.from([123, 34, 120, 34, 58, 34, 255, 34, 125]);
  await assert.rejects(boundedJson(new Request("https://example.invalid", {
    method: "POST", body: malformed,
  })), /valid JSON/);
  let released = false;
  const request = { body: { getReader: () => ({
    read: async () => ({ done: false, value: new Uint8Array(9) }),
    cancel: async () => { throw new Error("Cancellation failed"); },
    releaseLock: () => { released = true; },
  }) } };
  await assert.rejects(boundedJson(request, 8), /too large/);
  assert.equal(released, true);
  await assert.rejects(boundedJson(request, NaN), /Invalid request size limit/);
  assert.deepEqual(await boundedJson(new Request("https://example.invalid", {
    method: "POST", body: '{"value":"café"}',
  })), { value: "café" });
});

test("META-007 route checks only own supplied list fields and rejects non-object patches", async () => {
  const SHOP = "staging-oath3rth.myshopify.com";
  const definition = {
    id: "gid://shopify/MetaobjectDefinition/1", type: "vsn_qa", editable: true,
    access: { storefront: "NONE" }, capabilities: { publishable: { enabled: true } },
    fieldDefinitions: [{ key: "constructor", type: { name: "list.single_line_text_field" } }],
  };
  let writes = 0;
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": { authenticate: { admin: async () => ({ admin: adminFor([{ name: "starter-plan", status: "ACTIVE" }]), session: { shop: SHOP } }) } },
    "../active-plan.server": {}, "../plan-limits.server": limits, "../definitions.server": {},
    "../metaobjects.server": {
      listMetaobjectDefinitions: async () => [definition],
      saveMetaobjectEntry: async () => { writes++; return { id: "gid://shopify/Metaobject/1" }; },
    },
    "../feature-request.server": helpers,
  });
  const base = { action: "saveEntry", definitionId: definition.id, type: definition.type };
  assert.equal((await route.action({ request: jsonRequest({ ...base, values: {} }) })).status, 200);
  for (const values of [null, [], "invalid", { constructor: "invalid" }])
    assert.equal((await route.action({ request: jsonRequest({ ...base, values }) })).status, 400);
  assert.equal(writes, 1);
  assert.equal((await route.action({ request: jsonRequest({ ...base, values: { constructor: '["explicit"]' } }) })).status, 200);
  assert.equal(writes, 2);
});

test("META-007 entries API echoes page identity on success, failure and plan denial without trusting client identity for authorization", async () => {
  let active = true, fail = false, calls = 0;
  const route = serverRoute("app.api.metaobjects.jsx", {
    "../shopify.server": { authenticate: { admin: async () => ({ admin: {} }) } },
    "../active-plan.server": { hasActivePlan: async () => active },
    "../plan-limits.server": limits, "../definitions.server": {},
    "../metaobjects.server": { listMetaobjectEntries: async (_, type, after) => {
      calls++;
      assert.equal(type, "vsn_faq");
      assert.equal(after, "opaque+cursor");
      if (fail) throw Error("Shopify page unavailable");
      return { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    } },
    "../feature-request.server": helpers,
  });
  const request = () => new Request("https://staging.invalid/app/api/metaobjects?type=vsn_faq&after=opaque%2Bcursor&pageRequest=123");
  for (const [enabled, failing, status] of [[true, false, 200], [true, true, 502], [false, false, 403]]) {
    active = enabled; fail = failing;
    const response = await route.loader({ request: request() });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    const result = await response.json();
    assert.equal(result.type, "vsn_faq");
    assert.equal(result.after, "opaque+cursor");
    assert.equal(result.pageRequest, "123");
    assert.equal(result.ok, status === 200);
  }
  active = true;
  const invalid = await route.loader({ request: new Request("https://staging.invalid/app/api/metaobjects?type=vsn_faq&pageRequest=bad") });
  assert.equal(invalid.status, 400);
  assert.equal(calls, 2);
});
