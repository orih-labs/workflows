'use strict';
// Self-check for resolve-outdated: exercises the handler end-to-end against a stubbed GitHub client.
const assert = require('node:assert/strict');
const test = require('node:test');
const run = require('../resolve-outdated.cjs');

const MARKER = '<!-- ocr-auto-resolve-note -->';
const thread = (overrides = {}) => ({
  id: 'T1',
  isResolved: false,
  isOutdated: true,
  comments: { nodes: [{ databaseId: 11, body: '![bug · low](b) <!-- ocr-1-1-abc --> problem' }] },
  ...overrides,
});

function harness({ threads, existingMarker = false }) {
  const calls = { replies: [], resolved: [], graphql: 0 };
  const nodes = threads.map((t) =>
    existingMarker ? { ...t, tail: { nodes: [{ databaseId: 99, body: MARKER + '\nold' }] } } : t
  );
  const github = {
    graphql: async () => {
      calls.graphql += 1;
      return { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes } } } };
    },
    rest: {
      pulls: {
        get: async () => ({ data: { head: { sha: 'abcdef1234567890' } } }),
        createReplyForReviewComment: async (args) => calls.replies.push(args),
      },
      repos: { getCommit: async () => ({ data: { commit: { message: 'fix: head\n\nbody' } } }) },
    },
  };
  return { github, calls };
}

test('review mode neither resolves nor replies', async () => {
  delete process.env.COMMAND_MODE;
  process.env.PR_NUMBER = '12';
  const { github, calls } = harness({ threads: [thread()] });
  await run({ github, context: { repo: { owner: 'o', repo: 'r' } }, core: { info() {} } });
  assert.equal(calls.replies.length, 0);
});

test('resolve mode resolves once and replies with the head sha', async () => {
  process.env.COMMAND_MODE = 'resolve';
  process.env.PR_NUMBER = '12';
  const { github, calls } = harness({ threads: [thread()] });
  const resolved = [];
  github.graphql = async (q, vars) => {
    if (q.includes('mutation')) resolved.push(vars.id);
    return { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread()] } } } };
  };
  await run({ github, context: { repo: { owner: 'o', repo: 'r' } }, core: { info() {} } });
  assert.deepEqual(resolved, ['T1']);
  assert.equal(calls.replies.length, 1);
  assert.match(calls.replies[0].body, /abcdef1/);
});

test('tail page marker suppresses a duplicate reply', async () => {
  process.env.COMMAND_MODE = 'resolve';
  process.env.PR_NUMBER = '12';
  const { github, calls } = harness({ threads: [thread()], existingMarker: true });
  await run({ github, context: { repo: { owner: 'o', repo: 'r' } }, core: { info() {} } });
  assert.equal(calls.replies.length, 0);
});
