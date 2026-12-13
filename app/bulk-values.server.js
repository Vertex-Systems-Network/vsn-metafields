import { createHash, randomUUID } from "node:crypto";
import { getDefinitions } from "./definitions.server.js";
import {
  validateValueInput,
  readResourceValue,
  verifyReferences,
  mutateValue,
} from "./metafield-values.server.js";
import { valuesEquivalent } from "./value-types.js";
import { parseImportCsv } from "./bulk-csv.js";
import { IMPORT_ROWS_PER_FILE } from "./billing-config.js";
import { parseRetainedJobRows } from "./retained-job-snapshots.js";
import { privacyNumericId, privacyContact } from "./privacy-identifiers.js";
import { assertPlanCount, assertListValue } from "./plan-limits.server.js";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const lifetime = 7 * 24 * 60 * 60 * 1000;
function checkedJobSnapshots(job) {
  let rows, results;
  try {
    rows = JSON.parse(job.rowsJson);
    results = JSON.parse(job.resultsJson);
  } catch {
    throw new RangeError("Saved import snapshots are unreadable. Recover the job before processing.");
  }
  if (!Array.isArray(rows) || !Array.isArray(results) ||
      rows.some((row) => !row || typeof row !== "object" || Array.isArray(row)) ||
      results.some((row) => !row || typeof row !== "object" || Array.isArray(row)) ||
      results.length > rows.length ||
      !Number.isSafeInteger(job.cursor) || job.cursor < 0 || job.cursor > rows.length)
    throw new RangeError("Saved import snapshots are unreadable. Recover the job before processing.");
  return { rows, results };
}

// Expose only the lease observation, never the internal lease token.
// A running job can survive a lost response or Worker interruption.
export function importLeaseSnapshot(job, now = new Date()) {
  const until = job.lockUntil == null ? null : new Date(job.lockUntil);
  if (until && !Number.isFinite(until.getTime()))
    throw new RangeError("Saved import lease is unreadable. Reload the job.");
  return {
    active: Boolean(until && until > now),
    expiresAt: until ? until.toISOString() : null,
  };
}
export function publicJob(job) {
  const { rows, results } = checkedJobSnapshots(job);
  return {
    id: job.id,
    status: job.status,
    inputHash: job.inputHash,
    revision: job.revision,
    cursor: job.cursor,
    createdAt: job.createdAt,
    expiresAt: job.expiresAt,
    lease: importLeaseSnapshot(job),
    rows,
    results,
  };
}
export async function readJob(db, shop, id) {
  if (typeof shop !== "string" || !shop.trim())
    throw new RangeError("A valid shop is required.");
  if (typeof id !== "string" || !id.trim() || id.length > 256)
    throw new RangeError("A valid import job ID is required.");
  const job = await db.metafieldJob.findFirst({
    where: { id, shop, expiresAt: { gt: new Date() } },
  });
  if (!job) throw new RangeError("Import job was not found or has expired.");
  if (hash(job.rowsJson) !== job.inputHash)
    throw new Error("Saved import preview failed integrity verification.");
  return job;
}
// Rows validated per preview request; each row costs 1–3 Shopify reads.
export const PREVIEW_CHUNK = 50;
const PREVIEW_TIME_BUDGET = 20000;
const snapshotLimit = (rows) => Math.max(512000, rows * 5120);

async function validatePreviewRow(admin, item, definitions, plan) {
  const row = {
    row: item.row,
    ownerType: item.ownerType,
    ownerId: item.ownerId,
    namespace: item.namespace,
    key: item.key,
    type: item.type,
    value: item.value,
  };
  try {
    if (item.parseError) throw new RangeError(item.parseError);
    if (!definitions.has(item.ownerType))
      definitions.set(item.ownerType, await getDefinitions(admin, item.ownerType));
    const definition = definitions
      .get(item.ownerType)
      .find((d) => d.namespace === item.namespace && d.key === item.key);
    if (!definition || definition.type !== item.type)
      throw new RangeError(
        "Definition or type does not match the selected resource.",
      );
    row.value = validateValueInput(
      item.ownerType,
      item.ownerId,
      definition,
      item.value,
    );
    if (plan) assertListValue(plan, definition.type, row.value);
    await verifyReferences(admin, definition.type, row.value);
    const before = await readResourceValue(
      admin,
      item.ownerType,
      item.ownerId,
      item.namespace,
      item.key,
    );
    row.before = before?.value ?? null;
    row.compareDigest = before?.compareDigest ?? null;
    row.valid = true;
    return row;
  } catch (error) {
    // Invalid input has no use after preview; do not persist raw CSV fields.
    return {
      row: item.row,
      valid: false,
      error: String(error.message || "Validation failed.").slice(0, 300),
    };
  }
}

export async function previewImport(admin, db, shop, csv, plan) {
  const input = parseImportCsv(
    csv,
    Math.min(Math.max(plan?.limits?.importRows ?? 100, 100), IMPORT_ROWS_PER_FILE),
  );
  if (plan)
    assertPlanCount(plan, "importRows", input.length, "rows per import job");
  await db.metafieldJob.deleteMany({
    where: { shop, expiresAt: { lt: new Date() } },
  });
  if ((await db.metafieldJob.count({ where: { shop } })) >= 20)
    throw new RangeError(
      "Keep at most 20 import jobs. Remove an old job first.",
    );
  // Duplicates are decided over the whole file before chunked validation.
  const identities = new Set();
  const pending = input.map((item) => {
    const identity = `${item.ownerId}:${item.namespace}:${item.key}`;
    const duplicate = !item.parseError && identities.has(identity);
    identities.add(identity);
    return {
      ...item,
      pending: true,
      ...(duplicate && { parseError: "Duplicate field/resource in this job." }),
    };
  });
  const encoded = JSON.stringify(pending);
  const job = await db.metafieldJob.create({
    data: {
      id: randomUUID(),
      shop,
      status: "validating",
      rowsJson: encoded,
      inputHash: hash(encoded),
      expiresAt: new Date(Date.now() + lifetime),
    },
  });
  return validatePreviewChunk(admin, db, shop, { id: job.id, revision: job.revision }, plan);
}

export async function validatePreviewChunk(admin, db, shop, input, plan) {
  const job = await readJob(db, shop, input.id);
  if (!Number.isSafeInteger(input.revision) || input.revision !== job.revision)
    throw new RangeError("Preview changed; reload the job.");
  if (job.status !== "validating") return publicJob(job);
  const { rows } = checkedJobSnapshots(job);
  if (plan) {
    assertPlanCount(plan, "importRows", rows.length, "rows per import job");
    for (const row of rows.filter((item) => item.valid))
      assertListValue(plan, row.type, row.value);
  }
  const definitions = new Map(),
    start = Date.now();
  let cursor = job.cursor;
  const stopAt = Math.min(rows.length, cursor + PREVIEW_CHUNK);
  for (; cursor < stopAt; cursor++) {
    rows[cursor] = await validatePreviewRow(admin, rows[cursor], definitions, plan);
    if (Date.now() - start > PREVIEW_TIME_BUDGET) {
      cursor++;
      break;
    }
  }
  const done = cursor >= rows.length;
  const encoded = JSON.stringify(rows);
  if (new TextEncoder().encode(encoded).length > snapshotLimit(rows.length))
    throw new RangeError("Preview snapshots are too large. Use a smaller job.");
  const updated = await db.metafieldJob.updateMany({
    where: { id: job.id, shop, revision: job.revision, status: "validating" },
    data: {
      rowsJson: encoded,
      inputHash: hash(encoded),
      status: done ? "preview" : "validating",
      cursor: done ? 0 : cursor,
      revision: { increment: 1 },
    },
  });
  if (updated.count !== 1)
    throw new RangeError("Preview changed; reload the job.");
  return publicJob(await readJob(db, shop, job.id));
}
export async function runImportChunk(admin, db, shop, input, plan) {
  const job = await readJob(db, shop, input.id);
  const { rows, results } = checkedJobSnapshots(job);
  if (plan) {
    assertPlanCount(plan, "importRows", rows.length, "rows per import job");
    for (const row of rows.filter((r) => r.valid))
      assertListValue(plan, row.type, row.value);
  }
  if (job.status === "validating")
    throw new RangeError("Wait until the preview finishes validating.");
  if (
    input.confirm !== `APPLY:${job.id}:${job.inputHash}` ||
    !Number.isSafeInteger(input.revision) || input.revision !== job.revision
  )
    throw new RangeError("Reload and confirm the exact import preview.");
  if (["complete", "cancelled"].includes(job.status)) return publicJob(job);
  if (!["preview", "paused", "running"].includes(job.status))
    throw new RangeError("Import is not runnable.");
  const token = randomUUID(),
    now = new Date();
  const claim = await db.metafieldJob.updateMany({
    where: {
      id: job.id,
      shop,
      revision: job.revision,
      OR: [{ lockUntil: null }, { lockUntil: { lte: now } }],
    },
    data: {
      status: "running",
      lockToken: token,
      lockUntil: new Date(Date.now() + 120000),
      revision: { increment: 1 },
    },
  });
  if (claim.count !== 1)
    throw new RangeError(
      "Another request is processing this import. Reload its status.",
    );
  let cursor = job.cursor,
    revision = job.revision + 1;
  const persist = async (status) => {
    const updated = await db.metafieldJob.updateMany({
      where: { id: job.id, shop, revision, lockToken: token },
      data: {
        resultsJson: JSON.stringify(results),
        cursor,
        status,
        revision: { increment: 1 },
        lockUntil: status === "running" ? new Date(Date.now() + 120000) : null,
        lockToken: status === "running" ? token : null,
      },
    });
    if (updated.count !== 1)
      throw new Error("Import lease changed; reload before resuming.");
    revision++;
  };
  const stopAt = Math.min(rows.length, cursor + 10),
    start = Date.now();
  try {
    for (; cursor < stopAt; ) {
      const row = rows[cursor];
      let result;
      if (results[cursor] && results[cursor].status !== "failed")
        result = results[cursor];
      else if (!row.valid)
        result = { row: row.row, status: "invalid", error: row.error };
      else {
        try {
          // Reload definitions/references immediately before each write to detect drift.
          const definition = (await getDefinitions(admin, row.ownerType)).find(
            (d) =>
              d.namespace === row.namespace &&
              d.key === row.key &&
              d.type === row.type,
          );
          if (!definition)
            throw new RangeError("Definition changed since preview.");
          validateValueInput(row.ownerType, row.ownerId, definition, row.value);
          await verifyReferences(admin, row.type, row.value);
          const current = await readResourceValue(
            admin,
            row.ownerType,
            row.ownerId,
            row.namespace,
            row.key,
          );
          if (
            current?.type === row.type &&
            valuesEquivalent(row.type, current.value, row.value)
          ) {
            result = {
              row: row.row,
              status: "unchanged",
              compareDigest: current.compareDigest,
            };
          } else if ((current?.compareDigest ?? null) !== row.compareDigest) {
            result = {
              row: row.row,
              status: "conflict",
              error: "Value changed after preview; no write was made.",
            };
          } else {
            const saved = await mutateValue(admin, {
              action: "set",
              ownerId: row.ownerId,
              definition,
              value: row.value,
              compareDigest: row.compareDigest,
            });
            result = saved.ok
              ? {
                  row: row.row,
                  status: "saved",
                  compareDigest: saved.metafield.compareDigest,
                }
              : {
                  row: row.row,
                  status: ["STALE_OBJECT", "INVALID_COMPARE_DIGEST"].includes(
                    saved.code,
                  )
                    ? "conflict"
                    : "failed",
                  error: saved.error,
                  code: saved.code,
                };
          }
        } catch (error) {
          result = {
            row: row.row,
            status: "failed",
            error: String(error.message || "Write failed.").slice(0, 300),
          };
        }
      }
      results[cursor] = result;
      cursor++;
      await persist("running");
      if (Date.now() - start > 20000) break;
    }
    await persist(cursor === rows.length ? "complete" : "paused");
  } catch (error) {
    // A lost HTTP result can be safely reconciled on resume through value/digest checks.
    await db.metafieldJob.updateMany({
      where: { id: job.id, shop, lockToken: token },
      data: { status: "paused", lockToken: null, lockUntil: null },
    });
    throw error;
  }
  const latest = publicJob(await readJob(db, shop, job.id));
  // Only opt-in clients can receive a patch. A concurrent readback revision,
  // changed preview, or unexpected cursor falls back to the full snapshot.
  if (input.transfer === "result-patch-v1" &&
      latest.revision === revision && latest.inputHash === job.inputHash &&
      latest.cursor === cursor && cursor > job.cursor && cursor - job.cursor <= 10 &&
      ["paused", "complete"].includes(latest.status) && !latest.lease.active) {
    const { rows: snapshotRows, results: snapshotResults, ...metadata } = latest;
    return {
      ...metadata,
      resultPatch: {
        baseRevision: job.revision,
        from: job.cursor,
        totalRows: snapshotRows.length,
        totalResults: snapshotResults.length,
        items: snapshotResults.slice(job.cursor, cursor),
      },
    };
  }
  return latest;
}
export async function retryImport(db, shop, input) {
  const job = await readJob(db, shop, input.id);
  const { results } = checkedJobSnapshots(job);
  if (
    job.status !== "complete" ||
    !Number.isSafeInteger(input.revision) || input.revision !== job.revision ||
    input.confirm !== `RETRY:${job.id}:${job.inputHash}`
  )
    throw new RangeError("Confirm retry of this completed job.");
  const first = results.findIndex((r) => r.status === "failed");
  if (first < 0)
    throw new RangeError(
      "No failed rows to retry. Conflicts require a fresh preview.",
    );
  const now = new Date();
  if (importLeaseSnapshot(job, now).active)
    throw new RangeError("Wait until the active chunk finishes.");
  // Preserve previous successful/invalid/conflict outcomes when walking from the first failure.
  const changed = await db.metafieldJob.updateMany({
    where: {
      id: job.id, shop, revision: job.revision, status: "complete",
      OR: [{ lockUntil: null }, { lockUntil: { lte: now } }],
    },
    data: {
      status: "paused",
      cursor: first,
      revision: { increment: 1 },
    },
  });
  if (changed.count !== 1) throw new RangeError("Job changed. Reload.");
  return publicJob(await readJob(db, shop, job.id));
}

// Remove only the exact reviewed revision, never an active import lease.
export async function removeImportJob(db, shop, input) {
  const job = await readJob(db, shop, input.id);
  if (input.confirm !== `REMOVE_JOB:${job.id}` ||
      !Number.isSafeInteger(input.revision) || input.revision !== job.revision)
    throw new RangeError("Reload and confirm removal of the saved import log.");
  const now = new Date();
  if (job.lockUntil && job.lockUntil > now)
    throw new RangeError("Wait until the active chunk finishes.");
  const deleted = await db.metafieldJob.deleteMany({
    where: {
      id: job.id,
      shop,
      revision: job.revision,
      expiresAt: { gt: now },
      OR: [{ lockUntil: null }, { lockUntil: { lte: now } }],
    },
  });
  if (deleted.count !== 1) throw new RangeError("Job changed; reload.");
  return job.id;
}

export async function purgeExpiredJobs(db, now = new Date()) {
  const result = await db.metafieldJob.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return result.count;
}

// Older previews might contain identifiers or contact text, including in invalid rows.
// Remove the whole matching job so preview and result snapshots disappear together.
export async function redactCustomerJobs(db, shop, payload) {
  const rawCustomerId = payload?.customer?.id;
  const customerId = privacyNumericId(rawCustomerId);
  if (rawCustomerId != null && !customerId)
    throw new RangeError("Invalid redaction customer ID.");
  const orderList = payload?.orders_to_redact ?? [];
  // Validate signed webhook scope *before* touching retained snapshots.
  // Stringifying malformed IDs could otherwise treat an invalid scope as
  // authorization to remove unrelated unreadable legacy snapshots.
  if (!Array.isArray(orderList) || orderList.length > 1000 ||
      orderList.some((id) => !privacyNumericId(id)))
    throw new RangeError("Invalid redaction order IDs.");
  const orders = new Set(orderList.map(String));
  const email = privacyContact(payload?.customer?.email, "email");
  const phone = privacyContact(payload?.customer?.phone, "phone");
  const hasPhone = Boolean(phone);
  if (!customerId && orders.size === 0 && !email && !hasPhone)
    return 0;
  const customerGid = `gid://shopify/Customer/${customerId}`;
  const orderGids = new Set([...orders].map((id) => `gid://shopify/Order/${id}`));
  const jobs = await db.metafieldJob.findMany({
    where: { shop },
    select: { id: true, rowsJson: true, resultsJson: true },
  });
  let removed = 0;
  for (const job of jobs) {
    const rows = parseRetainedJobRows(job);
    // No reliable inspection is possible for a corrupted legacy snapshot.
    // After verified Shopify customer redaction, remove that shop's unreadable
    // snapshot conservatively rather than block erasure of other matching jobs.
    if (rows === null) {
      const deleted = await db.metafieldJob.deleteMany({
        where: { id: job.id, shop },
      });
      removed += deleted.count;
      continue;
    }
    if (!rows.some((row) => {
      const snapshot = JSON.stringify(row).toLowerCase();
      return (row.ownerType === "CUSTOMER" && row.ownerId === customerGid) ||
        (row.ownerType === "ORDER" && orderGids.has(row.ownerId)) ||
        (email && snapshot.includes(email)) ||
        (hasPhone && snapshot.includes(phone.toLowerCase()));
    })) continue;
    const result = await db.metafieldJob.deleteMany({ where: { id: job.id, shop } });
    removed += result.count;
  }
  return removed;
}
