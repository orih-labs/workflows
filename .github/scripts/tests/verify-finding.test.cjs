const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVerdict, lineRange } = require('../lib/verify-finding.cjs');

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
