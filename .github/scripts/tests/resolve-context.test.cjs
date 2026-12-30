const test = require('node:test');
const assert = require('node:assert/strict');
const { sliceUtf8Bytes, loadRepoGuidance } = require('../resolve-context.cjs');

function makeCore() {
  const warnings = [];
  return {
    warnings,
    warning: (msg) => warnings.push(msg),
    info: () => {},
  };
}

test('sliceUtf8Bytes cuts on UTF-8 character boundaries', () => {
  assert.equal(sliceUtf8Bytes('abcdef', 4), 'abcd');
  assert.equal(sliceUtf8Bytes('界界界', 7), '界界');
  assert.equal(sliceUtf8Bytes('界界界', 6), '界界');
  assert.equal(sliceUtf8Bytes('界', 2), '');
  assert.equal(sliceUtf8Bytes('abc', 0), '');
});

test('loadRepoGuidance fetches from baseRef via API and ignores missing/empty files', async () => {
  const calls = [];
  const files = {
    'AGENTS.md': 'Follow repository conventions.',
    'CLAUDE.md': '   \n  ',
  };
  const fetchFn = async (url) => {
    calls.push(url);
    const match = Object.keys(files).find((name) => url.includes(`/contents/${name}?ref=main`));
    if (!match) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => files[match] };
  };
  const core = makeCore();
  const result = await loadRepoGuidance({
    owner: 'orih-labs',
    repo: 'planning-poker',
    baseRef: 'main',
    headersRaw: {},
    core,
    fetchFn,
  });

  assert.equal(result.chunks.length, 1);
  assert.match(result.chunks[0], /Repository guidance: AGENTS\.md/);
  assert.equal(result.totalBytes, Buffer.byteLength('Follow repository conventions.', 'utf8'));
  assert.ok(calls.every((u) => u.endsWith('?ref=main')));
});

test('loadRepoGuidance enforces per-file and total UTF-8 byte limits', async () => {
  const big = '界'.repeat(10000); // 30,000 UTF-8 bytes
  const fetchFn = async () => ({ ok: true, status: 200, text: async () => big });
  const core = makeCore();
  const result = await loadRepoGuidance({
    owner: 'orih-labs',
    repo: 'planning-poker',
    baseRef: 'main',
    headersRaw: {},
    core,
    fetchFn,
  });

  assert.equal(result.chunks.length, 2);
  assert.ok(result.totalBytes <= 20000);
  assert.ok(result.chunks.every((c) => c.includes('_(truncated)_')));
});

test('loadRepoGuidance warns and continues when a fetch throws', async () => {
  const fetchFn = async (url) => {
    if (url.includes('AGENTS.md')) throw new Error('network down');
    if (url.includes('CLAUDE.md')) return { ok: true, status: 200, text: async () => 'Architecture notes.' };
    return { ok: false, status: 404, text: async () => '' };
  };
  const core = makeCore();
  const result = await loadRepoGuidance({
    owner: 'orih-labs',
    repo: 'planning-poker',
    baseRef: 'main',
    headersRaw: {},
    core,
    fetchFn,
  });

  assert.equal(core.warnings.length, 1);
  assert.equal(result.chunks.length, 1);
  assert.match(result.chunks[0], /CLAUDE\.md/);
});

test('loadRepoGuidance backs off to a newline and closes open code fences on truncation', async () => {
  const doc = [
    '# Guidance',
    '```ts',
    ...Array.from({ length: 400 }, (_, i) => `const line_${i} = 'abcdefghijklmnopqrstuvwxyz';`),
    '```',
  ].join('\n');
  const fetchFn = async (url) => {
    if (url.includes('AGENTS.md')) return { ok: true, status: 200, text: async () => doc };
    return { ok: false, status: 404, text: async () => '' };
  };
  const core = makeCore();
  const result = await loadRepoGuidance({
    owner: 'orih-labs',
    repo: 'planning-poker',
    baseRef: 'main',
    headersRaw: {},
    core,
    fetchFn,
  });

  assert.equal(result.chunks.length, 1);
  const chunk = result.chunks[0];
  assert.ok(chunk.includes('\n```\n\n_(truncated)_'));
  assert.equal((chunk.match(/^```/gm) || []).length % 2, 0);
});
