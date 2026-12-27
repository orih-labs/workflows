const test = require('node:test');
const assert = require('node:assert/strict');
const run = require('../inline-command.cjs');

const HEAD_SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const OLD_SHA = '0123456789abcdef0123456789abcdef01234567';

const rootComment = {
  id: 10,
  path: 'a.cjs',
  line: 3,
  original_line: 3,
  original_commit_id: OLD_SHA,
  diff_hunk: '@@ -1,3 +1,3 @@\n a\n b\n-bad();\n+fixed();',
  body: '<!-- ocr-1-3-abc123 -->\nFinding text',
  user: { login: 'orih[bot]' },
};

const OLD_CONTENT = 'const a = 1;\nconst b = 2;\nbad();\n';
const NEW_CONTENT = 'const a = 1;\nconst b = 2;\nfixed();\n';

function harness({
  root = rootComment,
  threads = [],
  failResolve = false,
  oldContent = OLD_CONTENT,
  newContent = NEW_CONTENT,
} = {}) {
  const calls = { replies: [], reactions: [], resolves: [] };
  const github = {
    rest: {
      repos: {
        getContent: async ({ ref }) => ({
          data: {
            content: Buffer.from(ref === OLD_SHA ? oldContent : newContent).toString('base64'),
          },
        }),
      },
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
      pull_request: { number: 12, head: { sha: HEAD_SHA } },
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

function withFetch(handler, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve(fn()).finally(() => {
    globalThis.fetch = prev;
  });
}

const llmAnswer = (content) => async () => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
});

const LLM_ENV = {
  LLM_URL: 'https://llm.test/v1',
  OPENCODE_AUTH_TOKEN: 'test-token',
  LLM_MODEL: 'test-model',
};

const thread = { id: 'T1', isResolved: false, comments: { nodes: [{ databaseId: 10 }] } };

test('inline resolve verifies, then replies and resolves the OCR thread when fixed', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1', ...LLM_ENV }, () =>
    withFetch(llmAnswer('RESOLVED'), async () => {
      const { github, context, core, calls } = harness({ threads: [thread] });
      await run({ github, context, core });
      assert.equal(calls.replies.length, 1);
      assert.equal(calls.replies[0].comment_id, 10);
      assert.match(calls.replies[0].body, /Resolved on request of @alice/);
      assert.deepEqual(calls.resolves, ['T1']);
      assert.deepEqual(calls.reactions.filter(([kind]) => kind === 'add').map(([, content]) => content), ['eyes', '+1']);
    })));

test('inline resolve on a still-present finding leaves the thread open and replies with evidence', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1' }, () =>
    withFetch(async () => {
      throw new Error('LLM should not be called when the anchor is unchanged');
    }, async () => {
      const { github, context, core, calls } = harness({
        threads: [thread],
        newContent: OLD_CONTENT,
      });
      await run({ github, context, core });
      assert.deepEqual(calls.resolves, []);
      assert.equal(calls.replies.length, 1);
      assert.match(calls.replies[0].body, /Still present at `abcdef1`/);
      assert.match(calls.replies[0].body, /unchanged since `0123456`/);
      assert.ok(calls.reactions.some(([kind, content]) => kind === 'add' && content === 'confused'));
      assert.ok(!calls.reactions.some(([kind, content]) => kind === 'add' && content === '+1'));
    })));

test('inline resolve trusts isOutdated=false without an LLM call', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1' }, () =>
    withFetch(async () => {
      throw new Error('LLM should not be called when the thread is not outdated');
    }, async () => {
      const { github, context, core, calls } = harness({
        threads: [{ ...thread, isOutdated: false }],
      });
      await run({ github, context, core });
      assert.deepEqual(calls.resolves, []);
      assert.equal(calls.replies.length, 1);
      assert.match(calls.replies[0].body, /Still present at `abcdef1`/);
      assert.match(calls.replies[0].body, /unchanged since `0123456`/);
    })));

test('inline resolve leaves the thread open when the LLM verdict is ambiguous', () =>
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1', ...LLM_ENV }, () =>
    withFetch(llmAnswer('maybe, hard to tell'), async () => {
      const { github, context, core, calls } = harness({ threads: [thread] });
      await run({ github, context, core });
      assert.deepEqual(calls.resolves, []);
      assert.match(calls.replies[0].body, /Could not verify this finding at `abcdef1`/);
    })));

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
  withEnv({ MODE: 'inline-resolve', APP_SLUG: 'orih', GITHUB_RUN_ID: '1', ...LLM_ENV }, () =>
    withFetch(llmAnswer('RESOLVED'), async () => {
      const { github, context, core, calls } = harness({ threads: [thread], failResolve: true });
      await run({ github, context, core });
      assert.equal(calls.replies.length, 1);
      assert.match(calls.replies[0].body, /Could not complete this command/);
      assert.ok(calls.reactions.some(([kind, content]) => kind === 'add' && content === 'confused'));
    })));
