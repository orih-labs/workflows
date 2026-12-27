const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const run = require('../status-finalize.cjs');

const RUN_TAG = '900-1';

function harness(body) {
  const calls = { updates: [] };
  const comment = { id: 77, user: { login: 'orih-bot[bot]' }, body };
  const github = {
    paginate: async () => [comment],
    rest: {
      issues: {
        updateComment: async (args) => {
          calls.updates.push(args);
        },
      },
    },
  };
  const context = { repo: { owner: 'orih-labs', repo: 'workflows' }, serverUrl: 'https://github.com', runId: 900, runAttempt: 1 };
  const core = { info() {}, warning() {} };
  return { github, context, core, calls };
}

async function finalize(body, extraEnv = {}) {
  const h = harness(body);
  const keys = {
    PR_NUMBER: '12',
    GITHUB_RUN_ID: '900',
    GITHUB_RUN_ATTEMPT: '1',
    APP_SLUG: 'orih-bot',
    OCR_OUTCOME: 'success',
    COMMENTS_TOTAL: '0',
    COMMENTS_INLINE: '0',
    RUNNER_TEMP: os.tmpdir(),
    ...extraEnv,
  };
  const saved = {};
  for (const [key, value] of Object.entries(keys)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    await run(h);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return h.calls;
}

test('clean run without any run marker still finalizes and stamps the run tag', async () => {
  const calls = await finalize('<!-- ocr-summary -->\n<!-- ocr-checkpoint:abc -->\n\n### summary');
  assert.equal(calls.updates.length, 1);
  const body = calls.updates[0].body;
  assert.match(body, /OpenCodeReview — review complete/);
  assert.equal(body.split('<!-- ocr-final-status:end -->').length - 1, 1);
  assert.ok(body.includes(`<!-- ocr-final-run:${RUN_TAG} -->\n<!-- ocr-final-status:end -->`));
});

test('stamp replaces any older final block and lands directly before the closing marker', async () => {
  const stale = [
    '<!-- ocr-summary -->',
    '',
    '<!-- ocr-final-status:start -->',
    'old block',
    '<!-- ocr-final-status:end -->',
    '',
    'leftover text',
  ].join('\n');
  const calls = await finalize(stale);
  assert.equal(calls.updates.length, 1);
  const body = calls.updates[0].body;
  assert.equal(body.split('<!-- ocr-final-status:end -->').length - 1, 1);
  assert.ok(body.includes(`<!-- ocr-final-run:${RUN_TAG} -->\n<!-- ocr-final-status:end -->`));
  assert.ok(body.includes('leftover text'));
});

test('own status marker finalizes', async () => {
  const calls = await finalize(`<!-- ocr-summary -->\n<!-- ocr-status-run:${RUN_TAG} -->\n\nplaceholder`);
  assert.equal(calls.updates.length, 1);
});

test('auto-resolved count is folded into the sticky summary', async () => {
  const withCount = await finalize('<!-- ocr-summary -->\n### summary', { AUTO_RESOLVED: '3' });
  assert.match(withCount.updates[0].body, /- \[x\] Auto-resolved 3 outdated finding\(s\)/);
  const withoutCount = await finalize('<!-- ocr-summary -->\n### summary', { AUTO_RESOLVED: '0' });
  assert.doesNotMatch(withoutCount.updates[0].body, /Auto-resolved/);
});

test('marker from another run backs off untouched', async () => {
  for (const body of [
    '<!-- ocr-summary -->\n<!-- ocr-status-run:900-0 -->\n\nplaceholder',
    '<!-- ocr-summary -->\n<!-- ocr-summary-run:900-0 -->\n\nsummary',
    '<!-- ocr-summary -->\n<!-- ocr-final-run:900-0 -->\n<!-- ocr-final-status:end -->\n\nfinal',
  ]) {
    const calls = await finalize(body);
    assert.equal(calls.updates.length, 0, body);
  }
});
