import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { parseImportCsv, exportValueCsv, importApplyInput, importApiUrl, importChunkKey, canAutoSubmitImportChunk, importReview, importJobProgress, reconcileImportResult, latestImportSnapshot, createImportSubmissionGate, importFailureForJob } from "../app/bulk-csv.js";
import { PLAN_BY_ID } from "../app/billing-config.js";
import {
  previewImport,
  validatePreviewChunk,
  PREVIEW_CHUNK,
  runImportChunk,
  retryImport,
  removeImportJob,
  readJob,
  redactCustomerJobs,
  purgeExpiredJobs,
  publicJob,
  importLeaseSnapshot,
} from "../app/bulk-values.server.js";
const folder = mkdtempSync(join(tmpdir(), "vsn-bulk-tests-"));
let db;
before(async () => {
  execFileSync(
    process.execPath,
    [
      "node_modules/prisma/build/index.js",
      "generate",
      "--schema",
      "prisma/local/schema.prisma",
    ],
    {
      env: { ...process.env, DATABASE_URL: `file:${folder}/test.db` },
      stdio: "pipe",
    },
  );
  const { PrismaClient } = createRequire(import.meta.url)(
    resolve("prisma/generated/sqlite-client/index.js"),
  );
  db = new PrismaClient({
    datasources: { db: { url: `file:${folder}/test.db` } },
  });
  for (const name of readdirSync("prisma/local/migrations")
    .filter((n) => !n.endsWith(".toml"))
    .sort()) {
    if (name === "20261002092000_metafield_jobs")
      await db.session.create({
        data: {
          id: "existing",
          shop: "keep.myshopify.com",
          state: "preserved",
          accessToken: "test-placeholder",
        },
      });
    const sql = readFileSync(
      `prisma/local/migrations/${name}/migration.sql`,
      "utf8",
    );
    for (const statement of sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.$executeRawUnsafe(statement);
  }
});
after(async () => {
  await db?.$disconnect();
  rmSync(folder, { recursive: true, force: true });
});
const shop = "bulk-test.myshopify.com";
const row = (id, value = "after") => ({
  ownerType: "PRODUCT",
  ownerId: `gid://shopify/Product/${id}`,
  namespace: "vsn_test",
  key: "care",
  type: "single_line_text_field",
  value,
});
function api() {
  const state = new Map();
  let writes = 0,
    fail = false;
  return {
    state,
    get writes() {
      return writes;
    },
    set fail(v) {
      fail = v;
    },
    graphql: async (query, { variables } = {}) => ({
      json: async () => {
        if (query.includes("DefinitionManager"))
          return {
            data: {
              metafieldDefinitions: {
                nodes: [
                  {
                    id: "gid://shopify/MetafieldDefinition/1",
                    name: "Care",
                    namespace: "vsn_test",
                    key: "care",
                    ownerType: "PRODUCT",
                    type: { name: "single_line_text_field" },
                    validations: [],
                  },
                ],
                pageInfo: { hasNextPage: false },
              },
            },
          };
        if (query.includes("TypedResourceValue"))
          return {
            data: {
              node: {
                id: variables.id,
                __typename: "Product",
                metafield: state.get(variables.id) || null,
              },
            },
          };
        if (query.includes("SetVsnValue")) {
          const item = variables.metafields[0],
            current = state.get(item.ownerId);
          if (fail) {
            fail = false;
            throw new Error("temporary failure");
          }
          if ((current?.compareDigest ?? null) !== item.compareDigest)
            return {
              data: {
                metafieldsSet: {
                  userErrors: [
                    { message: "Conflict", code: "INVALID_COMPARE_DIGEST" },
                  ],
                },
              },
            };
          const saved = {
            ...item,
            id: "gid://shopify/Metafield/1",
            owner: { id: item.ownerId },
            compareDigest: `digest-${++writes}`,
          };
          state.set(item.ownerId, saved);
          return {
            data: { metafieldsSet: { metafields: [saved], userErrors: [] } },
          };
        }
        throw new Error("Unexpected query");
      },
    }),
  };
}
const apply = (job) => ({
  id: job.id,
  revision: job.revision,
  confirm: `APPLY:${job.id}:${job.inputHash}`,
});
test("CSV preserves quoted commas/newlines and spreadsheet formula strings as data", () => {
  const source = exportValueCsv([row(1, '=IMPORTXML("a","b")\nline, two')]);
  assert.equal(
    parseImportCsv(source)[0].value,
    '=IMPORTXML("a","b")\nline, two',
  );
  assert.throws(() => parseImportCsv(source + '"unfinished'), /quote/);
  assert.throws(
    () =>
      parseImportCsv(
        exportValueCsv(Array.from({ length: 101 }, (_, i) => row(i))),
      ),
    /100/,
  );
});

test("META-011 CSV preview reports physical source lines after blank and multiline records", () => {
  const header = exportValueCsv([]).trimEnd();
  const prefix = "PRODUCT,gid://shopify/Product/1,vsn_metafields,care,single_line_text_field,";
  const first = prefix + '"""first"""';
  const multiline = prefix + '"\r\n""second"""';
  const source = [header, "", first, multiline, "", "bad,row", first].join("\r\n");
  for (const newline of ["\r\n", "\n", "\r"]) {
    const csv = source.replaceAll("\r\n", newline);
    const rows = parseImportCsv(csv, 4);
    assert.deepEqual(rows.map((item) => item.row), [3, 4, 7, 8]);
    assert.deepEqual(rows.map((item) => item.value), ["first", "second", undefined, "first"]);
    assert.match(rows[2].parseError, /column count/);
    assert.throws(() => parseImportCsv(csv, 3), /3 rows/);
  }
});

test("additive SQLite ledger migration preserves pre-existing session data", async () => {
  assert.equal(
    (await db.session.findUnique({ where: { id: "existing" } })).state,
    "preserved",
  );
});
test("mixed preview skips invalid duplicates and is isolated from other shops", async () => {
  const admin = api(),
    job = await previewImport(
      admin,
      db,
      shop,
      exportValueCsv([row(1), row(1)]),
    );
  assert.equal(job.rows[0].valid, true);
  assert.equal(job.rows[1].valid, false);
  assert.deepEqual(Object.keys(job.rows[1]).sort(), ["error", "row", "valid"]);
  assert.equal(admin.writes, 0);
  await assert.rejects(readJob(db, "other.myshopify.com", job.id), /not found/);
  const done = await runImportChunk(admin, db, shop, apply(job));
  assert.deepEqual(
    done.results.map((r) => r.status),
    ["saved", "invalid"],
  );
});
test("bounded chunks resume after reopening the database-backed job; stale revision and unconfirmed apply fail", async () => {
  const admin = api(),
    preview = await previewImport(
      admin,
      db,
      shop,
      exportValueCsv(Array.from({ length: 11 }, (_, i) => row(100 + i))),
    );
  await assert.rejects(
    runImportChunk(admin, db, shop, { ...apply(preview), confirm: "YES" }),
    /confirm/,
  );
  const first = await runImportChunk(admin, db, shop, apply(preview));
  assert.equal(first.cursor, 10);
  assert.equal(first.status, "paused");
  await assert.rejects(
    runImportChunk(admin, db, shop, apply(preview)),
    /confirm/,
  );
  const resumed = await runImportChunk(admin, db, shop, apply(first));
  assert.equal(resumed.status, "complete");
  assert.equal(admin.writes, 11);
});
test("post-preview concurrent changes remain conflicts and same-value resume makes no extra write", async () => {
  const admin = api(),
    preview = await previewImport(
      admin,
      db,
      shop,
      exportValueCsv([row(201), row(202)]),
    );
  admin.state.set(row(201).ownerId, {
    value: "another editor",
    type: "single_line_text_field",
    compareDigest: "changed",
  });
  admin.state.set(row(202).ownerId, {
    value: "after",
    type: "single_line_text_field",
    compareDigest: "reconciled",
  });
  const done = await runImportChunk(admin, db, shop, apply(preview));
  assert.deepEqual(
    done.results.map((r) => r.status),
    ["conflict", "unchanged"],
  );
  assert.equal(admin.writes, 0);
});
test("atomic Shopify digest races remain conflicts and cannot enter failed-row retry", async () => {
  for (const code of ["STALE_OBJECT", "INVALID_COMPARE_DIGEST"]) {
    const admin = api();
    const preview = await previewImport(admin, db, shop, exportValueCsv([row(250)]));
    const original = admin.graphql;
    admin.graphql = async (query, options) => {
      if (query.includes("SetVsnValue")) {
        admin.state.set(row(250).ownerId, {
          value: "another editor", type: "single_line_text_field",
          compareDigest: "changed-after-precheck",
        });
        return { json: async () => ({ data: { metafieldsSet: {
          userErrors: [{ message: "Value changed", code }],
        } } }) };
      }
      return original(query, options);
    };
    const done = await runImportChunk(admin, db, shop, apply(preview));
    assert.equal(done.results[0].status, "conflict");
    assert.equal(done.results[0].code, code);
    assert.equal(admin.writes, 0);
    assert.equal(admin.state.get(row(250).ownerId).value, "another editor");
    await assert.rejects(retryImport(db, shop, {
      id: done.id, revision: done.revision,
      confirm: `RETRY:${done.id}:${done.inputHash}`,
    }), /failed rows/i);
  }
});
test("failed rows can retry while successful rows remain untouched", async () => {
  const admin = api(),
    preview = await previewImport(
      admin,
      db,
      shop,
      exportValueCsv([row(301), row(302)]),
    );
  admin.fail = true;
  const first = await runImportChunk(admin, db, shop, apply(preview));
  assert.deepEqual(
    first.results.map((r) => r.status),
    ["failed", "saved"],
  );
  const retry = await retryImport(db, shop, {
    id: first.id,
    revision: first.revision,
    confirm: `RETRY:${first.id}:${first.inputHash}`,
  });
  const final = await runImportChunk(admin, db, shop, apply(retry));
  assert.deepEqual(
    final.results.map((r) => r.status),
    ["saved", "saved"],
  );
  assert.equal(admin.writes, 2);
});
test("a lost ledger persistence after Shopify write reconciles safely on resume", async () => {
  const admin = api(),
    preview = await previewImport(admin, db, shop, exportValueCsv([row(401)]));
  let thrown = false;
  const failing = {
    metafieldJob: {
      ...db.metafieldJob,
      findFirst: (...args) => db.metafieldJob.findFirst(...args),
      updateMany: async (args) => {
        if (!thrown && args.data.resultsJson) {
          thrown = true;
          throw new Error("lost connection");
        }
        return db.metafieldJob.updateMany(args);
      },
    },
  };
  await assert.rejects(
    runImportChunk(admin, failing, shop, apply(preview)),
    /lost connection/,
  );
  const stored = await readJob(db, shop, preview.id);
  const final = await runImportChunk(admin, db, shop, {
    id: stored.id,
    revision: stored.revision,
    confirm: `APPLY:${stored.id}:${stored.inputHash}`,
  });
  assert.equal(final.results[0].status, "unchanged");
  assert.equal(admin.writes, 1);
});

test("customer redaction removes only matching legacy jobs for the authenticated shop", async () => {
  const otherShop = "unrelated.myshopify.com";
  const rowsJson = JSON.stringify([{
    ownerType: "CUSTOMER", ownerId: "gid://shopify/Customer/42",
    value: "legacy preview", valid: false,
  }]);
  for (const [id, jobShop, rows] of [
    ["redact-match", shop, rowsJson],
    ["redact-other-shop", otherShop, rowsJson],
    ["redact-unrelated", shop, JSON.stringify([row(999)])],
  ]) await db.metafieldJob.create({ data: {
    id, shop: jobShop, rowsJson: rows, inputHash: "legacy",
    expiresAt: new Date(Date.now() + 60000),
  } });
  assert.equal(await redactCustomerJobs(db, shop, {
    customer: { id: 42 }, orders_to_redact: [],
  }), 1);
  assert.equal(await db.metafieldJob.findUnique({ where: { id: "redact-match" } }), null);
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "redact-other-shop" } }));
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "redact-unrelated" } }));
});

test("email-only customer redaction removes matching snapshots without touching other shops", async () => {
  const match = JSON.stringify([{
    ownerType: "PRODUCT", ownerId: "gid://shopify/Product/900",
    value: "Contact NAME@example.com", valid: true,
  }]);
  const unrelated = JSON.stringify([{
    ownerType: "PRODUCT", ownerId: "gid://shopify/Product/901",
    value: "No personal contact", valid: true,
  }]);
  for (const [id, jobShop, rowsJson] of [
    ["email-match", shop, match],
    ["email-other-shop", "unrelated.myshopify.com", match],
    ["email-unrelated", shop, unrelated],
  ]) await db.metafieldJob.create({ data: {
    id, shop: jobShop, rowsJson, inputHash: "legacy",
    expiresAt: new Date(Date.now() + 60000),
  } });
  assert.equal(await redactCustomerJobs(db, shop, {
    customer: { email: "name@example.com" }, orders_to_redact: [],
  }), 1);
  assert.equal(await db.metafieldJob.findUnique({ where: { id: "email-match" } }), null);
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "email-other-shop" } }));
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "email-unrelated" } }));
});

test("scheduled retention physically removes expired jobs across shops and preserves live jobs", async () => {
  const now = new Date();
  for (const [id, jobShop, expiresAt] of [
    ["expired-a", shop, new Date(now.getTime() - 1000)],
    ["expired-b", "unrelated.myshopify.com", now],
    ["not-expired", shop, new Date(now.getTime() + 60000)],
  ]) await db.metafieldJob.create({ data: {
    id, shop: jobShop, rowsJson: "[]", inputHash: "test", expiresAt,
  } });
  assert.equal(await purgeExpiredJobs(db, now), 2);
  assert.equal(await db.metafieldJob.findUnique({ where: { id: "expired-a" } }), null);
  assert.equal(await db.metafieldJob.findUnique({ where: { id: "expired-b" } }), null);
  assert.ok(await db.metafieldJob.findUnique({ where: { id: "not-expired" } }));
});

test("customer redaction also removes matching legacy result snapshots", async () => {
  await db.metafieldJob.create({ data: {
    id: "result-snapshot", shop, rowsJson: JSON.stringify([row(987)]),
    resultsJson: JSON.stringify([{ row: 1, error: "Contact NAME@example.com" }]),
    inputHash: "legacy", expiresAt: new Date(Date.now() + 60000),
  } });
  assert.equal(await redactCustomerJobs(db, shop, {
    customer: { email: "name@example.com" }, orders_to_redact: [],
  }), 1);
  assert.equal(await db.metafieldJob.findUnique({ where: { id: "result-snapshot" } }), null);
});

test("META-011 verified customer redaction removes malformed same-shop snapshots without blocking valid jobs", async () => {
  const target = "privacy-redaction-recovery.myshopify.com";
  const unrelatedShop = "privacy-redaction-unrelated.myshopify.com";
  const expiry = new Date(Date.now() + 60000);
  const fixtures = [
    ["privacy-corrupt-json", target, "{unclosed", "[]"],
    ["privacy-corrupt-result", target, "[]", "{unclosed"],
    ["privacy-corrupt-shape", target, "null", "[]"],
    ["privacy-corrupt-row", target, "[null]", "[]"],
    ["privacy-customer-match", target, JSON.stringify([
      { ownerType: "CUSTOMER", ownerId: "gid://shopify/Customer/42" },
    ]), "[]"],
    ["privacy-valid-unrelated", target, JSON.stringify([
      { ownerType: "PRODUCT", ownerId: "gid://shopify/Product/999", value: "No personal data" },
    ]), "[]"],
    ["privacy-corrupt-other-shop", unrelatedShop, "{unclosed", "[]"],
  ];
  await db.metafieldJob.createMany({
    data: fixtures.map(([id, jobShop, rowsJson, resultsJson]) => ({
      id, shop: jobShop, rowsJson, resultsJson,
      inputHash: "legacy", expiresAt: expiry,
    })),
  });
  await assert.rejects(
    redactCustomerJobs(db, target, {
      customer: { id: 42 }, orders_to_redact: { malformed: true },
    }),
    /Invalid redaction order IDs/,
  );
  assert.equal(await db.metafieldJob.count({ where: { shop: target } }), 6);
  const removed = await redactCustomerJobs(db, target, {
    customer: { id: 42 }, orders_to_redact: [],
  });
  assert.equal(removed, 5);
  assert.ok(await db.metafieldJob.findUnique({
    where: { id: "privacy-valid-unrelated" },
  }));
  assert.ok(await db.metafieldJob.findUnique({
    where: { id: "privacy-corrupt-other-shop" },
  }));
  for (const id of fixtures.slice(0, 5).map(([id]) => id))
    assert.equal(await db.metafieldJob.findUnique({ where: { id } }), null, id);
});

test("META-011 malformed redaction order scope fails before reading or deleting retained jobs", async () => {
  let reads = 0;
  let deletes = 0;
  const fake = { metafieldJob: {
    findMany: async () => { reads++; return [{ id: "unreadable", rowsJson: "{" }]; },
    deleteMany: async () => { deletes++; return { count: 1 }; },
  } };
  const invalid = [
    { orders_to_redact: ["not-an-id"] },
    { orders_to_redact: ["gid://shopify/Order/44"] },
    { orders_to_redact: [{ id: 44 }] },
    { orders_to_redact: [null] },
    { orders_to_redact: [true] },
    { orders_to_redact: Array(1001).fill("42") },
    { orders_to_redact: "42" },
  ];
  for (const bad of invalid) {
    await assert.rejects(
      redactCustomerJobs(fake, shop, { customer: {}, ...bad }),
      /Invalid redaction order IDs/,
    );
  }
  assert.equal(reads, 0);
  assert.equal(deletes, 0);
});

test("META-011 a validated order-only redaction can remove its matching job and not other shops", async () => {
  const isolate = "order-only-redaction.myshopify.com";
  const second = "order-only-other.myshopify.com";
  await db.metafieldJob.createMany({ data: [
    {
      id: "redact-order-17", shop: isolate, inputHash: "scope",
      rowsJson: JSON.stringify([{ ownerType: "ORDER", ownerId: "gid://shopify/Order/17", valid: true }]),
      expiresAt: new Date(Date.now()+60000),
    },
    {
      id: "redact-order-other", shop: second, inputHash: "scope",
      rowsJson: JSON.stringify([{ ownerType: "ORDER", ownerId: "gid://shopify/Order/17", valid: true }]),
      expiresAt: new Date(Date.now()+60000),
    },
  ]});
  assert.equal(await redactCustomerJobs(db, isolate, {
    customer: {}, orders_to_redact: [17],
  }), 1);
  assert.equal(await db.metafieldJob.findUnique({where:{id:"redact-order-17"}}),null);
  assert.ok(await db.metafieldJob.findUnique({where:{id:"redact-order-other"}}));
});

test("large plans parse bigger CSV files while the default stays at 100 rows", () => {
  const rows = exportValueCsv(Array.from({ length: 101 }, (_, i) => row(i)));
  assert.throws(() => parseImportCsv(rows), /100/);
  assert.equal(parseImportCsv(rows, 500).length, 101);
  assert.throws(
    () => parseImportCsv(exportValueCsv(Array.from({ length: 501 }, (_, i) => row(i))), 500),
    /500/,
  );
});

test("large previews validate in chunks, keep whole-file duplicates and block apply until ready", async () => {
  const admin = api(),
    business = PLAN_BY_ID["business-plan"],
    count = PREVIEW_CHUNK * 2 + 7,
    items = Array.from({ length: count }, (_, i) => row(5000 + i));
  items.push(row(5000)); // duplicate of the first row, beyond the first chunk
  let job = await previewImport(admin, db, shop, exportValueCsv(items), business);
  assert.equal(job.status, "validating");
  assert.equal(job.cursor, PREVIEW_CHUNK);
  assert.equal(job.rows[PREVIEW_CHUNK].pending, true);
  await assert.rejects(
    runImportChunk(admin, db, shop, apply(job), business),
    /still validating|finishes validating/,
  );
  let calls = 1;
  while (job.status === "validating") {
    job = await validatePreviewChunk(admin, db, shop, { id: job.id, revision: job.revision }, business);
    calls++;
  }
  assert.equal(calls, Math.ceil((count + 1) / PREVIEW_CHUNK));
  assert.equal(job.status, "preview");
  assert.equal(job.cursor, 0);
  assert.equal(job.rows.length, count + 1);
  assert.ok(job.rows.slice(0, count).every((r) => r.valid && !r.pending));
  assert.equal(job.rows.at(-1).valid, false);
  assert.match(job.rows.at(-1).error, /Duplicate/);
  assert.equal(admin.writes, 0);
  await db.metafieldJob.delete({ where: { id: job.id } });
});

test("plan import limits still reject oversized files before any Shopify read", async () => {
  const admin = api();
  await assert.rejects(
    previewImport(
      admin,
      db,
      shop,
      exportValueCsv(Array.from({ length: 21 }, (_, i) => row(9000 + i))),
      PLAN_BY_ID["growth-plan"],
    ),
    /Growth allows 20/,
  );
});

test("re-importing the same file updates in place: no second write and no duplicate value", async () => {
  const admin = api(),
    csv = exportValueCsv([row(7001, "first"), row(7002, "second")]);
  const first = await previewImport(admin, db, shop, csv);
  const done = await runImportChunk(admin, db, shop, apply(first));
  assert.deepEqual(done.results.map((r) => r.status), ["saved", "saved"]);
  assert.equal(admin.writes, 2);
  // Same file again: values already match, so nothing is written.
  const again = await previewImport(admin, db, shop, csv);
  const redo = await runImportChunk(admin, db, shop, apply(again));
  assert.deepEqual(redo.results.map((r) => r.status), ["unchanged", "unchanged"]);
  assert.equal(admin.writes, 2);
  // A changed value replaces the existing one for that product and key.
  const changed = await previewImport(admin, db, shop, exportValueCsv([row(7001, "updated")]));
  assert.equal(changed.rows[0].before, "first");
  await runImportChunk(admin, db, shop, apply(changed));
  assert.equal(admin.state.get("gid://shopify/Product/7001").value, "updated");
  assert.equal(admin.writes, 3);
  for (const job of [first, again, changed])
    await db.metafieldJob.delete({ where: { id: job.id } });
});

test("META-011 apply confirmation is bound to the exact preview and cannot transfer to another job", () => {
  const consent = { id: "job-a", inputHash: "snapshot-a" };
  const job = { ...consent, revision: 1, status: "preview" };
  assert.deepEqual(importApplyInput(job, consent), {
    action: "apply", id: "job-a", revision: 1, confirm: "APPLY:job-a:snapshot-a",
  });
  assert.deepEqual(importApplyInput({ ...job, revision: 4, status: "paused" }, consent), {
    action: "apply", id: "job-a", revision: 4, confirm: "APPLY:job-a:snapshot-a",
  });
  for (const changed of [
    null, { ...job, id: "job-b" }, { ...job, inputHash: "snapshot-b" },
    { ...job, status: "validating" }, { ...job, status: "complete" },
    { ...job, status: "cancelled" }, { ...job, revision: -1 },
    { ...job, revision: "4" },
  ]) assert.equal(importApplyInput(changed, consent), null);
  assert.equal(importApplyInput(job, null), null);
});


test("META-011 malformed customer redaction identifiers cannot authorize snapshot deletion", async () => {
  let reads = 0;
  let deletes = 0;
  const fake = { metafieldJob: {
    findMany: async () => { reads++; return [{ id: "unreadable", rowsJson: "{" }]; },
    deleteMany: async () => { deletes++; return { count: 1 }; },
  } };
  for (const payload of [
    { customer: { id: [42] } },
    { customer: { id: Number.MAX_SAFE_INTEGER + 1 } },
    { customer: { id: 0 } },
    { orders_to_redact: [[42]] },
    { orders_to_redact: [Number.MAX_SAFE_INTEGER + 1] },
    { customer: { email: ["name@example.com"] } },
    { customer: { email: "not an email" } },
    { customer: { phone: "-------" } },
    { customer: { phone: ["+123456789"] } },
  ]) await assert.rejects(redactCustomerJobs(fake, shop, payload), /Invalid (redaction|privacy)/);
  assert.equal(await redactCustomerJobs(fake, shop, { customer: {} }), 0);
  assert.equal(reads, 0);
  assert.equal(deletes, 0);
});

test("META-011 import deep links preserve embedded context without leaking selection into list requests", () => {
  const search = "?host=embedded&shop=shop.myshopify.com&id=old-job&export=before";
  const list = new URL(importApiUrl(search), "https://example.test");
  assert.equal(list.pathname, "/app/api/bulk");
  assert.equal(list.searchParams.get("host"), "embedded");
  assert.equal(list.searchParams.get("shop"), "shop.myshopify.com");
  assert.equal(list.searchParams.has("id"), false);
  assert.equal(list.searchParams.has("export"), false);
  const detail = new URL(importApiUrl(search, { id: "selected-job" }), "https://example.test");
  assert.equal(detail.searchParams.get("id"), "selected-job");
  assert.equal(detail.searchParams.has("export"), false);
  const download = new URL(importApiUrl(search, { id: "selected-job", export: "after" }), "https://example.test");
  assert.equal(download.searchParams.get("export"), "after");
});

test("META-011 malformed import job identities fail before any database read", async () => {
  let reads = 0;
  const fake = { metafieldJob: {
    findFirst: async () => { reads++; return null; },
  } };
  for (const id of [undefined, null, "", " ", 42, ["job"], {}, "x".repeat(257)]) {
    await assert.rejects(readJob(fake, shop, id), /valid import job ID/);
    await assert.rejects(validatePreviewChunk(api(), fake, shop, { id }), /valid import job ID/);
    await assert.rejects(runImportChunk(api(), fake, shop, { id }), /valid import job ID/);
    await assert.rejects(retryImport(fake, shop, { id }), /valid import job ID/);
  }
  assert.equal(reads, 0);
  await assert.rejects(readJob(fake, shop, "real-job"), /not found/);
  assert.equal(reads, 1);
});

test("META-011 apply and retry reject coercible revision values without claiming or writing", async () => {
  const admin = api();
  const preview = await previewImport(admin, db, shop, exportValueCsv([row(98231)]));
  try {
    for (const revision of [String(preview.revision), [preview.revision], null, true, undefined]) {
      await assert.rejects(runImportChunk(admin, db, shop, { ...apply(preview), revision }), /confirm/);
    }
    assert.equal(admin.writes, 0);
    assert.equal((await readJob(db, shop, preview.id)).revision, preview.revision);
    admin.fail = true;
    const completed = await runImportChunk(admin, db, shop, apply(preview));
    assert.equal(completed.results[0].status, "failed");
    const retry = { id: completed.id, confirm: `RETRY:${completed.id}:${completed.inputHash}` };
    for (const revision of [String(completed.revision), [completed.revision], null, true, undefined])
      await assert.rejects(retryImport(db, shop, { ...retry, revision }), /Confirm retry/);
    assert.equal((await readJob(db, shop, preview.id)).revision, completed.revision);
    const resumed = await retryImport(db, shop, { ...retry, revision: completed.revision });
    assert.equal(resumed.status, "paused");
  } finally {
    await db.metafieldJob.delete({ where: { id: preview.id } });
  }
});

test("META-011 import removal requires the reviewed revision, shop and an inactive lease", async () => {
  const isolated = "removal-test.myshopify.com";
  const admin = api();
  const preview = await previewImport(admin, db, isolated, exportValueCsv([row(98232)]));
  const input = { id: preview.id, revision: preview.revision, confirm: `REMOVE_JOB:${preview.id}` };
  try {
    for (const revision of [undefined, String(preview.revision), [preview.revision], preview.revision + 1])
      await assert.rejects(removeImportJob(db, isolated, { ...input, revision }), /confirm removal/);
    await assert.rejects(removeImportJob(db, isolated, { ...input, confirm: "wrong" }), /confirm removal/);
    await assert.rejects(removeImportJob(db, shop, input), /not found/);
    await db.metafieldJob.update({ where: { id: preview.id }, data: { revision: { increment: 1 } } });
    await assert.rejects(removeImportJob(db, isolated, input), /confirm removal/);
    const current = { ...input, revision: preview.revision + 1 };
    await db.metafieldJob.update({ where: { id: preview.id }, data: {
      lockUntil: new Date(Date.now() + 120000), lockToken: "test-active",
    } });
    await assert.rejects(removeImportJob(db, isolated, current), /active chunk/);
    // Simulate a lease appearing between the first read and the conditional delete.
    await db.metafieldJob.update({ where: { id: preview.id }, data: { lockUntil: null, lockToken: null } });
    const racing = { metafieldJob: {
      findFirst: (args) => db.metafieldJob.findFirst(args),
      deleteMany: async (args) => {
        await db.metafieldJob.update({ where: { id: preview.id }, data: {
          lockUntil: new Date(Date.now() + 120000), lockToken: "test-racing",
        } });
        return db.metafieldJob.deleteMany(args);
      },
    } };
    await assert.rejects(removeImportJob(racing, isolated, current), /Job changed/);
    assert.ok(await readJob(db, isolated, preview.id));
    await db.metafieldJob.update({ where: { id: preview.id }, data: {
      lockUntil: new Date(Date.now() - 1000), lockToken: "test-expired",
    } });
    assert.equal(await removeImportJob(db, isolated, current), preview.id);
    await assert.rejects(readJob(db, isolated, preview.id), /not found/);
    assert.equal(admin.writes, 0);
  } finally {
    await db.metafieldJob.deleteMany({ where: { id: preview.id, shop: isolated } });
  }
});

test("META-011 validation chunks require exact revision and recheck current plan before Shopify reads", async () => {
  const target = "preview-revision-test.myshopify.com";
  const admin = api();
  const business = PLAN_BY_ID["business-plan"];
  const job = await previewImport(admin, db, target,
    exportValueCsv(Array.from({ length: PREVIEW_CHUNK + 1 }, (_, i) => row(99300 + i))), business);
  try {
    assert.equal(job.status, "validating");
    let reads = 0;
    const tracking = { graphql: (...args) => { reads++; return admin.graphql(...args); } };
    for (const revision of [undefined, String(job.revision), job.revision - 1])
      await assert.rejects(validatePreviewChunk(tracking, db, target, { id: job.id, revision }, business), /Preview changed/);
    await assert.rejects(validatePreviewChunk(tracking, db, target,
      { id: job.id, revision: job.revision }, PLAN_BY_ID["growth-plan"]), /Growth allows 20/);
    assert.equal(reads, 0);
    assert.equal((await readJob(db, target, job.id)).revision, job.revision);
    const done = await validatePreviewChunk(tracking, db, target, { id: job.id, revision: job.revision }, business);
    assert.equal(done.status, "preview");
    const count = reads;
    await assert.rejects(validatePreviewChunk(tracking, db, target,
      { id: job.id, revision: job.revision }, business), /Preview changed/);
    assert.equal(reads, count);
    assert.equal(admin.writes, 0);
  } finally {
    await db.metafieldJob.deleteMany({ where: { id: job.id, shop: target } });
  }
});

test("META-011 corrupt saved result snapshots and cursor fail before import claims or Shopify writes", async () => {
  const target = "bad-result-test.myshopify.com";
  const admin = api();
  const job = await previewImport(admin, db, target, exportValueCsv([row(99400)]));
  try {
    for (const data of [
      { resultsJson: "{" }, { resultsJson: "[null]" }, { resultsJson: "[{},{}]" },
      { resultsJson: "[]", cursor: -1 }, { resultsJson: "[]", cursor: 2 },
    ]) {
      await db.metafieldJob.update({ where: { id: job.id }, data });
      await assert.rejects(runImportChunk(admin, db, target, apply(job)), /snapshots are unreadable/);
      const stored = await readJob(db, target, job.id);
      assert.equal(stored.status, "preview");
      assert.equal(stored.lockToken, null);
      assert.equal(stored.revision, job.revision);
    }
    assert.equal(admin.writes, 0);
  } finally {
    await db.metafieldJob.deleteMany({ where: { id: job.id, shop: target } });
  }
});

test("META-011 automatic chunks skip duplicate and stale revisions without blocking a fresh revision", () => {
  const job = { id: "job", revision: 3 };
  const key = importChunkKey("validate", job);
  assert.equal(canAutoSubmitImportChunk("validate", job, null, null), true);
  assert.equal(canAutoSubmitImportChunk("validate", job, key, null), false);
  assert.equal(canAutoSubmitImportChunk("validate", job, null, { ...job, revision: 4 }), false);
  assert.equal(canAutoSubmitImportChunk("validate", { ...job, revision: 4 }, key, null), true);
  assert.equal(canAutoSubmitImportChunk("apply", job, null, { id: "other", revision: 8 }), true);
  assert.equal(importChunkKey("preview", job), null);
});

test("META-011 all import rows can be reviewed by page, filter and identity without losing source result alignment", () => {
  const rows = Array.from({ length: 525 }, (_, i) => ({ row: i + 2, ownerId: "gid://shopify/Product/" + (i + 1),
    namespace: "custom", key: i === 524 ? "last_field" : "care", valid: i !== 500 }));
  const results = rows.map((row, i) => ({ row: row.row, status: i === 500 ? "invalid" : i === 524 ? "conflict" : i === 300 ? "failed" : "saved" }));
  const job = { rows, results, status: "complete", cursor: rows.length };
  const last = importReview(job, "all", "", 999, 50);
  assert.equal(last.page, 11);
  assert.equal(last.rows.length, 25);
  assert.equal(last.rows.at(-1).index, 524);
  assert.equal(last.rows.at(-1).result.status, "conflict");
  assert.equal(last.counts.saved, 522);
  assert.equal(importReview(job, "failed").rows[0].index, 300);
  assert.equal(importReview(job, "conflict", "LAST_FIELD").rows[0].row.row, 526);
  assert.equal(importReview(job, "invalid").rows[0].index, 500);
  assert.equal(importReview(job, "failed", "last_field").matchingCount, 0);
  assert.equal(importReview(job, "all", "", 1, 1000).rows.length, 50);
  assert.equal(importReview({ rows: [{ pending: true }, { valid: false }, { valid: true }], results: [] }).counts.validating, 1);
  assert.deepEqual(importJobProgress(job), { phase: "application", done: 525, total: 525, percent: 100 });
  assert.deepEqual(importJobProgress({ rows, cursor: 0, status: "preview" }), { phase: "review", done: 525, total: 525, percent: 100 });
  assert.deepEqual(importJobProgress({ rows, cursor: 50, status: "validating" }), { phase: "validation", done: 50, total: 525, percent: 9 });
});

test("META-011 lease observations expose no token and require a fresh review before resuming expired running jobs", async () => {
  const admin = api(), isolatedShop = "recovery-test.myshopify.com";
  const preview = await previewImport(admin, db, isolatedShop, exportValueCsv([row(9001)]));
  const future = new Date(Date.now() + 120000);
  await db.metafieldJob.update({ where: { id: preview.id }, data: {
    status: "running", lockToken: "test-private-token", lockUntil: future,
  } });
  const active = publicJob(await readJob(db, isolatedShop, preview.id));
  assert.deepEqual(active.lease, { active: true, expiresAt: future.toISOString() });
  assert.equal(Object.hasOwn(active, "lockToken"), false);
  assert.equal(JSON.stringify(active).includes("test-private-token"), false);
  assert.equal(importApplyInput(active, { id: active.id, inputHash: active.inputHash }), null);
  await assert.rejects(runImportChunk(admin, db, isolatedShop, apply(active)), /Another request/);
  assert.equal(admin.writes, 0);
  const expired = new Date(Date.now() - 1000);
  await db.metafieldJob.update({ where: { id: preview.id }, data: { lockUntil: expired } });
  const recovered = publicJob(await readJob(db, isolatedShop, preview.id));
  assert.equal(recovered.lease.active, false);
  assert.equal(importApplyInput(recovered, null), null);
  const input = importApplyInput(recovered, { id: recovered.id, inputHash: recovered.inputHash });
  assert.ok(input);
  const done = await runImportChunk(admin, db, isolatedShop, input);
  assert.equal(done.status, "complete");
  assert.equal(done.lease.active, false);
  assert.equal(admin.writes, 1);
  assert.deepEqual(importLeaseSnapshot({ lockUntil: expired }, expired), { active: false, expiresAt: expired.toISOString() });
  assert.throws(() => importLeaseSnapshot({ lockUntil: "bad" }), /unreadable/);
});

test("META-011 opt-in apply result patches reconstruct the exact persisted job without resending preview rows", async () => {
  const admin = api(), target = "compact-import-test.myshopify.com";
  const preview = await previewImport(admin, db, target,
    exportValueCsv(Array.from({ length: 11 }, (_, i) => row(98000 + i, "review-" + "x".repeat(500)))));
  const patch = await runImportChunk(admin, db, target, { ...apply(preview), transfer: "result-patch-v1" });
  assert.equal(patch.status, "paused");
  assert.equal(patch.resultPatch.items.length, 10);
  assert.equal(Object.hasOwn(patch, "rows"), false);
  assert.equal(Object.hasOwn(patch, "results"), false);
  const reconstructed = reconcileImportResult(preview, patch);
  assert.deepEqual(reconstructed, publicJob(await readJob(db, target, preview.id)));
  assert.ok(JSON.stringify(patch).length < JSON.stringify(reconstructed).length / 2);
  for (const bad of [
    { ...patch, id: "other" },
    { ...patch, inputHash: "changed" },
    { ...patch, revision: patch.revision + 1 },
    { ...patch, cursor: 9 },
    { ...patch, resultPatch: { ...patch.resultPatch, from: 1 } },
    { ...patch, resultPatch: { ...patch.resultPatch, totalResults: 11 } },
    { ...patch, resultPatch: { ...patch.resultPatch, items: [{ row: 999, status: "saved" }, ...patch.resultPatch.items.slice(1)] } },
  ]) assert.equal(reconcileImportResult(preview, bad), null);
  assert.equal(reconcileImportResult(null, patch), null);
  assert.equal(reconcileImportResult(reconstructed, patch), null);
  const final = await runImportChunk(admin, db, target, { ...apply(reconstructed), transfer: "result-patch-v1" });
  assert.equal(final.resultPatch.items.length, 1);
  assert.equal(final.status, "complete");
  const done = reconcileImportResult(reconstructed, final);
  assert.deepEqual(done, publicJob(await readJob(db, target, preview.id)));
  assert.equal(admin.writes, 11);
  assert.equal(latestImportSnapshot(preview.id, { ok: true, job: preview }, done), done);
  assert.equal(latestImportSnapshot(preview.id, { ok: false }, done), null);
  assert.equal(latestImportSnapshot("other", { ok: true, job: preview }, done), null);
  assert.equal(latestImportSnapshot(preview.id, { ok: true, job: done }, reconstructed), done);
  await db.metafieldJob.deleteMany({ where: { id: preview.id, shop: target } });
});

test("META-011 compact retry preserves already recorded successful outcomes beyond the current cursor", async () => {
  const admin = api(), target = "compact-retry-test.myshopify.com";
  const preview = await previewImport(admin, db, target, exportValueCsv([row(98100), row(98101)]));
  admin.fail = true;
  const failed = await runImportChunk(admin, db, target, apply(preview));
  assert.deepEqual(failed.results.map(r => r.status), ["failed", "saved"]);
  const retry = await retryImport(db, target, { id: failed.id, revision: failed.revision, confirm: "RETRY:" + failed.id + ":" + failed.inputHash });
  const result = await runImportChunk(admin, db, target, { ...apply(retry), transfer: "result-patch-v1" });
  const done = reconcileImportResult(retry, result);
  assert.deepEqual(done.results.map(r => r.status), ["saved", "saved"]);
  assert.deepEqual(done.results[1], failed.results[1]);
  assert.equal(admin.writes, 2);
  await db.metafieldJob.deleteMany({ where: { id: preview.id, shop: target } });
});

test("META-011 submission gate prevents duplicate preview and cross-action dispatch before busy render", () => {
  const gate = createImportSubmissionGate();
  const first = gate.reserve({ action: "preview", csv: "synthetic" }, null);
  assert.ok(first);
  assert.equal(gate.reserve({ action: "preview" }, null), null);
  assert.equal(gate.reserve({ action: "remove", id: "other" }, null), null);
  assert.equal(gate.release({ ...first }), false);
  assert.equal(gate.release(first), true);
  const base = { id: "job", revision: 3 };
  const second = gate.reserve({ action: "validate", id: base.id }, base);
  assert.equal(second.snapshot, base);
  assert.equal(gate.release(first), false);
  assert.equal(gate.pending, second);
  assert.equal(gate.release(second), true);
  assert.equal(gate.pending, null);
});

test("META-011 recovery scopes mutation failures and full snapshots to the requested job", () => {
  const base = { id: "job", inputHash: "reviewed", revision: 3, cursor: 0,
    rows: [{ row: 2 }], results: [] };
  const failure = { id: "job", action: "validate", message: "reload" };
  assert.equal(importFailureForJob(failure, base), true);
  assert.equal(importFailureForJob(failure, { id: "other" }), false);
  assert.equal(importFailureForJob({ id: null, action: "preview" }, base), false);
  assert.equal(importFailureForJob(null, base), false);
  const response = { ...base, revision: 4, cursor: 1, results: [{ row: 2, status: "saved" }] };
  assert.equal(reconcileImportResult(base, response), response);
  assert.equal(reconcileImportResult(base, { ...response, id: "other" }), null);
  assert.equal(reconcileImportResult(base, { ...response, revision: 2 }), null);
  assert.equal(reconcileImportResult(base, { ...response, inputHash: "different" }), null);
  assert.equal(reconcileImportResult(base, { ...response, rows: [] }), null);
  assert.equal(reconcileImportResult(base, { ...response, results: [{ row: 3, status: "saved" }] }), null);
  const validated = { ...base, revision: 4, inputHash: "validated" };
  assert.equal(reconcileImportResult(base, validated, "validate"), validated);
});
