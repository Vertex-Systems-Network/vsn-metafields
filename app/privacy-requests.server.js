import { createHash } from "node:crypto";
import { parseRetainedJobRows } from "./retained-job-snapshots.js";

import { privacyNumericId as numericId, privacyContact } from "./privacy-identifiers.js";
const thirtyDays = 30 * 24 * 60 * 60 * 1000;

// Historical requests may contain malformed ordersJson after partial writes or
// legacy migrations. Treat those IDs as unreadable, never as "no orders".
export function parseStoredPrivacyOrderIds(ordersJson) {
  try {
    const orders = JSON.parse(ordersJson);
    if (!Array.isArray(orders) || orders.length > 1000 ||
        orders.some((id) => !numericId(id))) return null;
    return orders.map((id) => String(id));
  } catch {
    return null;
  }
}

// Shopify CLI's signed sample may have a placeholder shop_domain.
// Acknowledge a test-only mismatch without creating a merchant request.
export function isSyntheticShopMismatch(shop, payload, testHeader) {
  return testHeader === "true" && Boolean(shop) && payload?.shop_domain !== shop;
}

export function parseDataRequest(shop, payload) {
  if (!shop || payload?.shop_domain !== shop) throw new RangeError("Shop mismatch.");
  const requestId = numericId(payload?.data_request?.id);
  if (!requestId) throw new RangeError("Missing data request ID.");
  const rawCustomerId = payload?.customer?.id;
  const customerId = numericId(rawCustomerId) || null;
  if (rawCustomerId != null && !customerId)
    throw new RangeError("Invalid data request customer ID.");
  const email = privacyContact(payload?.customer?.email, "email");
  const phone = privacyContact(payload?.customer?.phone, "phone");
  const orders = payload?.orders_requested ?? [];
  if (!Array.isArray(orders) || orders.length > 1000 || orders.some((id) => !numericId(id)))
    throw new RangeError("Invalid order IDs.");
  return {
    id: `${shop}:${requestId}`,
    shop,
    customerId,
    customerEmail: email || null,
    customerPhone: phone || null,
    ordersJson: JSON.stringify(orders.map(String)),
  };
}

export async function recordDataRequest(db, shop, payload) {
  const data = parseDataRequest(shop, payload);
  // A duplicate delivery cannot reopen an already completed request.
  return db.privacyRequest.upsert({
    where: { id: data.id },
    create: data,
    update: {},
  });
}

export function unreadableJobIds(jobs) {
  return jobs.filter((job) => parseRetainedJobRows(job) === null).map((job) => job.id);
}

export function matchingJobIds(request, jobs) {
  const customerGid = request.customerId ? `gid://shopify/Customer/${request.customerId}` : null;
  const orderGids = new Set((parseStoredPrivacyOrderIds(request.ordersJson) || [])
    .map((id) => `gid://shopify/Order/${id}`));
  const email = request.customerEmail?.toLowerCase();
  const phone = request.customerPhone?.toLowerCase();
  return jobs.filter((job) => {
    const rows = parseRetainedJobRows(job);
    if (!rows) return false; // separately flagged as unreadable, never silently excluded
    return rows.some((row) => {
      const text = JSON.stringify(row).toLowerCase();
      return (customerGid && row.ownerType === "CUSTOMER" && row.ownerId === customerGid) ||
        (row.ownerType === "ORDER" && orderGids.has(row.ownerId)) ||
        (email && text.includes(email)) ||
        (phone && text.includes(phone));
    });
  }).map((job) => job.id);
}

// Hash exact retained snapshot bytes, independently of query ordering.
function retainedReviewDigest(jobs) {
  const digest = createHash("sha256");
  for (const job of [...jobs].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    digest.update(JSON.stringify([job.id, job.rowsJson, job.resultsJson]));
  }
  return digest.digest("hex");
}

function privacyReviewVersion(request, retainedDigest) {
  const digest = createHash("sha256").update(JSON.stringify([
    request.id, request.customerId, request.customerEmail, request.customerPhone,
    request.ordersJson, retainedDigest,
  ])).digest("hex");
  return `${request.updatedAt.toISOString()}:${digest}`;
}

export async function listDataRequests(db, shop) {
  const [requests, pendingCount, completedCount, jobs] = await Promise.all([
    db.privacyRequest.findMany({
      where: { shop, status: "pending" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 50,
    }),
    db.privacyRequest.count({ where: { shop, status: "pending" } }),
    db.privacyRequest.count({ where: { shop, status: "fulfilled" } }),
    db.metafieldJob.findMany({
      where: { shop, expiresAt: { gt: new Date() } },
      select: { id: true, rowsJson: true, resultsJson: true },
    }),
  ]);
  const unreadable = unreadableJobIds(jobs);
  const retainedDigest = retainedReviewDigest(jobs);
  return { requests: requests.map((request) => ({
    id: request.id,
    customerId: request.customerId,
    customerEmail: request.customerEmail,
    customerPhone: request.customerPhone,
    orders: parseStoredPrivacyOrderIds(request.ordersJson) || [],
    ordersUnreadable: parseStoredPrivacyOrderIds(request.ordersJson) === null,
    status: request.status,
    createdAt: request.createdAt,
    completedAt: request.completedAt,
    // Consent covers the request and every currently retained import snapshot.
    reviewVersion: privacyReviewVersion(request, retainedDigest),
    candidateJobIds: matchingJobIds(request, jobs),
    unreadableJobIds: unreadable,
    allJobIds: jobs.map((job) => job.id),
  })), pendingCount, completedCount };
}

export async function completeDataRequest(db, shop, id, confirmation, reviewVersion) {
  if (typeof shop !== "string" || !shop || typeof id !== "string" ||
      !id.startsWith(`${shop}:`) || !numericId(id.slice(shop.length + 1)) ||
      confirmation !== `FULFILLED:${id}`)
    throw new RangeError("Explicit fulfillment confirmation required.");
  if (typeof reviewVersion !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z:[0-9a-f]{64}$/.test(reviewVersion) ||
      Number.isNaN(Date.parse(reviewVersion.slice(0, 24)))) {
    throw new RangeError("Reload the privacy request and review its current data before fulfillment.");
  }
  // Read the reviewed request, retained snapshots and write the fulfillment
  // within one serializable database transaction. Do not retry automatically:
  // a serialization conflict requires the merchant to review current data.
  try {
    await db.$transaction(async (tx) => {
      // Never record fulfillment when the original order scope is unreadable.
      // Recover and review it first. Customer/contact matches alone are not proof
      // that every Shopify order in the request has been accounted for.
      const request = await tx.privacyRequest.findFirst({
        where: { id, shop, status: "pending" },
        select: {
          id: true, ordersJson: true, customerId: true, customerEmail: true, customerPhone: true, updatedAt: true,
        },
      });
      if (!request) throw new RangeError("Request was already fulfilled or not found.");
      if (request.updatedAt.toISOString() !== reviewVersion.slice(0, 24))
        throw new RangeError("Privacy request changed after review. Reload and review it again.");
      if (parseStoredPrivacyOrderIds(request.ordersJson) === null)
        throw new RangeError("Stored order IDs are unreadable. Recover and review them before fulfillment.");
      // An unreadable retained import can still contain personal information.
      // Do not allow completion just because a merchant dismissed the UI warning.
      // Only examine this shop's currently retained snapshots; other shops must
      // never influence this request's fulfillment decision.
      const retained = await tx.metafieldJob.findMany({
        where: { shop, expiresAt: { gt: new Date() } },
        select: { id: true, rowsJson: true, resultsJson: true },
      });
      if (unreadableJobIds(retained).length)
        throw new RangeError(
          "Unreadable retained import snapshots need recovery before privacy fulfillment.",
        );
      if (privacyReviewVersion(request, retainedReviewDigest(retained)) !== reviewVersion)
        throw new RangeError("Privacy request or retained imports changed after review. Reload and review them again.");
      const result = await tx.privacyRequest.updateMany({
        // Compare all reviewed scope and identifiers atomically. A concurrent
        // correction must require the operator to reload before fulfillment.
        where: {
          id, shop, status: "pending",
          ordersJson: request.ordersJson,
          updatedAt: request.updatedAt,
          customerId: request.customerId,
          customerEmail: request.customerEmail,
          customerPhone: request.customerPhone,
        },
        data: { status: "fulfilled", completedAt: new Date(), customerId: null, customerEmail: null, customerPhone: null, ordersJson: "[]" },
      });
      if (result.count !== 1) throw new RangeError("Request was already fulfilled or not found.");
    }, { isolationLevel: "Serializable", timeout: 15000 });
  } catch (error) {
    if (error?.code === "P2034")
      throw new RangeError("Privacy review conflicted with a concurrent update. Reload and review the current data before fulfillment.");
    throw error;
  }
}

export async function purgeCompletedRequests(db, now = new Date()) {
  const result = await db.privacyRequest.deleteMany({
    where: { status: "fulfilled", completedAt: { lte: new Date(now.getTime() - thirtyDays) } },
  });
  return result.count;
}
