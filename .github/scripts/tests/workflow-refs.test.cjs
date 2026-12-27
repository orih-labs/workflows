const test = require('node:test');
const assert = require('node:assert/strict');
const { contentsUrl, collectWorkflowRefs, loadWorkflowChunks } = require('../lib/workflow-refs.cjs');

function stubFetch(bodies) {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    const body = bodies[url];
    if (body === undefined) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => body };
  };
  return { fetchFn, calls };
}

test('contentsUrl encodes path segments and ref', () => {
  assert.equal(
    contentsUrl('orih-labs', 'workflows', '.github/workflows/code review.yml', 'abc 123'),
    'https://api.github.com/repos/orih-labs/workflows/contents/.github/workflows/code%20review.yml?ref=abc%20123',
  );
});

test('collectWorkflowRefs dedupes pinned refs and skips removed or non-workflow files', async () => {
  const { fetchFn, calls } = stubFetch({
    [contentsUrl('orih-labs', 'workflows', '.github/workflows/zz-remote-only.yml', 'headsha')]:
      'jobs:\n  r:\n    uses: orih-labs/workflows/.github/workflows/code-review.yml@7f35bd2\n  s:\n    uses: orih-labs/workflows/.github/workflows/code-review.yml@7f35bd2\n',
  });
  const refs = await collectWorkflowRefs({
    owner: 'orih-labs',
    repo: 'workflows',
    headSha: 'headsha',
    headersRaw: {},
    fetchFn,
    files: [
      { status: 'modified', filename: '.github/workflows/zz-remote-only.yml' },
      { status: 'removed', filename: '.github/workflows/zz-removed-only.yml' },
      { status: 'added', filename: 'README.md' },
    ],
  });
  assert.deepEqual(refs, [{ r: 'workflows', p: '.github/workflows/code-review.yml', s: '7f35bd2' }]);
  assert.equal(calls.length, 1);
});

test('loadWorkflowChunks follows local refs, dedupes and skips missing files', async () => {
  const urlA = contentsUrl('orih-labs', 'workflows', '.github/workflows/zz-a.yml', 'sha1');
  const urlB = contentsUrl('orih-labs', 'workflows', '.github/workflows/zz-b.yml', 'sha1');
  const { fetchFn, calls } = stubFetch({
    [urlA]: 'jobs:\n  a:\n    uses: ./.github/workflows/zz-b.yml\n  b:\n    uses: ./.github/workflows/zz-missing.yml\n  c:\n    uses: ./.github/workflows/zz-a.yml\n',
    [urlB]: 'name: second\n',
  });
  const { chunks, totalBytes } = await loadWorkflowChunks({
    owner: 'orih-labs',
    refs: [{ r: 'workflows', p: '.github/workflows/zz-a.yml', s: 'sha1' }],
    headersRaw: {},
    fetchFn,
  });
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].includes('### Referenced reusable workflow: orih-labs/workflows/.github/workflows/zz-a.yml@sha1'));
  assert.ok(chunks[1].includes('name: second'));
  assert.equal(totalBytes, chunks.reduce((sum, chunk) => sum + chunk.split('```yaml\n')[1].split('\n```')[0].length, 0));
  assert.equal(calls.length, 3);
});

test('loadWorkflowChunks truncates to the byte budget and caps workflows', async () => {
  const urlA = contentsUrl('orih-labs', 'workflows', '.github/workflows/zz-long.yml', 'sha1');
  const urlB = contentsUrl('orih-labs', 'workflows', '.github/workflows/zz-second.yml', 'sha1');
  const { fetchFn, calls } = stubFetch({
    [urlA]: 'y'.repeat(50),
    [urlB]: 'z'.repeat(50),
  });
  const truncated = await loadWorkflowChunks({
    owner: 'orih-labs',
    refs: [{ r: 'workflows', p: '.github/workflows/zz-long.yml', s: 'sha1' }],
    headersRaw: {},
    fetchFn,
    maxBytes: 10,
  });
  assert.equal(truncated.totalBytes, 10);
  assert.ok(truncated.chunks[0].includes('y'.repeat(10)));
  assert.ok(!truncated.chunks[0].includes('y'.repeat(11)));

  const capped = await loadWorkflowChunks({
    owner: 'orih-labs',
    refs: [
      { r: 'workflows', p: '.github/workflows/zz-long.yml', s: 'sha1' },
      { r: 'workflows', p: '.github/workflows/zz-second.yml', s: 'sha1' },
    ],
    headersRaw: {},
    fetchFn,
    maxWorkflows: 1,
  });
  assert.equal(capped.chunks.length, 1);
  assert.equal(calls.length, 2);
});
