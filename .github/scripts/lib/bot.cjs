const SUMMARY_MARKER = '<!-- ocr-summary -->';
const CONTINUATION_PREFIX = '<!-- ocr-summary-part:';
const STATUS_PREFIX = '<!-- ocr-status-run:';
const SUMMARY_RUN_PREFIX = '<!-- ocr-summary-run:';
const CHECKPOINT_RE = /<!-- ocr-checkpoint:v1 [A-Za-z0-9+/=]+ -->/g;

function botLogin(appSlug) {
  const slug = String(appSlug || '').toLowerCase();
  return slug ? `${slug}[bot]` : '';
}

function isBotAuthor(comment, appSlug) {
  const user = (comment && comment.user) || {};
  const login = String(user.login || '').toLowerCase();
  const expected = botLogin(appSlug);
  return expected ? login === expected : user.type === 'Bot';
}

function isSummaryComment(comment, appSlug) {
  const body = (comment && comment.body) || '';
  return body.includes(SUMMARY_MARKER) &&
    !body.startsWith(CONTINUATION_PREFIX) &&
    isBotAuthor(comment, appSlug);
}

function isOwnedOcrFindingRoot(comment, appSlug) {
  return Boolean(comment) &&
    isBotAuthor(comment, appSlug) &&
    String(comment.body || '').includes('<!-- ocr-');
}

function extractCheckpointMarkers(body) {
  return String(body || '').match(CHECKPOINT_RE) || [];
}

module.exports = {
  SUMMARY_MARKER,
  CONTINUATION_PREFIX,
  STATUS_PREFIX,
  SUMMARY_RUN_PREFIX,
  CHECKPOINT_RE,
  botLogin,
  isBotAuthor,
  isSummaryComment,
  isOwnedOcrFindingRoot,
  extractCheckpointMarkers,
};
