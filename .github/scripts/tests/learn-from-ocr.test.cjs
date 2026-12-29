'use strict';
// Self-check for learn-from-ocr against a stubbed GitHub client and a stubbed
// LLM endpoint.
const assert = require('node:assert/strict');
const test = require('node:test');
const { withEnv } = require('./helpers.cjs');
const {
  selectResolvedOcrThreads,
  isEligibleOcrThread,
  threadHash,
  buildFindingItem,
  detectIndent,
  parseTriage,
  verdictFor,
  buildTriageReply,
  readSettings,
  skipReason,
} = require('../learn-from-ocr.cjs');

const FINDING_PATH = 'apps/server/src/example.ts';
const ANCHORED_COMMIT = 'abc1234def567890';
const EXAMPLE_CODE = 'const example = 1;\n';
const DEFAULT_RULES_PATH = '.opencodereview/rule.json';
const DEFAULT_BRANCH_PREFIX = 'chore/learn-ocr-';

const OCR_ROOT = {
  databaseId: 11,
  body: '![bug · medium](b) <!-- ocr-1-2-ab12cd34 --> problem',
  path: FINDING_PATH,
  original_commit_id: ANCHORED_COMMIT,
};

function thread(overrides = {}) {
  return {
    id: 'T1',
    isResolved: true,
    isOutdated: false,
    comments: { nodes: [OCR_ROOT] },
    ...overrides,
  };
}

test('selectResolvedOcrThreads keeps only resolved, unlearned, OCR-rooted threads', () => {
  const threads = [
    thread(), // eligible
    thread({ id: 'T2', isResolved: false }), // unresolved
    thread({ id: 'T3', comments: { nodes: [{ databaseId: 31, body: 'plain comment' }] } }), // no OCR marker
    thread({ id: 'T4', comments: { nodes: [OCR_ROOT, { databaseId: 41, body: '<!-- ocr-learned:1-2 -->' }] } }), // learned
    thread({ id: 'T5' }), // eligible again
  ];
  const selected = selectResolvedOcrThreads(threads);
  assert.deepEqual(selected.map((t) => t.id), ['T1', 'T5']);
});

test('selectResolvedOcrThreads caps the run', () => {
  const threads = Array.from({ length: 9 }, (_, i) => thread({ id: `T${i}` }));
  assert.equal(selectResolvedOcrThreads(threads).length, 6);
  assert.equal(selectResolvedOcrThreads(threads, { max: 2 }).length, 2);
  // Boundary values of the cap itself.
  assert.equal(selectResolvedOcrThreads(threads, { max: 0 }).length, 0);
  assert.equal(selectResolvedOcrThreads(threads, { max: 9 }).length, 9);
  assert.equal(selectResolvedOcrThreads(threads, { max: 20 }).length, 9);
  assert.equal(selectResolvedOcrThreads([], { max: 5 }).length, 0);
  assert.equal(selectResolvedOcrThreads(undefined).length, 0);
});

test('isEligibleOcrThread rejects malformed threads without throwing', () => {
  assert.equal(isEligibleOcrThread(null), false);
  assert.equal(isEligibleOcrThread({}), false);
  assert.equal(isEligibleOcrThread({ comments: {} }), false);
  assert.equal(isEligibleOcrThread({ comments: { nodes: [] } }), false);
  assert.equal(isEligibleOcrThread({ comments: { nodes: [{}] } }), false);
  assert.equal(isEligibleOcrThread({ isResolved: true }), false);
  // A falsy resolved state is not an eligibility signal.
  assert.equal(isEligibleOcrThread({ isResolved: 'true', comments: { nodes: [OCR_ROOT] } }), false);
  assert.equal(isEligibleOcrThread(thread()), true);
});

test('isEligibleOcrThread rejects learned markers wherever they sit', () => {
  assert.equal(isEligibleOcrThread(thread({ comments: { nodes: [OCR_ROOT, { databaseId: 41, body: '<!-- ocr-learned:1-1 -->' }] } })), false);
  assert.equal(isEligibleOcrThread(thread({ comments: { nodes: [OCR_ROOT, { databaseId: 41, body: 'chat <!-- ocr-learned:1-1 -->' }] } })), false);
  // A reply that only mentions the marker in prose is not a learning marker.
  assert.equal(isEligibleOcrThread(thread({ comments: { nodes: [OCR_ROOT, { databaseId: 41, body: 'someone mentioned ocr-learned in prose' }] } })), true);
  // A thread whose root is not an OCR finding is never eligible, learned or not.
  assert.equal(isEligibleOcrThread(thread({ comments: { nodes: [{ databaseId: 41, body: '<!-- ocr-learned-other -->' }, OCR_ROOT] } })), false);
});

test('readSettings validates the PR number and applies defaults', async () => {
  await withEnv({ PR_NUMBER: '', RULES_PATH: '', LEARNINGS_PATH: '', PR_BRANCH_PREFIX: '' }, async () => {
    assert.throws(() => readSettings(process.env), /Invalid PR_NUMBER/);
    assert.throws(() => readSettings({ PR_NUMBER: '0' }), /Invalid PR_NUMBER/);
    assert.throws(() => readSettings({ PR_NUMBER: 'nope' }), /Invalid PR_NUMBER/);
    const settings = readSettings({ PR_NUMBER: '42' });
    assert.deepEqual(settings, {
      prNumber: 42,
      rulesPath: DEFAULT_RULES_PATH,
      learningsPath: '',
      branchPrefix: DEFAULT_BRANCH_PREFIX,
    });
    const custom = readSettings({ PR_NUMBER: '7', RULES_PATH: 'a.json', LEARNINGS_PATH: 'b.md', PR_BRANCH_PREFIX: 'p-' });
    assert.equal(custom.rulesPath, 'a.json');
    assert.equal(custom.learningsPath, 'b.md');
    assert.equal(custom.branchPrefix, 'p-');
  });
});

test('threadHash falls back to the comment id when the marker is missing', () => {
  assert.equal(threadHash(thread()), 'ab12cd34');
  assert.equal(
    threadHash({ comments: { nodes: [{ databaseId: 77, body: 'no marker' }] } }),
    'comment-77'
  );
});

test('buildFindingItem strips html comments from the finding body', () => {
  const item = buildFindingItem(thread(), 1);
  assert.equal(item.index, 1);
  assert.equal(item.hash, 'ab12cd34');
  assert.equal(item.commentId, 11);
  assert.equal(item.path, FINDING_PATH);
  assert.equal(item.originalCommitId, 'abc1234def567890');
  assert.ok(!item.body.includes('<!--'));
  assert.ok(item.body.includes('problem'));
});

test('detectIndent keeps the file style', () => {
  assert.equal(detectIndent('{\n    "rules": []\n}\n'), 4);
  assert.equal(detectIndent('{\n  "rules": []\n}\n'), 2);
  assert.equal(detectIndent(''), 2);
});

test('parseTriage keeps only well-formed verdicts and caps rules', () => {
  const parsed = parseTriage(
    JSON.stringify({
      verdicts: [
        { index: 1, verdict: 'false_positive', justification: 'the gate answers BANNED first' },
        { index: 2, verdict: 'nonsense', justification: 'bad' },
        { index: 'x', verdict: 'valid', justification: 'bad index' },
        { index: 3, verdict: 'valid' }, // missing justification
      ],
      rules: [
        { finding: 1, path: 'apps/**', rule: 'rule one' },
        { finding: 2, path: 'apps/**', rule: 'finding without a false-positive verdict' },
        { path: 'apps/**', rule: 'rule without a finding' },
        { finding: 1, rule: 'no path' },
        { finding: 1, path: 42, rule: 'bad path' },
      ],
    }),
    { warning() {} }
  );
  assert.equal(parsed.verdicts.length, 1);
  assert.equal(parsed.verdicts[0].verdict, 'false_positive');
  assert.deepEqual(parsed.rules, [{ path: 'apps/**', rule: 'rule one' }]);
});

test('parseTriage returns null on non-JSON output', () => {
  assert.equal(parseTriage('not json', { warning() {} }), null);
});

test('verdictFor defaults to cannot_verify', () => {
  const findings = [{ index: 1 }, { index: 2 }];
  assert.equal(verdictFor(findings, [], 2).verdict, 'cannot_verify');
  assert.equal(verdictFor(findings, [{ index: 1, verdict: 'valid', justification: 'x' }], 1).verdict, 'valid');
});

test('buildTriageReply carries the learned marker', () => {
  const reply = buildTriageReply({ index: 3, verdict: 'false_positive', justification: 'why' });
  assert.match(reply, /^<!-- ocr-learned:\d+-3 -->/);
  assert.ok(reply.includes('`false_positive`'));
  assert.ok(reply.includes('why'));
});

test('skipReason only skips self-generated learning branches', () => {
  const pr = { head: { ref: 'feat/something' } };
  assert.equal(skipReason(pr, DEFAULT_BRANCH_PREFIX), '');
  assert.match(skipReason({ head: { ref: 'chore/learn-ocr-planning-poker-pr-9-1' }, }, DEFAULT_BRANCH_PREFIX), /Skipping self-generated/);
  assert.match(skipReason(null, DEFAULT_BRANCH_PREFIX), /does not contain a pull request/);
});

test('run triages resolved threads and opens a rules PR', async () => {
  const calls = { replies: [], comments: [], files: [], refs: [], prs: [], order: [] };
  const track = (label) => calls.order.push(label);
  const llmAnswer = JSON.stringify({
    verdicts: [{ index: 1, verdict: 'false_positive', justification: 'the gate answers BANNED first' }],
    rules: [{ finding: 1, path: 'apps/**', rule: 'do not report unsupported topologies' }],
  });
  const github = {
    graphql: async () => ({
      repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread()] } } },
    }),
    rest: {
      pulls: {
        get: async () => ({
          data: {
            head: { sha: 'abcdef1234567890', ref: 'feat/x', repo: { full_name: 'orih-labs/planning-poker' } },
            base: { ref: 'main' },
            number: 177,
            title: 'fix: something',
          },
        }),
        createReplyForReviewComment: async (args) => {
          track('reply');
          calls.replies.push(args);
        },
        create: async (args) => {
          track('pr');
          calls.prs.push(args);
          return { data: { html_url: 'https://github.com/orih-labs/planning-poker/pull/999' } };
        },
      },
      repos: {
        getContent: async ({ path }) => {
          calls.files.push(path);
          if (path === DEFAULT_RULES_PATH) {
            return {
              data: {
                sha: 'r1',
                content: Buffer.from('{\n    "rules": []\n}\n', 'utf8').toString('base64'),
              },
            };
          }
          if (path === FINDING_PATH) {
            return {
              data: {
                sha: 'f1',
                content: Buffer.from(EXAMPLE_CODE, 'utf8').toString('base64'),
              },
            };
          }
          const err = new Error('not found');
          err.status = 404;
          throw err;
        },
        createOrUpdateFileContents: async (args) => {
          track('write');
          calls.files.push(`write:${args.path}`);
        },
      },
      git: {
        getRef: async () => ({ data: { object: { sha: 'base-sha' } } }),
        createRef: async (args) => {
          track('ref');
          calls.refs.push(args.ref);
        },
      },
      issues: { createComment: async (args) => {
        track('comment');
        calls.comments.push(args);
      } },
    },
  };
  const core = { info() {}, warning() {} };
  const fetchCalls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), body: JSON.parse(init.body) });
    return {
      ok: true,
      text: async () => JSON.stringify({ choices: [{ message: { content: llmAnswer } }] }),
    };
  };

  try {
    await withEnv(
      {
        PR_NUMBER: '177',
        RULES_PATH: DEFAULT_RULES_PATH,
        LEARNINGS_PATH: '.agents/rules/review-learnings.md',
        PR_BRANCH_PREFIX: DEFAULT_BRANCH_PREFIX,
        LLM_URL: 'http://llm.test/v1',
        OPENCODE_AUTH_TOKEN: 't',
        LLM_MODEL: 'm',
      },
      async () => {
        const run = require('../learn-from-ocr.cjs');
        await run({ github, context: { repo: { owner: 'orih-labs', repo: 'planning-poker' }, runId: 42 }, core });
      }
    );
  } finally {
    globalThis.fetch = prevFetch;
  }

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].body.messages[0].role, 'system');
  const userPayload = JSON.parse(fetchCalls[0].body.messages[1].content);
  assert.equal(userPayload.findings.length, 1);
  // The finding is verified against the code at the anchored commit as well as
  // the current head.
  assert.equal(userPayload.code[0].path, FINDING_PATH);
  assert.equal(userPayload.code[0].anchored_commit, 'abc1234');
  assert.ok(userPayload.code[0].content.includes(EXAMPLE_CODE.trim()));
  assert.ok(userPayload.code[0].anchored_content.includes(EXAMPLE_CODE.trim()));

  assert.equal(calls.replies.length, 1);
  assert.match(calls.replies[0].body, /^<!-- ocr-learned:\d+-1 -->/);

  assert.equal(calls.refs.length, 1);
  assert.match(calls.refs[0], /^refs\/heads\/chore\/learn-ocr-planning-poker-pr-177-42$/);
  assert.deepEqual(
    calls.files.filter((p) => String(p).startsWith('write:')),
    ['write:.opencodereview/rule.json', 'write:.agents/rules/review-learnings.md']
  );
  assert.equal(calls.prs.length, 1);
  assert.equal(calls.prs[0].title, 'chore(review): learn rules from OCR threads on pr #177');
  assert.equal(calls.comments.length, 1);
  assert.match(calls.comments[0].body, /distilled \*\*1\*\* new suppression rule/);

  // Learned markers are only recorded after the durable outcome exists.
  const replyAt = calls.order.indexOf('reply');
  assert.ok(calls.order.indexOf('pr') < replyAt, 'the rules PR must exist before the learned markers');
  assert.ok(calls.order.indexOf('comment') > replyAt);
});

test('run skips when nothing is eligible', async () => {
  let llmCalled = 0;
  const github = {
    graphql: async () => ({
      repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread({ isResolved: false })] } } },
    }),
    rest: { pulls: { get: async () => ({ data: { head: { sha: 'a', ref: 'feat/x' }, base: { ref: 'main' } } }) } },
  };
  const core = { info() {}, warning() {} };
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    llmCalled += 1;
    throw new Error('LLM must not be called');
  };
  try {
    await withEnv({ PR_NUMBER: '5', LLM_URL: 'http://llm.test/v1', OPENCODE_AUTH_TOKEN: 't' }, async () => {
      const run = require('../learn-from-ocr.cjs');
      await run({ github, context: { repo: { owner: 'orih-labs', repo: 'planning-poker' }, runId: 1 }, core });
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
  assert.equal(llmCalled, 0);
});
