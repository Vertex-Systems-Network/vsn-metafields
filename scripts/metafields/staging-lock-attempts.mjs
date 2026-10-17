// Lightweight staging-only barrier: both contenders must reach an actual
// transaction's advisory-lock invocation before the held first write resumes.
// This does not claim that a PostgreSQL lock has already been acquired.
export function createLockAttemptBarrier(names) {
  if (!Array.isArray(names) || names.length === 0 ||
      new Set(names).size !== names.length ||
      names.some((n) => typeof n !== "string" || !n))
    throw new RangeError("Lock attempt barrier needs unique labels.");

  const pending = new Map();
  const arrivals = names.map((name) => new Promise((resolve) => {
    pending.set(name, resolve);
  }));
  return {
    mark(name) {
      const done = pending.get(name);
      if (!done) throw new RangeError("Unknown or repeated lock attempt.");
      pending.delete(name);
      done();
    },
    async waitForAll(timeoutMs = 9000) {
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000)
        throw new RangeError("Invalid lock attempt timeout.");
      let timeout;
      try {
        await Promise.race([
          Promise.all(arrivals),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error(
              "META-007 contender did not reach the advisory lock query: " +
                [...pending.keys()].join(", "),
            )), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
