const test = require('node:test');
const assert = require('node:assert/strict');
const run = require('../reopen-resolved.cjs');

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const OLD = '0123456789abcdef0123456789abcdef01234567';

const ROOT = {
  id: 10,
  path: 'a.cjs',
  line: 3,
  original_line: 3,
  original_commit_id: OLD,
  diff_hunk: '@@ -1,3 +1,3 @@\n a\n b\n-bad();\n+fixed();',
  body: '<!-- ocr-1-3-abc123 -->\nFinding text',
  user: { login: 'orih[bot]' },
};

const OLD_CONTENT = 'const a = 1;\nconst b = 2;\nbad();\n';
const NEW_CONTENT = 'const a = 1;\nconst b = 2;\nfixed();\n';

function harness({
  root = ROOT,
  thread = { id: 'T1', isResolved: true, comments: [{ databaseId: 10, body: ROOT.body }] },
  oldContent = OLD_CONTENT,
  newContent = NEW_CONTENT,
  reviews = [],
  summaryBody = '<!-- ocr-summary -->\n### Summary\n\nAll good.',
  hasSummary = true,
} = {}) {
  const calls = { unresolved: [], replies: [], dismissed: [], summaryUpdates: [], warnings: [] };
  const state = { summary: hasSummary ? { id: 77, user: { login: 'orih[bot]' }, body: summaryBody } : null };
  const github = {
    graphql: async (query, vars) => {
      if (query.includes('unresolveReviewThread')) {
        calls.unresolved.push(vars.id);
        return {};
      }
      return {
        node: {
          id: thread.id,
          isResolved: thread.isResolved,
          comments: { nodes: thread.comments },
        },
      };
    },
    rest: {
      repos: {
        getContent: async ({ ref }) => ({
          data: {
            content: Buffer.from(ref === OLD ? oldContent : newContent).toString('base64'),
          },
        }),
      },
      pulls: {
        getReviewComment: async () => ({ data: root }),
        get: async () => ({ data: { head: { sha: HEAD } } }),
        createReplyForReviewComment: async (args) => {
          calls.replies.push(args);
        },
        listReviews: async () => reviews,
        dismissReview: async (args) => {
          calls.dismissed.push(args);
        },
      },
      issues: {
        listComments: async () => (state.summary ? [state.summary] : []),
        updateComment: async (args) => {
          calls.summaryUpdates.push(args);
          state.summary = { ...state.summary, body: args.body };
        },
      },
    },
    paginate: async (fn, params) => fn(params),
  };
  const context = {
    repo: { owner: 'orih-labs', repo: 'workflows' },
    serverUrl: 'https://github.com',
    payload: {
      thread: { node_id: 'PRRT_1' },
      pull_request: { head: { sha: HEAD, repo: { full_name: 'orih-labs/workflows' } } },
    },
  };
  const core = { info() {}, warning: (msg) => calls.warnings.push(msg) };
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

const ENV = {
  PR_NUMBER: '12',
  THREAD_NODE_ID: 'PRRT_1',
  APP_SLUG: 'orih',
  LLM_URL: 'https://llm.test/v1',
  OPENCODE_AUTH_TOKEN: 'test-token',
  LLM_MODEL: 'test-model',
};

test('reopens a resolved thread when the anchored code is unchanged (no LLM call)', () =>
  withEnv(ENV, () =>
    withFetch(async () => {
      throw new Error('LLM should not be called when the anchor is unchanged');
    }, async () => {
      const { github, context, core, calls } = harness({ newContent: OLD_CONTENT });
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, ['T1']);
      assert.equal(calls.replies.length, 1);
      assert.equal(calls.replies[0].comment_id, 10);
      assert.match(calls.replies[0].body, new RegExp(`<!-- ocr-reopen:${HEAD} -->`));
      assert.match(calls.replies[0].body, /Still present at `abcdef1`: the anchored code at `a\.cjs` \(line 3\) is unchanged since `0123456`\./);
    })));

test('reopens when the anchor changed and the LLM says still present', () =>
  withEnv(ENV, () =>
    withFetch(llmAnswer('STILL_PRESENT'), async () => {
      const { github, context, core, calls } = harness();
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, ['T1']);
      assert.equal(calls.replies.length, 1);
      assert.match(calls.replies[0].body, /Still present at `abcdef1`: the finding still applies to `a\.cjs` \(line 3\) at the current head\./);
    })));

test('leaves the thread resolved when the anchor changed and the LLM says resolved', () =>
  withEnv(ENV, () =>
    withFetch(llmAnswer('RESOLVED'), async () => {
      const { github, context, core, calls } = harness();
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, []);
      assert.equal(calls.replies.length, 0);
      assert.equal(calls.summaryUpdates.length, 0);
    })));

test('does not reopen on an ambiguous verdict and records it in the sticky summary', () =>
  withEnv(ENV, () =>
    withFetch(llmAnswer('I am not sure, maybe still broken'), async () => {
      const { github, context, core, calls } = harness();
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, []);
      assert.equal(calls.replies.length, 0);
      assert.equal(calls.summaryUpdates.length, 1);
      const body = calls.summaryUpdates[0].body;
      assert.match(body, /could not verify at `abcdef1` \(ambiguous LLM verdict\)/);
      assert.match(body, /<!-- ocr-summary -->/);
    })));

test('does not reopen on an LLM error and records it in the sticky summary', () =>
  withEnv(ENV, () =>
    withFetch(async () => ({ ok: false, status: 503, text: async () => 'unavailable' }), async () => {
      const { github, context, core, calls } = harness();
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, []);
      assert.equal(calls.replies.length, 0);
      assert.equal(calls.summaryUpdates.length, 1);
      assert.match(calls.summaryUpdates[0].body, /could not verify at `abcdef1` \(LLM error: LLM request failed \(503\)/);
    })));

test('stops reopening after the cap at the same head and lists the thread in the sticky summary', () =>
  withEnv(ENV, () =>
    withFetch(async () => {
      throw new Error('LLM should not be called after the cap');
    }, async () => {
      const marker = `<!-- ocr-reopen:${HEAD} -->`;
      const thread = {
        id: 'T1',
        isResolved: true,
        comments: [
          { databaseId: 10, body: ROOT.body },
          { databaseId: 21, body: `${marker}\nStill present at \`abcdef1\`: first.` },
          { databaseId: 22, body: `${marker}\nStill present at \`abcdef1\`: second.` },
        ],
      };
      const { github, context, core, calls } = harness({ thread, newContent: OLD_CONTENT });
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, []);
      assert.equal(calls.replies.length, 0);
      assert.equal(calls.summaryUpdates.length, 1);
      assert.match(calls.summaryUpdates[0].body, /resolved but still failing at `abcdef1` \(reopen cap reached\)/);
    })));

test('after the cap a verified fixed thread is not listed as still failing', () =>
  withEnv(ENV, () =>
    withFetch(llmAnswer('RESOLVED'), async () => {
      const marker = `<!-- ocr-reopen:${HEAD} -->`;
      const thread = {
        id: 'T1',
        isResolved: true,
        comments: [
          { databaseId: 10, body: ROOT.body },
          { databaseId: 21, body: `${marker}\nStill present at \`abcdef1\`: first.` },
          { databaseId: 22, body: `${marker}\nStill present at \`abcdef1\`: second.` },
        ],
      };
      const { github, context, core, calls } = harness({ thread });
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, []);
      assert.equal(calls.replies.length, 0);
      assert.equal(calls.summaryUpdates.length, 0);
    })));

test('ignores a resolved thread that is not an OpenCodeReview finding', () =>
  withEnv(ENV, async () => {
    const { github, context, core, calls } = harness({
      root: { ...ROOT, body: 'Some human review comment', user: { login: 'coderabbitai[bot]' } },
      newContent: OLD_CONTENT,
    });
    await run({ github, context, core });
    assert.deepEqual(calls.unresolved, []);
    assert.equal(calls.replies.length, 0);
    assert.equal(calls.summaryUpdates.length, 0);
  }));

test('reopen dismisses a stale bot approval submitted at the same head', () =>
  withEnv(ENV, () =>
    withFetch(async () => {
      throw new Error('LLM should not be called when the anchor is unchanged');
    }, async () => {
      const reviews = [
        {
          id: 900,
          state: 'APPROVED',
          commit_id: HEAD,
          user: { login: 'orih[bot]' },
          body: '<!-- ocr-auto-approve -->\nApproved automatically by OpenCodeReview.',
        },
        {
          id: 901,
          state: 'APPROVED',
          commit_id: OLD,
          user: { login: 'orih[bot]' },
          body: '<!-- ocr-auto-approve -->\nold commit',
        },
        {
          id: 902,
          state: 'APPROVED',
          commit_id: HEAD,
          user: { login: 'alice' },
          body: 'LGTM',
        },
      ];
      const { github, context, core, calls } = harness({ reviews, newContent: OLD_CONTENT });
      await run({ github, context, core });
      assert.deepEqual(calls.unresolved, ['T1']);
      assert.deepEqual(calls.dismissed.map((d) => d.review_id), [900]);
    })));

test('fork heads are skipped', () =>
  withEnv(ENV, async () => {
    const { github, context, core, calls } = harness({ newContent: OLD_CONTENT });
    context.payload.pull_request.head.repo.full_name = 'someone/workflows';
    await run({ github, context, core });
    assert.deepEqual(calls.unresolved, []);
    assert.equal(calls.replies.length, 0);
  }));
