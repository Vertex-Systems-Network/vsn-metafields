import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { transformSync } from "esbuild";
import { featureError } from "../app/feature-request.server.js";
import { isSyntheticShopMismatch, parseDataRequest, recordDataRequest, listDataRequests, completeDataRequest, purgeCompletedRequests, matchingJobIds, unreadableJobIds, parseStoredPrivacyOrderIds } from "../app/privacy-requests.server.js";
const folder = mkdtempSync(join(tmpdir(), "vsn-privacy-"));
let db;
before(async () => {
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "generate", "--schema", "prisma/local/schema.prisma"],
    { env: {...process.env, DATABASE_URL:`file:${folder}/test.db`}, stdio:"pipe" });
  const {PrismaClient} = createRequire(import.meta.url)(resolve("prisma/generated/sqlite-client/index.js"));
  db = new PrismaClient({datasources:{db:{url:`file:${folder}/test.db`}}});
  for (const name of readdirSync("prisma/local/migrations").filter(n=>!n.endsWith(".toml")).sort()) {
    for (const statement of readFileSync(`prisma/local/migrations/${name}/migration.sql`, "utf8")
      .split(";").map(s=>s.trim()).filter(Boolean)) await db.$executeRawUnsafe(statement);
  }
});
after(async () => { await db?.$disconnect(); rmSync(folder,{recursive:true,force:true}); });
const shop = "privacy-test.myshopify.com";
// Existing direct-service tests simulate a freshly loaded merchant review.
async function reviewedCompleteDataRequest(database, targetShop, id, confirmation) {
  const review = (await listDataRequests(db, targetShop)).requests.find((item) => item.id === id);
  return completeDataRequest(database, targetShop, id, confirmation, review?.reviewVersion);
}
const payload = {shop_domain:shop,data_request:{id:42},customer:{id:null,email:"Person@Example.COM",phone:null},orders_requested:[]};
test("Shopify CLI placeholder mismatch is acknowledged only for signed test delivery", () => {
  const fixture = { ...payload, shop_domain: "{shop}.myshopify.com" };
  assert.equal(isSyntheticShopMismatch("shop.myshopify.com", fixture, "true"), true);
  assert.equal(isSyntheticShopMismatch("shop.myshopify.com", fixture, null), false);
  assert.equal(isSyntheticShopMismatch(shop, payload, "true"), false);
  assert.throws(() => parseDataRequest("shop.myshopify.com", fixture), /Shop mismatch/);
});
test("authenticated request idempotency and shop isolation", async () => {
  assert.throws(()=>parseDataRequest("other.myshopify.com",payload),/Shop mismatch/);
  await recordDataRequest(db,shop,payload);
  await recordDataRequest(db,shop,payload);
  assert.equal(await db.privacyRequest.count({where:{shop}}),1);
});
test("identifiers find legacy snapshots, while all jobs remain reviewable", async () => {
  await db.metafieldJob.create({data:{
    id:"legacy",shop,inputHash:"hash",rowsJson:JSON.stringify([{row:1,valid:false,error:"Person@example.com"}]),
    resultsJson:"[]",expiresAt:new Date(Date.now()+86400000),
  }});
  await db.metafieldJob.create({data:{
    id:"free-text",shop,inputHash:"hash",rowsJson:JSON.stringify([{row:1,valid:true,value:"Unknown personal text"}]),
    resultsJson:"[]",expiresAt:new Date(Date.now()+86400000),
  }});
  const { requests: [request] }=await listDataRequests(db,shop);
  assert.deepEqual(request.candidateJobIds,["legacy"]);
  assert.deepEqual(new Set(request.allJobIds),new Set(["legacy","free-text"]));
});
test("merchant confirmation clears contact data; completed record expires", async () => {
  const id = `${shop}:42`;
  await assert.rejects(()=>reviewedCompleteDataRequest(db,shop,id,"wrong"),/confirmation/);
  await reviewedCompleteDataRequest(db,shop,id,`FULFILLED:${id}`);
  const completed=await db.privacyRequest.findUnique({where:{id}});
  assert.equal(completed.status,"fulfilled");
  assert.equal(completed.customerEmail,null);
  assert.equal(completed.customerId,null);
  assert.equal(completed.ordersJson,"[]");
  await recordDataRequest(db,shop,payload);
  assert.equal((await db.privacyRequest.findUnique({where:{id}})).status,"fulfilled");
  assert.equal(await purgeCompletedRequests(db,new Date(Date.now()+31*86400000)),1);
});

test("completed history cannot hide an older pending privacy backlog", async () => {
  const createdAt = new Date("2026-10-01T00:00:00Z");
  await db.privacyRequest.createMany({ data: Array.from({ length: 55 }, (_, i) => ({
    id: `${shop}:${100 + i}`, shop, status: "pending", ordersJson: "[]", createdAt,
  })) });
  await db.privacyRequest.createMany({ data: Array.from({ length: 60 }, (_, i) => ({
    id: `${shop}:done-${i}`, shop, status: "fulfilled",
    ordersJson: "[]", createdAt: new Date("2026-10-12T00:00:00Z"),
    completedAt: new Date("2026-10-12T00:00:00Z"),
  })) });

  const first = await listDataRequests(db, shop);
  assert.equal(first.pendingCount, 55);
  assert.equal(first.completedCount, 60);
  assert.equal(first.requests.length, 50);
  assert.equal(first.requests[0].id, `${shop}:100`);

  await reviewedCompleteDataRequest(db, shop, first.requests[0].id, `FULFILLED:${first.requests[0].id}`);
  const next = await listDataRequests(db, shop);
  assert.equal(next.pendingCount, 54);
  assert.equal(next.completedCount, 61);
  assert.equal(next.requests[0].id, `${shop}:101`);
});

test("privacy review includes every retained job when legacy or concurrent writes exceed 20", async () => {
  const ids = Array.from({ length: 21 }, (_, i) => `retained-${i}`);
  await db.metafieldJob.createMany({ data: ids.map((id, i) => ({
    id, shop, inputHash: "hash",
    rowsJson: JSON.stringify([{ row: 1, valid: true, value: i === 20 ? "person@example.com" : "other" }]),
    resultsJson: "[]", expiresAt: new Date(Date.now() + 86400000),
  })) });
  await db.privacyRequest.update({
    where: { id: `${shop}:101` }, data: { customerEmail: "person@example.com" },
  });

  const { requests } = await listDataRequests(db, shop);
  const request = requests.find((item) => item.id === `${shop}:101`);
  assert.ok(request);
  for (const id of ids) assert.ok(request.allJobIds.includes(id), id);
  assert.ok(request.candidateJobIds.includes("retained-20"));
});

test("fulfillment conflict returns a page-level error and releases the database", async () => {
  const code = transformSync(readFileSync(resolve("app/routes/app.privacy.jsx"), "utf8"), {
    loader: "jsx", format: "cjs",
  }).code;
  let disconnected = 0;
  let failure = new RangeError("Request was already fulfilled or not found.");
  const dependencies = {
    react: { useState: () => {} },
    "react/jsx-runtime": {},
    "react-router": {},
    "../shopify.server": { authenticate: { admin: async () => ({ session: { shop } }) } },
    "../db.server": { createPrismaClient: () => ({ $disconnect: async () => { disconnected++; } }) },
    "../privacy-requests.server": {
      listDataRequests: async () => ({}),
      completeDataRequest: async () => { if (failure) throw failure; },
    },
    "../components/Workspace": {},
    "../components/ActionButton": {},
    "../feature-request.server": { featureError },
  };
  const route = { exports: {} };
  new Function("require", "module", "exports", code)((id) => {
    assert.ok(id in dependencies, id);
    return dependencies[id];
  }, route, route.exports);
  const request = () => new Request("https://example.invalid/app/privacy", {
    method: "POST", body: new URLSearchParams({
      id: `${shop}:42`, confirm: `FULFILLED:${shop}:42`,
      reviewVersion: "2026-10-17T10:00:00.000Z",
    }),
  });

  const response = await route.exports.action({ request: request() });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    ok: false, error: "Request was already fulfilled or not found.",
  });
  assert.equal(disconnected, 1);

  failure = null;
  assert.deepEqual(await route.exports.action({ request: request() }), { ok: true });
  assert.equal(disconnected, 2);

  failure = new Error("Database unavailable");
  await assert.rejects(() => route.exports.action({ request: request() }), /Database unavailable/);
  assert.equal(disconnected, 3);
});

test("META-011 malformed retained job snapshots remain visible and flagged in privacy review", async () => {
  const isolated = "privacy-corrupt-test.myshopify.com";
  await recordDataRequest(db, isolated, {
    shop_domain: isolated,
    data_request: { id: 9001 },
    customer: { id: null, email: "owner@example.com", phone: null },
    orders_requested: [],
  });
  await db.metafieldJob.createMany({ data: [
    {
      id: "corrupt-json", shop: isolated, inputHash: "hash",
      rowsJson: "{unclosed", resultsJson: "[]",
      expiresAt: new Date(Date.now() + 86400000),
    },
    {
      id: "corrupt-shape", shop: isolated, inputHash: "hash",
      rowsJson: "null", resultsJson: "[]",
      expiresAt: new Date(Date.now() + 86400000),
    },
    {
      id: "corrupt-row", shop: isolated, inputHash: "hash",
      rowsJson: "[null]", resultsJson: "[]",
      expiresAt: new Date(Date.now() + 86400000),
    },
    {
      id: "valid-match", shop: isolated, inputHash: "hash",
      rowsJson: JSON.stringify([{ row: 1, value: "owner@example.com" }]),
      resultsJson: "[]",
      expiresAt: new Date(Date.now() + 86400000),
    },
    {
      id: "valid-unmatched", shop: isolated, inputHash: "hash",
      rowsJson: JSON.stringify([{ row: 1, value: "nothing here" }]),
      resultsJson: "[]",
      expiresAt: new Date(Date.now() + 86400000),
    },
  ] });
  const result = await listDataRequests(db, isolated);
  assert.equal(result.pendingCount, 1);
  assert.equal(result.requests.length, 1);
  const request = result.requests[0];
  assert.deepEqual(request.candidateJobIds, ["valid-match"]);
  assert.deepEqual(new Set(request.unreadableJobIds), new Set([
    "corrupt-json", "corrupt-shape", "corrupt-row",
  ]));
  assert.deepEqual(new Set(request.allJobIds), new Set([
    "corrupt-json", "corrupt-shape", "corrupt-row",
    "valid-match", "valid-unmatched",
  ]));
  assert.deepEqual(unreadableJobIds([
    { id: "bad", rowsJson: "{}", resultsJson: "[]" },
  ]), ["bad"]);
  assert.deepEqual(matchingJobIds({
    customerId: null, ordersJson: "[]",
    customerEmail: "owner@example.com", customerPhone: null,
  }, [{ id: "bad", rowsJson: "{", resultsJson: "[]" }]), []);
});

test("META-011 privacy screen distinguishes corrupt manual-review jobs from identifier matches", () => {
  const page = readFileSync(resolve("app/routes/app.privacy.jsx"), "utf8");
  assert.match(page, /unreadableJobIds/);
  assert.match(page, /unreadable snapshot — manual recovery required/);
  assert.match(page, /an unreadable snapshot is not proof/i);
});

test("META-011 malformed retained privacy order IDs keep review visible and block premature fulfillment", async () => {
  const isolated = "privacy-bad-orders-test.myshopify.com";
  const id = isolated + ":9037";
  await db.privacyRequest.create({
    data: {
      id, shop: isolated, status: "pending",
      ordersJson: "{not-json", customerEmail: "owner@example.com",
    },
  });
  await db.metafieldJob.create({
    data: {
      id: "bad-order-email-match", shop: isolated, inputHash: "hash",
      rowsJson: JSON.stringify([{ row: 1, value: "owner@example.com" }]),
      resultsJson: "[]", expiresAt: new Date(Date.now() + 86400000),
    },
  });
  const result = await listDataRequests(db, isolated);
  assert.equal(result.pendingCount, 1);
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].ordersUnreadable, true);
  assert.deepEqual(result.requests[0].orders, []);
  assert.deepEqual(result.requests[0].candidateJobIds, ["bad-order-email-match"]);
  await assert.rejects(
    reviewedCompleteDataRequest(db, isolated, id, "FULFILLED:" + id),
    /Stored order IDs are unreadable/,
  );
  assert.equal((await db.privacyRequest.findUnique({ where: { id } })).status, "pending");
  await db.privacyRequest.update({
    where: { id }, data: { ordersJson: JSON.stringify(["998"]) },
  });
  const recovered = await listDataRequests(db, isolated);
  assert.equal(recovered.requests[0].ordersUnreadable, false);
  assert.deepEqual(recovered.requests[0].orders, ["998"]);
  await reviewedCompleteDataRequest(db, isolated, id, "FULFILLED:" + id);
  assert.equal((await db.privacyRequest.findUnique({ where: { id } })).status, "fulfilled");
});

test("META-011 stored privacy order decoding rejects incomplete and invalid shapes", () => {
  for (const invalid of [
    "{", "null", "{}", "false", "\"\"", "[null]", "[true]",
    "[-1]", "[\"bad\"]", "[{}]", JSON.stringify(Array(1001).fill("3")),
  ]) {
    assert.equal(parseStoredPrivacyOrderIds(invalid), null, invalid.slice(0, 20));
  }
  assert.deepEqual(parseStoredPrivacyOrderIds("[]"), []);
  assert.deepEqual(parseStoredPrivacyOrderIds("[\"123\",\"999\"]"), ["123", "999"]);
  const ui = readFileSync(resolve("app/routes/app.privacy.jsx"), "utf8");
  assert.match(ui, /item\.ordersUnreadable/);
  assert.match(ui, /Recover the original order scope/);
  assert.match(ui, /disabled=\{item\.ordersUnreadable \|\|/);
});

test("META-011 privacy fulfillment compare-and-set rejects order scope changed between read and update", async () => {
  const isolated = "privacy-order-cas.myshopify.com";
  const id = isolated + ":9018";
  const original = JSON.stringify(["101"]);
  const changed = JSON.stringify(["101", "202"]);
  await db.privacyRequest.create({
    data: {
      id, shop: isolated, status: "pending",
      ordersJson: original, customerEmail: "owner@example.com",
    },
  });
  let updateAttempted = false;
  const adversarialDb = {
      $transaction: async (callback, options) => {
        assert.equal(options.isolationLevel, "Serializable");
        // This adapter exercises the request CAS with a deterministic injected race.
        return callback(adversarialDb);
      },
    metafieldJob: { findMany: (args) => db.metafieldJob.findMany(args) },
    privacyRequest: {
      findFirst: (args) => db.privacyRequest.findFirst(args),
      updateMany: async (args) => {
        updateAttempted = true;
        assert.equal(args.where.ordersJson, original,
          "Fulfillment must match the exact order scope read for review");
        assert.equal(args.where.customerEmail, "owner@example.com");
        assert.equal(args.where.customerId, null);
        assert.equal(args.where.customerPhone, null);
        // An independent worker recovered another requested order after
        // our initial read but before our conditional fulfillment update.
        await db.privacyRequest.update({
          where: { id }, data: { ordersJson: changed },
        });
        return db.privacyRequest.updateMany(args);
      },
    },
  };
  await assert.rejects(
    reviewedCompleteDataRequest(adversarialDb, isolated, id, "FULFILLED:" + id),
    /already fulfilled or not found/,
  );
  assert.equal(updateAttempted, true);
  const pending = await db.privacyRequest.findUnique({ where: { id } });
  assert.equal(pending.status, "pending");
  assert.equal(pending.completedAt, null);
  assert.equal(pending.ordersJson, changed);
  assert.equal(pending.customerEmail, "owner@example.com");
  // A later, freshly reviewed scope may be completed normally.
  await reviewedCompleteDataRequest(db, isolated, id, "FULFILLED:" + id);
  const completed = await db.privacyRequest.findUnique({ where: { id } });
  assert.equal(completed.status, "fulfilled");
  assert.equal(completed.ordersJson, "[]");
  assert.equal(completed.customerEmail, null);
});

test("META-011 concurrent change to any reviewed customer identity rejects stale fulfillment", async () => {
  const isolated = "privacy-customer-cas.myshopify.com";
  const initial = {
    ordersJson: JSON.stringify(["101"]), customerId: "123",
    customerEmail: "old@example.com", customerPhone: "+18005550100",
  };
  for (const [index, [field, value]] of Object.entries({
    customerId: "456", customerEmail: "new@example.com",
    customerPhone: "+18005550101",
  }).entries()) {
    const id = isolated + ":" + (9019 + index);
    await db.privacyRequest.create({
      data: { id, shop: isolated, status: "pending", ...initial },
    });
    let updateAttempted = false;
    const adversarialDb = {
      $transaction: async (callback, options) => {
        assert.equal(options.isolationLevel, "Serializable");
        // This adapter exercises the request CAS with a deterministic injected race.
        return callback(adversarialDb);
      },
      metafieldJob: { findMany: (args) => db.metafieldJob.findMany(args) },
      privacyRequest: {
        findFirst: (args) => db.privacyRequest.findFirst(args),
        updateMany: async (args) => {
          updateAttempted = true;
          for (const key of ["ordersJson", "customerId", "customerEmail", "customerPhone"])
            assert.equal(args.where[key], initial[key], key);
          await db.privacyRequest.update({
            where: { id }, data: { [field]: value },
          });
          return db.privacyRequest.updateMany(args);
        },
      },
    };
    await assert.rejects(
      reviewedCompleteDataRequest(adversarialDb, isolated, id, "FULFILLED:" + id),
      /already fulfilled or not found/,
    );
    assert.equal(updateAttempted, true);
    const row = await db.privacyRequest.findUnique({ where: { id } });
    assert.equal(row.status, "pending");
    assert.equal(row.completedAt, null);
    assert.equal(row[field], value);
  }
});

test("META-011 merchant screen reviewVersion rejects outdated request before fulfillment", async () => {
  const isolated = "privacy-stale-page.myshopify.com";
  const id = isolated + ":7709";
  await db.privacyRequest.create({
    data: {
      id, shop: isolated, status: "pending",
      ordersJson: JSON.stringify(["111"]),
      customerEmail: "review@example.com",
    },
  });
  const shown = (await listDataRequests(db, isolated)).requests[0];
  assert.match(shown.reviewVersion, /^\d{4}-/);
  await assert.rejects(
    completeDataRequest(db, isolated, id, "FULFILLED:" + id, ""),
    /Reload the privacy request/,
  );
  const firstVersion = shown.reviewVersion;
  await db.privacyRequest.update({
    where: { id },
    data: {
      customerEmail: "updated@example.com",
      ordersJson: JSON.stringify(["111", "222"]),
      updatedAt: new Date(Date.parse(firstVersion.slice(0, 24)) + 10000),
    },
  });
  await assert.rejects(
    completeDataRequest(db, isolated, id, "FULFILLED:" + id, firstVersion),
    /changed after review/,
  );
  const stillPending = await db.privacyRequest.findUnique({ where: { id } });
  assert.equal(stillPending.status, "pending");
  assert.equal(stillPending.customerEmail, "updated@example.com");
  assert.deepEqual(JSON.parse(stillPending.ordersJson), ["111", "222"]);
  const fresh = (await listDataRequests(db, isolated)).requests[0];
  assert.notEqual(fresh.reviewVersion, firstVersion);
  await completeDataRequest(db, isolated, id, "FULFILLED:" + id, fresh.reviewVersion);
  assert.equal((await db.privacyRequest.findUnique({ where: { id } })).status, "fulfilled");
});

test("META-011 privacy route submits merchant-displayed review version", () => {
  const page = readFileSync(resolve("app/routes/app.privacy.jsx"), "utf8");
  assert.match(page, /reviewVersion:\s*item\.reviewVersion/);
  assert.match(page, /form\.get\("reviewVersion"\)/);
});

test("META-011 unreadable retained imports block fulfillment without deleting unrelated merchant data", async () => {
  const target = "privacy-unreadable-block.myshopify.com";
  const otherShop = "privacy-other-merchant.myshopify.com";
  const requestId = target + ":8801";
  await db.privacyRequest.create({
    data: {
      id: requestId, shop: target, status: "pending",
      ordersJson: "[]", customerEmail: "person@example.com",
    },
  });
  const expiry = new Date(Date.now() + 86_400_000);
  const corrupt = (id, shop, expiresAt = expiry) => ({
    id, shop, inputHash: "hash", rowsJson: "{broken",
    resultsJson: "[]", expiresAt,
  });
  await db.metafieldJob.createMany({ data: [
    corrupt("blocked-unreadable", target),
    corrupt("ignored-other-shop", otherShop),
    corrupt("ignored-expired", target, new Date(Date.now() - 3_600_000)),
  ] });
  const initial = (await listDataRequests(db, target)).requests[0];
  assert.deepEqual(initial.unreadableJobIds, ["blocked-unreadable"]);
  await assert.rejects(
    completeDataRequest(db, target, requestId, "FULFILLED:" + requestId, initial.reviewVersion),
    /Unreadable retained import snapshots need recovery/,
  );
  const unchanged = await db.privacyRequest.findUnique({ where: { id: requestId } });
  assert.equal(unchanged.status, "pending");
  assert.equal(unchanged.customerEmail, "person@example.com");
  assert.equal(unchanged.completedAt, null);
  // Recovery updates only the broken snapshot for the requested merchant.
  await db.metafieldJob.update({
    where: { id: "blocked-unreadable" },
    data: { rowsJson: "[]", resultsJson: "[]" },
  });
  const fresh = (await listDataRequests(db, target)).requests[0];
  assert.deepEqual(fresh.unreadableJobIds, []);
  await completeDataRequest(db, target, requestId, "FULFILLED:" + requestId, fresh.reviewVersion);
  assert.equal((await db.privacyRequest.findUnique({ where: { id: requestId } })).status, "fulfilled");
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "ignored-other-shop" } }));
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "ignored-expired" } }));
});

test("META-011 privacy UI disables fulfillment for unreadable retained snapshots", () => {
  const page = readFileSync(resolve("app/routes/app.privacy.jsx"), "utf8");
  assert.match(page, /disabled=\{item\.ordersUnreadable \|\| !!item\.unreadableJobIds\?\.length/);
  assert.match(page, /an unreadable snapshot is not proof/i);
});


test("META-011 privacy fulfillment UI consent is bound to the reviewed request version", () => {
  const page = readFileSync(resolve("app/routes/app.privacy.jsx"), "utf8");
  assert.match(page, /const reviewed = confirmed\?\.id === item\.id && confirmed\?\.reviewVersion === item\.reviewVersion/);
  assert.match(page, /checked=\{reviewed\}/);
  assert.match(page, /setConfirmed\(event\.currentTarget\.checked\s*\?\s*\{ id: item\.id, reviewVersion: item\.reviewVersion \} : null\)/);
  assert.match(page, /if \(!reviewed \|\| item\.ordersUnreadable \|\| item\.unreadableJobIds\?\.length \|\| fetcher\.state !== "idle"\) return;/);
  assert.match(page, /reviewVersion: confirmed\.reviewVersion/);
  assert.doesNotMatch(page, /checked=\{confirmed === item\.id\}/);
});


test("META-011 privacy request IDs reject coercion and unsafe numbers while exact decimal strings survive", () => {
  for (const id of [[42], true, 0, Number.MAX_SAFE_INTEGER + 1, "01", {}]) {
    assert.throws(() => parseDataRequest(shop, { ...payload, data_request: { id } }), /Missing data request ID/);
    assert.throws(() => parseDataRequest(shop, { ...payload, customer: { id } }), /Invalid data request customer ID/);
    assert.throws(() => parseDataRequest(shop, { ...payload, orders_requested: [id] }), /Invalid order IDs/);
    assert.equal(parseStoredPrivacyOrderIds(JSON.stringify([id])), null);
  }
  const exact = "9007199254740993";
  const result = parseDataRequest(shop, { ...payload, data_request: { id: exact },
    customer: { id: exact, email: " Person@Example.COM ", phone: "+1 (555) 123-4567" },
    orders_requested: [exact] });
  assert.equal(result.id, shop + ":" + exact);
  assert.equal(result.customerId, exact);
  assert.equal(result.customerEmail, "person@example.com");
  assert.equal(result.customerPhone, "+1 (555) 123-4567");
  assert.deepEqual(parseStoredPrivacyOrderIds(result.ordersJson), [exact]);
  for (const customer of [{ email: ["person@example.com"] }, { phone: "-------" }, { email: "not-an-email" }])
    assert.throws(() => parseDataRequest(shop, { ...payload, customer }), /Invalid privacy contact identifier/);
});

test("META-011 fulfillment rejects retained snapshot changes since merchant review", async () => {
  const target = "privacy-retained-review.myshopify.com";
  const other = "privacy-retained-review-other.myshopify.com";
  const id = target + ":8301";
  await recordDataRequest(db, target, {
    shop_domain: target, data_request: { id: 8301 },
    customer: { email: "person@example.com" }, orders_requested: [],
  });
  const fixture = (jobId, shop) => ({
    id: jobId, shop, inputHash: "legacy", rowsJson: "[]", resultsJson: "[]",
    expiresAt: new Date(Date.now() + 86400000),
  });
  await db.metafieldJob.create({ data: fixture("review-existing", target) });
  const review = async () => (await listDataRequests(db, target)).requests[0];
  const complete = (shown) => completeDataRequest(db, target, id, "FULFILLED:" + id, shown.reviewVersion);
  const assertStale = async (shown) => {
    await assert.rejects(complete(shown), /retained imports changed after review/);
    const stored = await db.privacyRequest.findUnique({ where: { id } });
    assert.equal(stored.status, "pending");
    assert.equal(stored.customerEmail, "person@example.com");
  };
  const initial = await review();
  await db.metafieldJob.update({ where: { id: "review-existing" },
    data: { resultsJson: JSON.stringify([{ row: 1, error: "changed" }]) } });
  await assertStale(initial);
  const afterResult = await review();
  await db.metafieldJob.update({ where: { id: "review-existing" },
    data: { rowsJson: JSON.stringify([{ row: 1, value: "new content" }]) } });
  await assertStale(afterResult);
  const afterRows = await review();
  await db.metafieldJob.create({ data: fixture("review-new", target) });
  await assertStale(afterRows);
  const afterNew = await review();
  await db.metafieldJob.delete({ where: { id: "review-new" } });
  await assertStale(afterNew);
  const fresh = await review();
  await db.metafieldJob.create({ data: fixture("review-other", other) });
  assert.equal((await review()).reviewVersion, fresh.reviewVersion);
  await complete(fresh);
  assert.equal((await db.privacyRequest.findUnique({ where: { id } })).status, "fulfilled");
});

test("META-011 malformed privacy fulfillment request IDs fail before database access", async () => {
  for (const id of [undefined, null, [], "", "another.myshopify.com:42", shop + ":bad"]) {
    await assert.rejects(completeDataRequest({}, shop, id, `FULFILLED:${id}`, ""), /confirmation/);
  }
});

test("META-011 privacy fulfillment rolls back the complete update if its transaction fails", async () => {
  const target = "privacy-transaction-test.myshopify.com";
  const id = target + ":8302";
  await recordDataRequest(db, target, {
    shop_domain: target, data_request: { id: 8302 },
    customer: { email: "person@example.com" }, orders_requested: [],
  });
  const shown = (await listDataRequests(db, target)).requests[0];
  const conflicted = {
    $transaction: (callback, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      return db.$transaction(async (tx) => {
        await callback(tx);
        const uncommitted = await tx.privacyRequest.findUnique({ where: { id } });
        assert.equal(uncommitted.status, "fulfilled");
        assert.equal(uncommitted.customerEmail, null);
        throw Object.assign(new Error("Synthetic serialization conflict"), { code: "P2034" });
      }, options);
    },
  };
  await assert.rejects(
    completeDataRequest(conflicted, target, id, "FULFILLED:" + id, shown.reviewVersion),
    /concurrent update.*Reload/,
  );
  const pending = await db.privacyRequest.findUnique({ where: { id } });
  assert.equal(pending.status, "pending");
  assert.equal(pending.customerEmail, "person@example.com");
  assert.equal(pending.completedAt, null);
  const fresh = (await listDataRequests(db, target)).requests[0];
  await completeDataRequest(db, target, id, "FULFILLED:" + id, fresh.reviewVersion);
  assert.equal((await db.privacyRequest.findUnique({ where: { id } })).status, "fulfilled");
});
