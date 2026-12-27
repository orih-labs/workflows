const test = require('node:test');
const assert = require('node:assert/strict');
const run = require('../auto-approve.cjs');

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';

function harness({ threads = [], reviews = [], failThreads = false } = {}) {
  const calls = { approvals: [], dismissed: [] };
  const github = {
    graphql: async () => {
      if (failThreads) throw new Error('threads boom');
      return {
        repository: {
          pullRequest: {
            reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads },
          },
        },
      };
    },
    paginate: async (fn, params) => fn(params),
    rest: {
      pulls: {
        get: async () => ({ data: { head: { sha: HEAD } } }),
        listReviews: async () => reviews,
        createReview: async (args) => {
          calls.approvals.push(args);
        },
        dismissReview: async (args) => {
          calls.dismissed.push(args);
        },
      },
    },
  };
  const context = { repo: { owner: 'orih-labs', repo: 'workflows' } };
  const core = { info() {}, warning() {} };
  return { github, context, core, calls };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve(fn()).finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const OCR_ROOT = {
  body: '<!-- ocr-1-3-abc123 -->\nFinding text',
  author: { login: 'orih[bot]' },
};

test('auto-approve skips (and dismisses a stale approval) while an OCR thread is unresolved', () =>
  withEnv({ PR_NUMBER: '12', APP_SLUG: 'orih', COMMAND_MODE: '' }, async () => {
    const reviews = [
      {
        id: 900,
        state: 'APPROVED',
        commit_id: HEAD,
        user: { login: 'orih[bot]' },
        body: '<!-- ocr-auto-approve -->\nApproved automatically by OpenCodeReview.',
      },
    ];
    const threads = [
      { id: 'T1', isResolved: false, comments: { nodes: [OCR_ROOT] } },
    ];
    const { github, context, core, calls } = harness({ threads, reviews });
    await run({ github, context, core });
    assert.equal(calls.approvals.length, 0);
    assert.deepEqual(calls.dismissed.map((d) => d.review_id), [900]);
  }));

test('auto-approve ignores unresolved non-OCR threads and resolved OCR threads', () =>
  withEnv({ PR_NUMBER: '12', APP_SLUG: 'orih', COMMAND_MODE: '' }, async () => {
    const threads = [
      { id: 'T1', isResolved: false, comments: { nodes: [{ body: 'human comment', author: { login: 'alice' } }] } },
      { id: 'T2', isResolved: true, comments: { nodes: [OCR_ROOT] } },
    ];
    const { github, context, core, calls } = harness({ threads });
    await run({ github, context, core });
    assert.equal(calls.approvals.length, 1);
    assert.equal(calls.approvals[0].event, 'APPROVE');
    assert.equal(calls.approvals[0].commit_id, HEAD);
  }));

test('auto-approve fails closed when the thread state cannot be read', () =>
  withEnv({ PR_NUMBER: '12', APP_SLUG: 'orih', COMMAND_MODE: '' }, async () => {
    const { github, context, core, calls } = harness({ failThreads: true });
    await run({ github, context, core });
    assert.equal(calls.approvals.length, 0);
  }));

test('auto-approve fails closed when APP_SLUG is empty', () =>
  withEnv({ PR_NUMBER: '12', APP_SLUG: '', COMMAND_MODE: '' }, async () => {
    const { github, context, core, calls } = harness();
    await run({ github, context, core });
    assert.equal(calls.approvals.length, 0);
  }));
