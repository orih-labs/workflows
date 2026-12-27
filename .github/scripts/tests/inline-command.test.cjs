const test = require('node:test');
const assert = require('node:assert/strict');
const run = require('../inline-command.cjs');

const rootComment = {
  id: 10,
  path: 'a.cjs',
  line: 3,
  body: '<!-- ocr-1-3-abc123 -->\nFinding text',
  user: { login: 'orih[bot]' },
};

function harness({ root = rootComment, threads = [], failResolve = false } = {}) {
  const calls = { replies: [], reactions: [], resolves: [] };
  const github = {
    rest: {
      pulls: {
        getReviewComment: async () => ({ data: root }),
        createReplyForReviewComment: async (payload) => {
          calls.replies.push(payload);
          return { data: { id: 99 } };
        },
      },
      reactions: {
        createForPullRequestReviewComment: async (payload) => {
          calls.reactions.push(['add', payload.content]);
          return { data: { id: 500 + calls.reactions.length } };
        },
        deleteForPullRequestReviewComment: async (payload) => {
          calls.reactions.push(['remove', payload.reaction_id]);
        },
      },
    },
    graphql: async (query, vars) => {
      if (query.includes('reviewThreads')) {
        return { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads } } } };
      }
      if (failResolve) throw new Error('graphql boom');
      calls.resolves.push(vars.id);
      return {};
    },
  };
  const context = {
    repo: { owner: 'orih-labs', repo: 'workflows' },
    serverUrl: 'https://github.com',
    payload: {
      comment: { id: 20, in_reply_to_id: 10, user: { login: 'alice' }, body: '@orih resolve' },
      pull_request: { number: 12 },
    },
  };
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

const thread = { id: 'T1', isResolved: false, comments: { nodes: [{ databaseId: 10 }] } };

test('inline resolve replies and resolves the OCR thread', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1' }, async () => {
    const { github, context, core, calls } = harness({ threads: [thread] });
    await run({ github, context, core });
    assert.equal(calls.replies.length, 1);
    assert.equal(calls.replies[0].comment_id, 10);
    assert.match(calls.replies[0].body, /Resolved on request of @alice/);
    assert.deepEqual(calls.resolves, ['T1']);
    assert.deepEqual(calls.reactions.filter(([kind]) => kind === 'add').map(([, content]) => content), ['eyes', '+1']);
  }));

test('inline commands ignore threads not started by OpenCodeReview', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1' }, async () => {
    const { github, context, core, calls } = harness({ root: { ...rootComment, user: { login: 'someone' } } });
    await run({ github, context, core });
    assert.equal(calls.replies.length, 0);
    assert.equal(calls.resolves.length, 0);
    assert.ok(calls.reactions.some(([kind, id]) => kind === 'remove' && id === 501));
  }));

test('inline explain reports a non-openai LLM protocol instead of calling the API', () =>
  withEnv({ MODE: 'inline-explain', APP_SLUG: 'orih', GITHUB_RUN_ID: '1', LLM_PROTOCOL: 'anthropic' }, async () => {
    const { github, context, core, calls } = harness();
    await run({ github, context, core });
    assert.equal(calls.replies.length, 1);
    assert.match(calls.replies[0].body, /requires `llm_protocol: openai`/);
  }));

test('inline resolve posts a failure reply when the thread lookup finds nothing', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1' }, async () => {
    const { github, context, core, calls } = harness({ threads: [] });
    await run({ github, context, core });
    assert.equal(calls.replies.length, 1);
    assert.match(calls.replies[0].body, /Could not complete this command/);
    assert.ok(calls.reactions.some(([kind, content]) => kind === 'add' && content === 'confused'));
  }));

test('inline resolve posts a failure reply when the resolve mutation fails', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1' }, async () => {
    const { github, context, core, calls } = harness({ threads: [thread], failResolve: true });
    await run({ github, context, core });
    assert.equal(calls.replies.length, 1);
    assert.match(calls.replies[0].body, /Could not complete this command/);
    assert.ok(calls.reactions.some(([kind, content]) => kind === 'add' && content === 'confused'));
  }));
