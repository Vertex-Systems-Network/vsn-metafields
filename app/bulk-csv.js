export const CSV_HEADER = [
  "ownerType",
  "ownerId",
  "namespace",
  "key",
  "type",
  "value_json",
];
// Small jobs keep the original 256 KB bound; larger plans scale the file size
// with their row allowance up to CSV_MAX_BYTES.
export const CSV_MAX_BYTES = 5000000;
export const csvByteLimit = (maxRows) =>
  maxRows <= 100 ? 256000 : CSV_MAX_BYTES;
export function parseImportCsv(source, maxRows = 100) {
  const maxBytes = csvByteLimit(maxRows);
  if (
    typeof source !== "string" ||
    new TextEncoder().encode(source).length > maxBytes
  )
    throw new RangeError(
      `CSV must be under ${maxBytes >= 1000000 ? `${maxBytes / 1000000} MB` : `${maxBytes / 1000} KB`}.`,
    );
  source = source.replace(/^\uFEFF/, "");
  const rows = [],
    row = [];
  let cell = "",
    quoted = false,
    closed = false;
  let line = 1, recordStart = 1;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else {
        cell += c;
        // A quoted field may span physical lines. CRLF counts once.
        if (c === "\n" || (c === "\r" && source[i + 1] !== "\n")) line++;
      }
    } else if (c === '"') {
      if (cell || closed) throw new RangeError("Malformed CSV quote.");
      quoted = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
      closed = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((v) => v !== "")) rows.push({ values: [...row], line: recordStart });
      line++;
      recordStart = line;
      row.length = 0;
      cell = "";
      closed = false;
      if (rows.length > maxRows + 1)
        throw new RangeError(`Import is limited to ${maxRows} rows per job.`);
    } else {
      if (closed) throw new RangeError("Unexpected data after CSV quote.");
      cell += c;
    }
  }
  if (quoted) throw new RangeError("CSV quote was not closed.");
  row.push(cell);
  if (row.some((v) => v !== "")) rows.push({ values: row, line: recordStart });
  const header = rows.shift()?.values;
  if (
    JSON.stringify(header) !== JSON.stringify(CSV_HEADER) ||
    !rows.length ||
    rows.length > maxRows
  )
    throw new RangeError(`Use the supplied CSV header and 1–${maxRows} rows.`);
  return rows.map(({ values, line: sourceLine }) => {
    if (values.length !== CSV_HEADER.length)
      return {
        row: sourceLine,
        parseError: "CSV column count does not match the header.",
      };
    const item = Object.fromEntries(
      CSV_HEADER.map((key, i) => [key, values[i]]),
    );
    try {
      const value = JSON.parse(item.value_json);
      if (typeof value !== "string") throw new Error();
      return { ...item, row: sourceLine, value };
    } catch {
      return {
        ...item,
        row: sourceLine,
        parseError: "value_json must contain a JSON-encoded string.",
      };
    }
  });
}
const cell = (value) => `"${String(value).replaceAll('"', '""')}"`;
export function exportValueCsv(rows) {
  // JSON-encoded value avoids spreadsheet formula execution and loss of false/zero/newlines.
  return (
    [
      CSV_HEADER.join(","),
      ...rows.map((r) =>
        [
          r.ownerType,
          r.ownerId,
          r.namespace,
          r.key,
          r.type,
          JSON.stringify(r.value ?? ""),
        ]
          .map(cell)
          .join(","),
      ),
    ].join("\r\n") + "\r\n"
  );
}

/** Bind UI consent to the reviewed immutable preview, not just the selected job. */
export function importApplyInput(job, consent) {
  if (!job || !consent || typeof job.id !== "string" || !job.id ||
      typeof job.inputHash !== "string" || !job.inputHash ||
      job.id !== consent.id || job.inputHash !== consent.inputHash ||
      !Number.isSafeInteger(job.revision) || job.revision < 0 ||
      !["preview", "paused", "running"].includes(job.status) ||
      job.lease?.active === true)
    return null;
  return {
    action: "apply",
    id: job.id,
    revision: job.revision,
    confirm: `APPLY:${job.id}:${job.inputHash}`,
  };
}

// Keep Shopify embedded context, but do not let a privacy deep link or a
// previous export parameter turn a list request into a detail/download request.
export function importApiUrl(search, params = {}) {
  const query = new URLSearchParams(search);
  query.delete("id");
  query.delete("export");
  for (const [key, value] of Object.entries(params)) query.set(key, value);
  return `/app/api/bulk?${query}`;
}

// The fetcher can briefly expose an older detail after a successful mutation.
// Never schedule its revision again, including double-invoked React effects.
export function importChunkKey(action, job) {
  if (!["validate", "apply"].includes(action) || !job?.id ||
      !Number.isSafeInteger(job.revision) || job.revision < 0) return null;
  return JSON.stringify([action, job.id, job.revision]);
}

export function canAutoSubmitImportChunk(action, job, lastKey, latestJob) {
  const key = importChunkKey(action, job);
  return Boolean(key && key !== lastKey &&
    !(latestJob?.id === job.id && latestJob.revision > job.revision));
}

// A bounded view of all reviewed rows, with source-index alignment preserved
// even when the displayed order is filtered or paged. Never alter the preview.
export const IMPORT_REVIEW_FILTERS = ["all", "validating", "valid", "invalid", "saved", "unchanged", "conflict", "failed", "unknown"];
export function importRowStatus(row, result) {
  if (result) return IMPORT_REVIEW_FILTERS.includes(result.status) && result.status !== "all" ? result.status : "unknown";
  if (row.pending) return "validating";
  return row.valid === true ? "valid" : row.valid === false ? "invalid" : "unknown";
}
export function importReview(job, filter = "all", search = "", page = 1, pageSize = 50) {
  if (!IMPORT_REVIEW_FILTERS.includes(filter)) filter = "all";
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200) pageSize = 50;
  const counts = Object.fromEntries(IMPORT_REVIEW_FILTERS.map(status => [status, 0]));
  const matching = [];
  const query = String(search).trim().toLowerCase();
  for (const [index, row] of (job?.rows || []).entries()) {
    const result = job.results?.[index];
    const status = importRowStatus(row, result);
    counts.all++;
    counts[status]++;
    if (filter !== "all" && status !== filter) continue;
    if (query && ![row.row, row.ownerId, row.ownerType, row.namespace, row.key, row.type].some(value =>
      String(value ?? "").toLowerCase().includes(query))) continue;
    matching.push({ index, row, result, status });
  }
  const pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
  const currentPage = Math.max(1, Math.min(pageCount, Number.isSafeInteger(page) ? page : 1));
  const offset = (currentPage - 1) * pageSize;
  return { counts, matchingCount: matching.length, page: currentPage, pageCount,
    rows: matching.slice(offset, offset + pageSize) };
}
export function importJobProgress(job) {
  const total = job?.rows?.length ?? 0;
  const phase = job?.status === "validating" ? "validation" :
    job?.status === "preview" ? "review" : "application";
  const done = phase === "review" ? total :
    Number.isSafeInteger(job?.cursor) ? Math.max(0, Math.min(job.cursor, total)) : 0;
  return { phase, done, total, percent: total ? Math.floor(done / total * 100) : 0 };
}

// Apply responses can omit unchanged preview rows and carry only the bounded
// result slice. No patch is accepted without the exact reviewed base.
export function reconcileImportResult(base, response, action = "apply") {
  if (!response || typeof response.id !== "string" ||
      typeof response.inputHash !== "string" ||
      !Number.isSafeInteger(response.revision) || response.revision < 0 ||
      !Number.isSafeInteger(response.cursor) || response.cursor < 0) return null;
  if (Array.isArray(response.rows) && Array.isArray(response.results)) {
    if (base && (response.id !== base.id || response.revision < base.revision ||
        response.rows.length !== base.rows?.length ||
        (action !== "validate" && response.inputHash !== base.inputHash))) return null;
    if (response.results.some((item, i) => !item || item.row !== response.rows[i]?.row))
      return null;
    return response.cursor <= response.rows.length &&
      response.results.length <= response.rows.length ? response : null;
  }
  const patch = response.resultPatch;
  if (!base || !patch || base.id !== response.id ||
      base.inputHash !== response.inputHash || base.revision !== patch.baseRevision ||
      !Array.isArray(base.rows) || !Array.isArray(base.results) ||
      patch.totalRows !== base.rows.length || patch.from !== base.cursor ||
      !Array.isArray(patch.items) || patch.items.length < 1 || patch.items.length > 10 ||
      response.cursor !== patch.from + patch.items.length ||
      response.revision !== base.revision + patch.items.length + 2 ||
      !Number.isSafeInteger(patch.totalResults) ||
      patch.totalResults !== Math.max(base.results.length, response.cursor) ||
      patch.totalResults > base.rows.length ||
      response.lease?.active !== false ||
      !["paused", "complete"].includes(response.status) ||
      (response.status === "complete") !== (response.cursor === base.rows.length))
    return null;
  if (patch.from < 0 || patch.from > base.results.length ||
      patch.items.some((item, i) => !item ||
        item.row !== base.rows[patch.from + i]?.row ||
        !["saved", "unchanged", "conflict", "failed", "invalid"].includes(item.status)))
    return null;
  const results = base.results.slice();
  for (const [index, item] of patch.items.entries()) results[patch.from + index] = item;
  const merged = { ...response, rows: base.rows, results };
  delete merged.resultPatch;
  return merged;
}

// Both React Router revalidation and a mutation can produce snapshots. Never
// let an older readback replace the newer confirmed revision for this job.
export function latestImportSnapshot(selected, detail, mutationSnapshot) {
  if (detail?.ok === false) return null;
  const current = detail?.ok && detail.job?.id === selected ? detail.job : null;
  const candidate = mutationSnapshot?.id === selected ? mutationSnapshot : null;
  return candidate && (!current || candidate.revision > current.revision)
    ? candidate : current;
}

// Reserve synchronously before React commits a fetcher state change. This
// includes preview creation (which has no saved job revision yet).
export function createImportSubmissionGate() {
  let pending = null;
  return {
    get pending() { return pending; },
    reserve(input, snapshot) {
      if (pending || !input || typeof input.action !== "string") return null;
      pending = { action: input.action, id: input.id ?? null, snapshot };
      return pending;
    },
    release(ticket) {
      if (!ticket || pending !== ticket) return false;
      pending = null;
      return true;
    },
  };
}

export function importFailureForJob(failure, job) {
  return Boolean(failure && job && failure.id === job.id);
}
