// Keep embedded Shopify context while never inheriting a previous API action.
export function metaobjectApiUrl(search, params = {}) {
  const query = new URLSearchParams(search);
  for (const key of ["type", "after", "entryId", "refresh", "pageRequest"])
    query.delete(key);
  for (const [key, value] of Object.entries(params))
    if (value !== null && value !== undefined) query.set(key, value);
  return "/app/api/metaobjects?" + query;
}

export function metaobjectPageMatches(page, response) {
  return Boolean(page && response && response.type === page.type &&
    response.pageRequest === page.requestId &&
    response.after === page.cursors[page.index]);
}

// Cursors are opaque provider values. Store only the visited trail, never
// compute page offsets or reuse a cursor for another definition.
export function nextMetaobjectPage(previous, type, intent, response, requestId) {
  if (typeof type !== "string" || !type || !/^\d+$/.test(requestId)) return null;
  if (intent === "first") return { type, index: 0, cursors: [null], requestId };
  if (!previous || previous.type !== type) return null;
  if (intent === "retry") return { ...previous, requestId };
  if (intent === "previous" && previous.index > 0)
    return { ...previous, index: previous.index - 1, requestId };
  if (intent !== "next" || !metaobjectPageMatches(previous, response) ||
      response.ok !== true || response.pageInfo?.hasNextPage !== true) return null;
  const cursor = response.pageInfo.endCursor;
  const visited = previous.cursors.slice(0, previous.index + 1);
  if (typeof cursor !== "string" || !cursor.trim() || visited.includes(cursor)) return null;
  return { type, index: previous.index + 1, cursors: [...visited, cursor], requestId };
}

export function metaobjectPageParams(page) {
  return { type: page.type, after: page.cursors[page.index], pageRequest: page.requestId };
}

// Reserve before any asynchronous fingerprint calculation. A double click
// cannot prepare two requests, even before React has committed busy state.
export function createMetaobjectSubmissionGate() {
  let active = false;
  return {
    get active() { return active; },
    async run(prepare, send) {
      if (active) return false;
      active = true;
      try {
        const input = await prepare();
        await send(input);
        return true;
      } finally {
        active = false;
      }
    },
  };
}
