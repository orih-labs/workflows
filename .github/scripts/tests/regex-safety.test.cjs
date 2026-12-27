const test = require('node:test');
const assert = require('node:assert');

const enhance = require('../enhance-inline-comments.cjs');
const learn = require('../learn-from-coderabbit.cjs');
const { stripTrailingSlashes } = require('../lib/llm.cjs');

// Behavior parity checks for the S8786 rewrites: the old regex is the oracle on safe inputs.
const oldStripTags = (text) => text.replace(/<[^>]+>/g, '');
const oldBeforeSuggestion = (text) => text.split(/\n\s*\*\*Suggestion:\*\*/i)[0];

test('stripHtmlTags matches the tag regex on edge cases', () => {
  const cases = [
    '<b>hi</b>',
    'a<>b',
    '<<>',
    '<a<>b>',
    '<unclosed',
    'x < y > z',
    '<div>\n<b>x</b>\n</div>',
    'trailing<',
  ];
  for (const input of cases) {
    assert.equal(enhance.stripHtmlTags(input), oldStripTags(input), input);
  }
});

test('every plainFinding cut matches the suggestion regex', () => {
  const cases = [
    'finding text\n  **Suggestion:** use foo',
    'finding text\n\n\t**suggestion:** use foo',
    'finding text\n**SUGGESTION:** use foo',
    'no suggestion here',
    'inline **Suggestion:** stays',
    'a\n  not-a-suggestion\n**Suggestion:** cut',
    'only\n\n   ',
  ];
  for (const input of cases) {
    assert.equal(enhance.plainFinding(input), oldBeforeSuggestion(input).trim(), input);
  }
});

test('stripTrailingSlashes trims every trailing slash only', () => {
  assert.equal(stripTrailingSlashes('https://llm.test/v1///'), 'https://llm.test/v1');
  assert.equal(stripTrailingSlashes('https://llm.test/v1'), 'https://llm.test/v1');
  assert.equal(stripTrailingSlashes('///'), '');
  assert.equal(stripTrailingSlashes(''), '');
});

test('parseRules accepts fenced and bare json with trailing whitespace', () => {
  const core = { warning() {} };
  const rule = { rules: [{ path: '**/*', rule: 'Do X' }] };
  const inputs = [
    `\`\`\`json\n${JSON.stringify(rule)}\n\`\`\``,
    `\`\`\`\n${JSON.stringify(rule)}\n\`\`\`   `,
    JSON.stringify(rule),
  ];
  for (const raw of inputs) {
    const parsed = learn.parseRules(raw, core);
    assert.equal(parsed.length, 1, raw);
    assert.equal(parsed[0].rule, 'Do X');
  }
  assert.equal(learn.parseRules('not json', core), null);
});
