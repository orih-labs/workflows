const ISSUE_COMMANDS = [
  ['full-review', 'full-review'],
  ['review', 'review'],
  ['approve', 'approve'],
  ['resolve', 'resolve'],
];

const INLINE_COMMANDS = [
  ['resolve', 'inline-resolve'],
  ['explain', 'inline-explain'],
];

function distance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

function near(word, target, limit) {
  return word === target || distance(word, target) <= limit;
}

function parseCommand(text, allowed) {
  const lower = String(text || '').toLowerCase();
  const idx = lower.indexOf('@orih');
  if (idx < 0) return null;
  const rest = lower.slice(idx + 5).replace(/^[\s,:;!?.]+/, '');
  const words = rest
    .split(/\s+/)
    .slice(0, 3)
    .map((word) => word.replace(/[^\p{L}\p{N}-]/gu, ''))
    .filter(Boolean);
  if (!words.length) return null;

  if (
    allowed.some(([token]) => token === 'full-review') &&
    words.length >= 2 &&
    near(words[0], 'full', 1) &&
    near(words[1], 'review', 2)
  ) {
    return 'full-review';
  }
  for (const [token, mode] of allowed) {
    if (token === 'full-review') continue;
    if (near(words[0], token, token.length >= 5 ? 2 : 1)) return mode;
  }
  return null;
}

function detectMode({ event, body }) {
  if (event === 'pull_request') return 'review';
  if (event === 'issue_comment') return parseCommand(body, ISSUE_COMMANDS) || 'unknown';
  if (event === 'pull_request_review_comment') {
    return parseCommand(body, INLINE_COMMANDS) || 'unknown';
  }
  return 'unknown';
}

function buildModeOutputs({ event, body, prNumber, commentId }) {
  const mode = detectMode({ event, body });
  const isReview = mode === 'review' || mode === 'full-review';
  return {
    mode,
    checkpoint_range: String(isReview),
    incremental: String(isReview && mode !== 'full-review'),
    full_review: String(mode === 'full-review'),
    pr_number: prNumber || '',
    trigger_comment_id: commentId || '',
  };
}

module.exports = {
  ISSUE_COMMANDS,
  INLINE_COMMANDS,
  distance,
  near,
  parseCommand,
  detectMode,
  buildModeOutputs,
};
