const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVerdict, lineRange, verifyFinding } = require('../lib/verify-finding.cjs');

test('parseVerdict accepts only an explicit verdict', () => {
  assert.equal(parseVerdict('STILL_PRESENT'), 'still present');
  assert.equal(parseVerdict('still present'), 'still present');
  assert.equal(parseVerdict('```\nRESOLVED\n```'), 'resolved');
  assert.equal(parseVerdict('Verdict: resolved'), 'resolved');
  assert.equal(parseVerdict('"still_present"'), 'still present');
  assert.equal(parseVerdict('I think the issue is probably resolved'), 'unknown');
  assert.equal(parseVerdict('STILL_PRESENT\nRESOLVED'), 'unknown');
  assert.equal(parseVerdict(''), 'unknown');
  assert.equal(parseVerdict(null), 'unknown');
});

test('lineRange covers multi-line findings and misses', () => {
  assert.deepEqual(lineRange({ original_line: 7 }), [7, 7]);
  assert.deepEqual(lineRange({ original_line: 10, original_start_line: 4 }), [4, 10]);
  assert.deepEqual(lineRange({ line: 2, start_line: 2 }), [2, 2]);
  assert.equal(lineRange({ body: 'file-level' }), null);
});

test('a fix applied elsewhere in the same file still asks the LLM', async () => {
  const OLD = '0123456789abcdef0123456789abcdef01234567';
  const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
  const root = {
    path: 'a.cjs',
    line: 3,
    original_line: 3,
    original_commit_id: OLD,
    body: '<!-- ocr-1-3-abc123 -->\nFinding text',
    diff_hunk: '@@',
  };
  const files = {
    [OLD]: 'const a = 1;\nconst b = 2;\nbad();\n',
    [HEAD]: 'const a = 1;\nconst b = 2;\nbad();\nconst fix = 3;\n',
  };
  const github = {
    rest: {
      repos: {
        getContent: async ({ ref }) => ({
          data: { content: Buffer.from(files[ref]).toString('base64') },
        }),
      },
    },
  };
  const core = { warning() {} };
  const saved = {};
  for (const [key, value] of Object.entries({
    LLM_URL: 'https://llm.test/v1',
    OPENCODE_AUTH_TOKEN: 'token',
    LLM_MODEL: 'model',
  })) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  const prevFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: 'RESOLVED' } }] }),
    };
  };
  try {
    const result = await verifyFinding({ github, owner: 'o', repo: 'r', headSha: HEAD, root, core });
    assert.equal(calls, 1);
    assert.equal(result.verdict, 'resolved');
    assert.equal(result.source, 'llm');
  } finally {
    globalThis.fetch = prevFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

async function withLlm(answer, fn) {
  const saved = {};
  for (const [key, value] of Object.entries({
    LLM_URL: 'https://llm.test/v1',
    OPENCODE_AUTH_TOKEN: 'token',
    LLM_MODEL: 'model',
  })) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  const prevFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: answer } }] }),
    };
  };
  try {
    await fn(() => calls);
  } finally {
    globalThis.fetch = prevFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const OLD_SHA = '0123456789abcdef0123456789abcdef01234567';
const HEAD_SHA = 'abcdef1234567890abcdef1234567890abcdef12';

test('an anchor file missing at head resolves without an LLM call', async () => {
  const root = { path: 'gone.cjs', original_line: 2, original_commit_id: OLD_SHA, body: 'Finding', diff_hunk: '@@' };
  const github = {
    rest: {
      repos: {
        getContent: async ({ ref }) => {
          if (ref === HEAD_SHA) throw Object.assign(new Error('Not Found'), { status: 404 });
          return { data: { content: Buffer.from('a\nb\nc\n').toString('base64') } };
        },
      },
    },
  };
  await withLlm('STILL_PRESENT', async (calls) => {
    const result = await verifyFinding({ github, owner: 'o', repo: 'r', headSha: HEAD_SHA, root, core: { warning() {} } });
    assert.equal(result.verdict, 'resolved');
    assert.equal(result.source, 'missing-file');
    assert.equal(calls(), 0);
  });
});

test('LLM verification stops once the run budget is spent', async () => {
  const root = { path: 'a.cjs', original_line: 3, original_commit_id: OLD_SHA, body: 'Finding', diff_hunk: '@@' };
  const github = {
    rest: {
      repos: {
        getContent: async ({ ref }) => ({
          data: { content: Buffer.from(ref === OLD_SHA ? 'old\n' : 'new\n').toString('base64') },
        }),
      },
    },
  };
  await withLlm('RESOLVED', async (calls) => {
    const budget = { max: 1, used: 0 };
    const first = await verifyFinding({ github, owner: 'o', repo: 'r', headSha: HEAD_SHA, root, core: { warning() {} }, llmBudget: budget });
    const second = await verifyFinding({ github, owner: 'o', repo: 'r', headSha: HEAD_SHA, root, core: { warning() {} }, llmBudget: budget });
    assert.equal(first.verdict, 'resolved');
    assert.equal(second.verdict, 'skipped');
    assert.equal(calls(), 1);
  });
});
