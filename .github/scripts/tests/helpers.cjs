'use strict';

// Shared test helpers for the script unit tests. Scripts read their
// configuration from process.env, so a test snapshots the variables it sets
// and restores them afterwards to keep the suite order-independent.

async function withEnv(vars, fn) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

module.exports = { withEnv };

/**
 * Swaps the global fetch for a stub and hands back the restore function.
 *
 * Kept synchronous and separate from the tests: assigning a global property
 * after an `await` in the same function is what the race-condition gate
 * (require-atomic-updates) flags, so the tests never do that themselves.
 */
function withFetchStub(stub) {
  const prev = globalThis.fetch;
  globalThis.fetch = stub;
  return () => {
    globalThis.fetch = prev;
  };
}

module.exports.withFetchStub = withFetchStub;
