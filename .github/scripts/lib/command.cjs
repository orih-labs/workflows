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

/** Optimal string alignment distance: adjacent transpositions cost 1. */
function distance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[a.length][b.length];
}

function near(word, target) {
  if (!word || !target) return false;
  if (word === target) return true;
  if (word[0] !== target[0]) return false;
  return distance(word, target) <= 1;
}

function commandWords(text) {
  const lower = String(text || '').trimStart().toLowerCase();
  if (!lower.match(/^@orih(?=$|[\s,:;!?.])/)) return [];
  return lower
    .slice('@orih'.length)
    .replace(/^[\s,:;!?.]+/, '')
    .split(/\s+/)
    .slice(0, 3)
    .map((word) => word.replace(/[^\p{L}\p{N}-]/gu, ''))
    .filter(Boolean);
}

function isFullReview(words) {
  return words.length >= 2 && near(words[0], 'full') && near(words[1], 'review');
}

function parseCommand(text, allowed) {
  const words = commandWords(text);
  if (!words.length) return null;
  if (allowed.some(([token]) => token === 'full-review') && isFullReview(words)) return 'full-review';
  const match = allowed.find(([token]) => token !== 'full-review' && near(words[0], token));
  return match ? match[1] : null;
}

function detectMode({ event, body }) {
  if (event === 'pull_request') return 'review';
  if (event === 'pull_request_review_thread') return 'reopen';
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
    pr_number: String(prNumber ?? ''),
    trigger_comment_id: String(commentId ?? ''),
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
