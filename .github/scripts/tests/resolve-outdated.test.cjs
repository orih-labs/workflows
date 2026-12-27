'use strict';
// Self-check for resolve-outdated against a stubbed GitHub client.
const assert = require('node:assert/strict');
const test = require('node:test');
const run = require('../resolve-outdated.cjs');

const MARKER = '<!-- ocr-auto-resolve-note -->';
const ROOT = { databaseId: 11, body: '![bug · low](b) <!-- ocr-1-1-abc --> problem' };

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

function harness(threads) {
  const calls = { resolved: [], replies: [], outputs: {} };
  const github = {
    graphql: async (q, vars) => {
      if (q.includes('mutation')) {
        calls.resolved.push(vars.id);
        return {};
      }
      return { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads } } } };
    },
    rest: {
      pulls: {
        get: async () => ({ data: { head: { sha: 'abcdef1234567890' } } }),
        createReplyForReviewComment: async (args) => calls.replies.push(args),
      },
      repos: { getCommit: async () => ({ data: { commit: { message: 'fix: head\n\nbody' } } }) },
    },
  };
  const core = { info() {}, setOutput: (name, value) => { calls.outputs[name] = value; } };
  return { github, calls, core };
}

const thread = (overrides = {}) => ({
  id: 'T1',
  isResolved: false,
  isOutdated: true,
  comments: { nodes: [ROOT] },
  ...overrides,
});

const args = (github, core) => ({
  github,
  context: { repo: { owner: 'o', repo: 'r' } },
  core,
});

test('review mode leaves an unresolved outdated thread alone', async () => {
  const { github, calls, core } = harness([thread()]);
  await withEnv({ PR_NUMBER: '12', COMMAND_MODE: '' }, () => run(args(github, core)));
  assert.deepEqual(calls.resolved, []);
  assert.equal(calls.replies.length, 0);
  assert.equal(calls.outputs.auto_resolved, '0');
});

test('review mode stays silent on an already-resolved outdated OCR thread', async () => {
  const { github, calls, core } = harness([thread({ isResolved: true })]);
  await withEnv({ PR_NUMBER: '12', COMMAND_MODE: '' }, () => run(args(github, core)));
  assert.deepEqual(calls.resolved, []);
  assert.equal(calls.replies.length, 0);
  assert.equal(calls.outputs.auto_resolved, '0');
});

test('resolve mode resolves once and replies with the head sha', async () => {
  const { github, calls, core } = harness([thread()]);
  await withEnv({ PR_NUMBER: '12', COMMAND_MODE: 'resolve' }, () => run(args(github, core)));
  assert.deepEqual(calls.resolved, ['T1']);
  assert.equal(calls.replies.length, 1);
  assert.match(calls.replies[0].body, /abcdef1/);
  assert.equal(calls.replies[0].comment_id, 11);
  assert.equal(calls.outputs.auto_resolved, '1');
});

test('a marker reply found only on the tail page suppresses a duplicate reply', async () => {
  const t = thread({ tail: { nodes: [{ databaseId: 99, body: `${MARKER}\nold` }] } });
  const { github, calls, core } = harness([t]);
  await withEnv({ PR_NUMBER: '12', COMMAND_MODE: 'resolve' }, () => run(args(github, core)));
  assert.equal(calls.replies.length, 0);
});
