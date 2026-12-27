const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FINAL_MARKER,
  FINAL_MARKER_END,
  injectAfterLeadingMarkers,
  leadingMarkerLines,
} = require('../lib/summary.cjs');
const {
  SUMMARY_MARKER,
  STATUS_PREFIX,
  extractCheckpointMarkers,
  isSummaryComment,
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
  assert.deepEqual(leadingMarkerLines(old), [
    SUMMARY_MARKER,
    `${STATUS_PREFIX}1-1 -->`,
    '<!-- ocr-checkpoint:v1 keep= -->',
  ]);
});

test('parses extra header lists', () => {
  assert.deepEqual(parseExtraHeaders('x-opencode-session=abc, x-other=a=b'), {
    'x-opencode-session': 'abc',
    'x-other': 'a=b',
  });
});
