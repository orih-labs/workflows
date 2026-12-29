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
