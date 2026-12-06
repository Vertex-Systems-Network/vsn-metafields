export function createCsvFileSelection(maxBytes = 256000) {
  let revision = 0;

  return {
    invalidate() {
      revision += 1;
    },
    async read(file, requestedLimit = maxBytes) {
      const current = ++revision;
      const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
        ? Math.min(maxBytes, requestedLimit) : maxBytes;
      if (file.size > limit) return { status: "oversized" };
      try {
        const csv = await file.text();
        if (current !== revision) return { status: "stale" };
        if (typeof csv !== "string") return { status: "unreadable" };
        // Validate the bytes actually read, not only the file metadata.
        // Multibyte Unicode characters can occupy more than one byte.
        if (new TextEncoder().encode(csv).byteLength > limit)
          return { status: "oversized" };
        return { status: "ready", csv };
      } catch {
        return current === revision
          ? { status: "unreadable" }
          : { status: "stale" };
      }
    },
  };
}
