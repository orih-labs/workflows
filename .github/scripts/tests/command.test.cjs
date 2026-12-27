const test = require('node:test');
const assert = require('node:assert/strict');
const { buildModeOutputs, parseCommand, ISSUE_COMMANDS, INLINE_COMMANDS } = require('../lib/command.cjs');

test('issue comment commands', () => {
  assert.equal(parseCommand('@orih review', ISSUE_COMMANDS), 'review');
  assert.equal(parseCommand('@orih full review', ISSUE_COMMANDS), 'full-review');
  assert.equal(parseCommand('@orih approve', ISSUE_COMMANDS), 'approve');
  assert.equal(parseCommand('@orih resolve', ISSUE_COMMANDS), 'resolve');
});

test('typo tolerance for issue comments', () => {
  assert.equal(parseCommand('@orih aprove', ISSUE_COMMANDS), 'approve');
  assert.equal(parseCommand('@orih reveiw', ISSUE_COMMANDS), 'review');
  assert.equal(parseCommand('@orih full reveiw', ISSUE_COMMANDS), 'full-review');
});

test('unknown, quoted, and false-positive commands are rejected', () => {
  assert.equal(parseCommand('@orih hello', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih preview', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih, please review my thoughts', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('quoted @orih review', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih-labs review', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih zreview', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih a prove', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih unapprove', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih improve', ISSUE_COMMANDS), null);
  assert.equal(parseCommand('@orih explain', INLINE_COMMANDS), 'inline-explain');
  assert.equal(parseCommand('@orih resolve', INLINE_COMMANDS), 'inline-resolve');
});

test('mode outputs', () => {
  assert.deepEqual(
    buildModeOutputs({ event: 'issue_comment', body: '@orih full review', prNumber: '42', commentId: '99' }),
    {
      mode: 'full-review',
      checkpoint_range: 'true',
      incremental: 'false',
      full_review: 'true',
      pr_number: '42',
      trigger_comment_id: '99',
    },
  );
  assert.equal(buildModeOutputs({ event: 'pull_request', body: '' }).mode, 'review');
  assert.equal(buildModeOutputs({ event: 'pull_request_review_thread', body: '', prNumber: '42' }).mode, 'unknown');
});
