const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FINAL_MARKER,
  FINAL_MARKER_END,
  injectAfterLeadingMarkers,
  leadingMarkerLines,
  embedPreviousSummary,
  extractPreviousSummary,
} = require('../lib/summary.cjs');
const {
  SUMMARY_MARKER,
  STATUS_PREFIX,
  extractCheckpointMarkers,
  isSummaryComment,
  isOwnedOcrFindingRoot,
} = require('../lib/bot.cjs');
const { parseExtraHeaders } = require('../lib/llm.cjs');

test('extracts checkpoint markers', () => {
  const body = `${SUMMARY_MARKER}\n<!-- ocr-checkpoint:v1 abc= -->\nsummary`;
  assert.deepEqual(extractCheckpointMarkers(body), ['<!-- ocr-checkpoint:v1 abc= -->']);
});

test('summary ownership checks bot and marker', () => {
  const own = { user: { login: 'orih-labs[bot]', type: 'Bot' }, body: `${SUMMARY_MARKER}\ntext` };
  const other = { user: { login: 'someone-else[bot]', type: 'Bot' }, body: `${SUMMARY_MARKER}\ntext` };
  const continuation = { user: { login: 'orih-labs[bot]', type: 'Bot' }, body: '<!-- ocr-summary-part:1 -->\ntext' };
  assert.equal(isSummaryComment(own, 'orih-labs'), true);
  assert.equal(isSummaryComment(other, 'orih-labs'), false);
  assert.equal(isSummaryComment(continuation, 'orih-labs'), false);
  assert.equal(isSummaryComment(own, ''), false);
  assert.equal(
    isOwnedOcrFindingRoot({ user: own.user, body: '<!-- ocr-123-1-abcdef -->\nfinding' }, 'orih-labs'),
    true
  );
  assert.equal(
    isOwnedOcrFindingRoot({ user: own.user, body: SUMMARY_MARKER }, 'orih-labs'),
    false
  );
});

test('injects a block after leading markers and replaces older final status', () => {
  const old = [
    SUMMARY_MARKER,
    `${STATUS_PREFIX}1-1 -->`,
    '<!-- ocr-checkpoint:v1 keep= -->',
    '',
    `${FINAL_MARKER}`,
    'old status',
    `${FINAL_MARKER_END}`,
    '',
    'Existing coverage summary',
  ].join('\n');
  const next = injectAfterLeadingMarkers(old, `${FINAL_MARKER}\nnew status\n${FINAL_MARKER_END}`);
  assert.match(next, /^<!-- ocr-summary -->/);
  assert.match(next, /<!-- ocr-checkpoint:v1 keep= -->/);
  assert.match(next, /new status/);
  assert.doesNotMatch(next, /old status/);
  assert.match(next, /Existing coverage summary/);
  assert.match(next, /new status\n<!-- ocr-final-status:end -->\n\n---\n\nExisting coverage summary/);
  assert.deepEqual(leadingMarkerLines(old), [
    SUMMARY_MARKER,
    `${STATUS_PREFIX}1-1 -->`,
    '<!-- ocr-checkpoint:v1 keep= -->',
  ]);
});

test('embeds and extracts a durable previous-summary backup', () => {
  const previous = `${SUMMARY_MARKER}\nprevious summary`;
  const wrapper = `progress\n\n${embedPreviousSummary(previous)}`;
  assert.equal(extractPreviousSummary(wrapper), previous);
  assert.equal(extractPreviousSummary('no backup here'), '');
});

test('degrades safely on oversized or malformed previous-summary payloads', () => {
  assert.equal(embedPreviousSummary(''), '');
  // 42000 raw chars encode to exactly 56000 base64 chars (the cap); 42001 lands one byte over.
  assert.notEqual(embedPreviousSummary('a'.repeat(42000)), '');
  assert.equal(embedPreviousSummary('a'.repeat(42001)), '');
  assert.equal(extractPreviousSummary('<!-- ocr-previous-summary:AAAA -->'), '');
  assert.equal(
    extractPreviousSummary(`<!-- ocr-previous-summary:${Buffer.from('not a summary').toString('base64')} -->`),
    '',
  );
});

test('round-trips a body that already contains the backup marker literal', () => {
  const body = `${SUMMARY_MARKER}\nmentions <!-- ocr-previous-summary:AAAA --> inline`;
  const wrapper = embedPreviousSummary(body);
  assert.equal(extractPreviousSummary(`x\n${wrapper}`), body);
  assert.equal(extractPreviousSummary(wrapper), body);
});

test('drops the transient backup line once a block is injected', () => {
  const backup = embedPreviousSummary(`${SUMMARY_MARKER}\nprevious summary`);
  const body = [SUMMARY_MARKER, `${STATUS_PREFIX}1-1 -->`, backup, '', 'body text'].join('\n');
  assert.deepEqual(leadingMarkerLines(body), [SUMMARY_MARKER, `${STATUS_PREFIX}1-1 -->`]);
  const next = injectAfterLeadingMarkers(body, `${FINAL_MARKER}\nfinal\n${FINAL_MARKER_END}`);
  assert.doesNotMatch(next, /ocr-previous-summary/);
  assert.match(next, /body text/);
});

test('strips a backup marker even when it precedes the leading markers', () => {
  const backup = embedPreviousSummary(`${SUMMARY_MARKER}\nprevious summary`);
  const body = [backup, SUMMARY_MARKER, `${STATUS_PREFIX}1-1 -->`].join('\n');
  const next = injectAfterLeadingMarkers(body, `${FINAL_MARKER}\nfinal\n${FINAL_MARKER_END}`);
  assert.doesNotMatch(next, /ocr-previous-summary/);
});

test('keeps surrounding text on a line that mentions the backup marker', () => {
  const token = embedPreviousSummary(`${SUMMARY_MARKER}\nprevious summary`);
  const body = [SUMMARY_MARKER, `mentions ${token} inline`].join('\n');
  const next = injectAfterLeadingMarkers(body, `${FINAL_MARKER}\nfinal\n${FINAL_MARKER_END}`);
  assert.match(next, /^mentions\s+inline$/m);
  assert.doesNotMatch(next, /ocr-previous-summary/);
});

test('parses extra header lists', () => {
  assert.deepEqual(parseExtraHeaders('x-opencode-session=abc, x-other=a=b'), {
    'x-opencode-session': 'abc',
    'x-other': 'a=b',
  });
});
