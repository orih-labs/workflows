const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

function makeThread({ id = 'T1', databaseId = 10, isResolved = true, isOutdated = true, resolvedBy = { login: 'alice' }, root = ROOT, comments } = {}) {
  return {
    id,
    isResolved,
    isOutdated,
    resolvedBy,
    root,
    comments: comments || [{ databaseId, body: root.body }],
  };
}

function tempState(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-poll-'));
  const file = path.join(dir, 'state.json');
  if (initial !== undefined) fs.writeFileSync(file, initial);
  return file;
}

function makePr(overrides = {}) {
  return {
    number: 12,
    state: 'open',
    draft: false,
    user: { login: 'alice', type: 'User' },
    head: { sha: HEAD, repo: { full_name: 'orih-labs/workflows' } },
    ...overrides,
  };
}

const HARNESS_DEFAULTS = {
  threads: { T1: makeThread() },
  contents: { 'a.cjs': { old: OLD_CONTENT, new: NEW_CONTENT } },
  repos: [{ full_name: 'orih-labs/workflows', archived: false }],
  prs: {},
  repoErrors: {},
  reviews: [],
  summaryBody: '<!-- ocr-summary -->\n### Summary\n\nAll good.',
  hasSummary: true,
};

function harness(overrides = {}) {
  const {
    threads,
    contents,
    repos,
    prs,
    repoErrors,
    reviews,
    summaryBody,
    hasSummary,
    stateInitial,
  } = { ...HARNESS_DEFAULTS, ...overrides };
  const stateFile = tempState(stateInitial);
  const calls = { unresolved: [], replies: [], dismissed: [], summaryUpdates: [], warnings: [], infos: [], threadFetches: 0, listCalls: 0 };
  const summary = { current: hasSummary ? { id: 77, user: { login: 'orih[bot]' }, body: summaryBody } : null };
  const github = {
    graphql: async (query, vars) => {
      if (query.includes('unresolveReviewThread')) {
        calls.unresolved.push(vars.id);
        return {};
      }
      if (query.includes('reviewThreads')) {
        calls.listCalls += 1;
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: Object.values(threads).map((t) => ({
                  id: t.id,
                  isResolved: t.isResolved,
                  isOutdated: t.isOutdated,
                  resolvedBy: t.resolvedBy,
                  comments: { nodes: [{ body: t.comments[0].body, author: { login: t.root.user?.login } }] },
                })),
              },
            },
          },
        };
      }
      calls.threadFetches += 1;
      const t = threads[vars.id];
      if (!t) return { node: null };
      return { node: { id: t.id, isResolved: t.isResolved, isOutdated: t.isOutdated, comments: { nodes: t.comments } } };
    },
    rest: {
      apps: {
        listReposAccessibleToInstallation: async () => ({ data: { total_count: repos.length, repositories: repos } }),
      },
      repos: {
        getContent: async ({ path: filePath, ref }) => {
          const pair = contents[filePath];
          if (!pair) {
            const err = new Error('Not Found');
            err.status = 404;
            throw err;
          }
          return { data: { content: Buffer.from(ref === OLD ? pair.old : pair.new).toString('base64') } };
        },
      },
      pulls: {
        list: async (params) => {
          const full = `${params.owner}/${params.repo}`;
          if (repoErrors[full]) throw new Error(repoErrors[full]);
          return prs[full] || [makePr()];
        },
        getReviewComment: async ({ comment_id }) => {
          const found = Object.values(threads).find((t) => t.comments.some((c) => c.databaseId === comment_id));
          return { data: found ? found.root : ROOT };
        },
        createReplyForReviewComment: async (args) => {
          calls.replies.push(args);
        },
        listReviews: async () => reviews,
        dismissReview: async (args) => {
          calls.dismissed.push(args);
        },
      },
      issues: {
        listComments: async () => (summary.current ? [summary.current] : []),
        updateComment: async (args) => {
          calls.summaryUpdates.push(args);
          summary.current = { ...summary.current, body: args.body };
        },
      },
    },
    paginate: async (fn, params) => fn(params),
  };
  const context = { repo: { owner: 'orih-labs', repo: 'workflows' }, serverUrl: 'https://github.com', payload: {} };
  const core = { info: (msg) => calls.infos.push(msg), warning: (msg) => calls.warnings.push(msg) };
  const env = {
    APP_SLUG: 'orih',
    REOPEN_POLL_STATE: stateFile,
    LLM_URL: 'https://llm.test/v1',
    OPENCODE_AUTH_TOKEN: 'test-token',
    LLM_MODEL: 'test-model',
  };
  const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  return { github, context, core, calls, env, stateFile, readState };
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

const llmAnswer = (content) => {
  const stub = async () => {
    stub.calls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
    };
  };
  stub.calls = 0;
  return stub;
};

const noLlm = async () => {
  throw new Error('LLM should not be called');
};

test('reopens a resolved thread when the anchored code is unchanged (no LLM call)', async () => {
  const h = harness({ contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } }, threads: { T1: makeThread({ isOutdated: false }) } });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.equal(h.calls.replies.length, 1);
  assert.equal(h.calls.replies[0].comment_id, 10);
  assert.match(h.calls.replies[0].body, new RegExp(`<!-- ocr-reopen:${HEAD} -->`));
  assert.match(h.calls.replies[0].body, /Still present at `abcdef1`: the anchored code at `a\.cjs` \(line 3\) is unchanged since `0123456`\./);
  assert.deepEqual(h.readState(), {});
});

test('reopens when the anchor changed and the LLM says still present', async () => {
  const h = harness();
  await withEnv(h.env, () => withFetch(llmAnswer('STILL_PRESENT'), () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.equal(h.calls.replies.length, 1);
  assert.match(h.calls.replies[0].body, /Still present at `abcdef1`: the finding still applies to `a\.cjs` \(line 3\) at the current head\./);
});

test('trusts isOutdated=false: still present without an LLM even when the rest of the file changed', async () => {
  const h = harness({ threads: { T1: makeThread({ isOutdated: false }) } });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.match(h.calls.replies[0].body, /the anchored code at `a\.cjs` \(line 3\) is unchanged/);
});

test('asks the LLM when isOutdated=true even if the old and new file bodies match', async () => {
  const h = harness({ contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } } });
  const llm = llmAnswer('STILL_PRESENT');
  await withEnv(h.env, () => withFetch(llm, () => run(h)));
  assert.equal(llm.calls, 1);
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.match(h.calls.replies[0].body, /the finding still applies/);
});

test('leaves the thread resolved, comments nothing and caches the pair when the LLM says resolved', async () => {
  const h = harness();
  const llm = llmAnswer('RESOLVED');
  await withEnv(h.env, () => withFetch(llm, () => run(h)));
  assert.equal(llm.calls, 1);
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
  assert.equal(h.calls.summaryUpdates.length, 0);
  assert.deepEqual(h.readState(), { T1: HEAD });
});

test('a cached verified-resolved thread is not re-checked while the head is unchanged', async () => {
  const h = harness({ stateInitial: JSON.stringify({ T1: HEAD }) });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.equal(h.calls.threadFetches, 0);
  assert.equal(h.calls.replies.length, 0);
  assert.deepEqual(h.readState(), { T1: HEAD });
  assert.match(h.calls.infos.at(-1), /1 cached/);
});

test('a cache entry for an older head is re-verified', async () => {
  const h = harness({
    contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } },
    threads: { T1: makeThread({ isOutdated: false }) },
    stateInitial: JSON.stringify({ T1: OLD }),
  });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.deepEqual(h.readState(), {});
});

test('a corrupt cache is treated as empty state, not a failure', async () => {
  const h = harness({
    contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } },
    threads: { T1: makeThread({ isOutdated: false }) },
    stateInitial: '{not json',
  });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.deepEqual(h.readState(), {});
});

test('any resolver counts: human, PR author, agent or bot', async () => {
  const threads = {};
  ['alice', 'pull-author', 'orih-labs[bot]', 'coderabbitai[bot]'].forEach((login, i) => {
    threads[`T${i + 1}`] = makeThread({ id: `T${i + 1}`, databaseId: 10 + i, isOutdated: false, resolvedBy: { login } });
  });
  const h = harness({ threads, contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } } });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1', 'T2', 'T3', 'T4']);
  assert.equal(h.calls.replies.length, 4);
});

test('threads without a resolver, still open, or not OCR findings are ignored', async () => {
  const threads = {
    T1: makeThread({ id: 'T1', databaseId: 10, resolvedBy: null }),
    T2: makeThread({ id: 'T2', databaseId: 11, isResolved: false }),
    T3: makeThread({
      id: 'T3',
      databaseId: 12,
      root: { ...ROOT, body: 'Some human review comment', user: { login: 'coderabbitai[bot]' } },
    }),
  };
  const h = harness({ threads, contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } } });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.equal(h.calls.listCalls, 1);
  assert.equal(h.calls.threadFetches, 0);
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
});

test('draft PRs, bot PRs, fork heads and closed PRs are skipped', async () => {
  const h = harness({
    contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } },
    threads: { T1: makeThread({ isOutdated: false }) },
    prs: {
      'orih-labs/workflows': [
        makePr({ number: 1, draft: true }),
        makePr({ number: 2, user: { login: 'dependabot[bot]', type: 'Bot' } }),
        makePr({ number: 3, head: { sha: HEAD, repo: { full_name: 'someone/workflows' } } }),
        makePr({ number: 4, state: 'closed' }),
        makePr({ number: 5 }),
      ],
    },
  });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.equal(h.calls.listCalls, 1);
  assert.deepEqual(h.calls.unresolved, ['T1']);
});

test('does not reopen on an ambiguous verdict and records it in the sticky summary', async () => {
  const h = harness();
  await withEnv(h.env, () => withFetch(llmAnswer('I am not sure, maybe still broken'), () => run(h)));
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
  assert.equal(h.calls.summaryUpdates.length, 1);
  const body = h.calls.summaryUpdates[0].body;
  assert.match(body, /could not verify at `abcdef1` \(ambiguous LLM verdict\)/);
  assert.match(body, /<!-- ocr-summary -->/);
  assert.deepEqual(h.readState(), { T1: `unknown@${HEAD}` });
});

test('does not reopen on an LLM error and records it in the sticky summary', async () => {
  const h = harness();
  await withEnv(h.env, () => withFetch(async () => ({ ok: false, status: 503, text: async () => 'unavailable' }), () => run(h)));
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
  assert.equal(h.calls.summaryUpdates.length, 1);
  assert.match(h.calls.summaryUpdates[0].body, /could not verify at `abcdef1` \(LLM error: LLM request failed \(503\)/);
  assert.deepEqual(h.readState(), { T1: `unknown@${HEAD}` });
});

test('stops reopening after the cap at the same head and lists the thread in the sticky summary', async () => {
  const marker = `<!-- ocr-reopen:${HEAD} -->`;
  const thread = makeThread({
    isOutdated: false,
    comments: [
      { databaseId: 10, body: ROOT.body },
      { databaseId: 21, body: `${marker}\nStill present at \`abcdef1\`: first.` },
      { databaseId: 22, body: `${marker}\nStill present at \`abcdef1\`: second.` },
    ],
  });
  const h = harness({ threads: { T1: thread }, contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } } });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
  assert.equal(h.calls.summaryUpdates.length, 1);
  assert.match(h.calls.summaryUpdates[0].body, /resolved but still failing at `abcdef1` \(reopen cap reached\)/);
  assert.deepEqual(h.readState(), { T1: `capped@${HEAD}` });
});

test('cached unverified and capped results are skipped until the head moves', async () => {
  const marker = `<!-- ocr-reopen:${HEAD} -->`;
  const capped = makeThread({
    id: 'T2',
    databaseId: 11,
    comments: [
      { databaseId: 11, body: ROOT.body },
      { databaseId: 21, body: `${marker}\nStill present at \`abcdef1\`: first.` },
      { databaseId: 22, body: `${marker}\nStill present at \`abcdef1\`: second.` },
    ],
  });
  const stateInitial = JSON.stringify({ T1: `unknown@${HEAD}`, T2: `capped@${HEAD}` });
  const h = harness({ threads: { T1: makeThread(), T2: capped }, stateInitial });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.equal(h.calls.threadFetches, 0);
  assert.equal(h.calls.summaryUpdates.length, 0);
  assert.deepEqual(h.readState(), { T1: `unknown@${HEAD}`, T2: `capped@${HEAD}` });
  assert.match(h.calls.infos.at(-1), /2 cached/);
});

test('after the cap a verified fixed thread is not listed as still failing', async () => {
  const marker = `<!-- ocr-reopen:${HEAD} -->`;
  const thread = makeThread({
    comments: [
      { databaseId: 10, body: ROOT.body },
      { databaseId: 21, body: `${marker}\nStill present at \`abcdef1\`: first.` },
      { databaseId: 22, body: `${marker}\nStill present at \`abcdef1\`: second.` },
    ],
  });
  const h = harness({ threads: { T1: thread } });
  await withEnv(h.env, () => withFetch(llmAnswer('RESOLVED'), () => run(h)));
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
  assert.equal(h.calls.summaryUpdates.length, 0);
  assert.deepEqual(h.readState(), { T1: HEAD });
});

test('an anchor file missing at head is resolved silently without an LLM call', async () => {
  const h = harness({ contents: {} });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, []);
  assert.equal(h.calls.replies.length, 0);
  assert.equal(h.calls.summaryUpdates.length, 0);
  assert.deepEqual(h.readState(), { T1: HEAD });
});

test('reopen dismisses a stale bot approval submitted at the same head', async () => {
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
    { id: 902, state: 'APPROVED', commit_id: HEAD, user: { login: 'alice' }, body: 'LGTM' },
  ];
  const h = harness({ reviews, contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } }, threads: { T1: makeThread({ isOutdated: false }) } });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.calls.unresolved, ['T1']);
  assert.deepEqual(h.calls.dismissed.map((d) => d.review_id), [900]);
});

test('LLM verifications are capped per run while unchanged-anchor checks still run', async () => {
  const threads = {};
  for (let i = 1; i <= 12; i += 1) {
    threads[`T${i}`] = makeThread({ id: `T${i}`, databaseId: 10 + i });
  }
  threads.T13 = makeThread({ id: 'T13', databaseId: 30, isOutdated: false, root: { ...ROOT, id: 30, path: 'b.cjs' } });
  const h = harness({
    threads,
    contents: {
      'a.cjs': { old: OLD_CONTENT, new: NEW_CONTENT },
      'b.cjs': { old: 'same\n', new: 'same\n' },
    },
  });
  const llm = llmAnswer('RESOLVED');
  await withEnv(h.env, () => withFetch(llm, () => run(h)));
  assert.equal(llm.calls, 10);
  assert.equal(h.calls.replies.length, 1);
  assert.equal(h.calls.replies[0].comment_id, 30);
  assert.deepEqual(Object.keys(h.readState()).sort(), ['T1', 'T10', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9']);
  assert.match(h.calls.infos.at(-1), /LLM verifications 10\/10/);
});

test('a failing repository is skipped so the other repositories still get polled', async () => {
  const h = harness({
    repos: [
      { full_name: 'orih-labs/broken', archived: false },
      { full_name: 'orih-labs/workflows', archived: false },
    ],
    repoErrors: { 'orih-labs/broken': 'Resource not accessible by integration' },
    contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } },
    threads: { T1: makeThread({ isOutdated: false }) },
  });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.ok(h.calls.warnings.some((w) => w.includes('Skipping repository orih-labs/broken')));
  assert.deepEqual(h.calls.unresolved, ['T1']);
});

test('cached state is not pruned when a repository failed in the same run', async () => {
  const h = harness({
    repos: [
      { full_name: 'orih-labs/broken', archived: false },
      { full_name: 'orih-labs/workflows', archived: false },
    ],
    repoErrors: { 'orih-labs/broken': 'Forbidden' },
    contents: { 'a.cjs': { old: OLD_CONTENT, new: OLD_CONTENT } },
    threads: { T1: makeThread({ isOutdated: false }) },
    stateInitial: JSON.stringify({ TZ: HEAD }),
  });
  await withEnv(h.env, () => withFetch(noLlm, () => run(h)));
  assert.deepEqual(h.readState(), { TZ: HEAD });
});
