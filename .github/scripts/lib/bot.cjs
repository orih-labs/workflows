const SUMMARY_MARKER = '<!-- ocr-summary -->';
const CONTINUATION_PREFIX = '<!-- ocr-summary-part:';
const STATUS_PREFIX = '<!-- ocr-status-run:';
const SUMMARY_RUN_PREFIX = '<!-- ocr-summary-run:';
const CHECKPOINT_SOURCE = '<!-- ocr-checkpoint:v1 [A-Za-z0-9+/=]+ -->';
const INLINE_FINDING_RE = /<!--\s*ocr-\d+-\d+-[a-f0-9]+\s*-->/;

function botLogin(appSlug) {
  const slug = String(appSlug || '').toLowerCase();
  return slug ? `${slug}[bot]` : '';
}

function isBotAuthor(comment, appSlug) {
  const expected = botLogin(appSlug);
  if (!expected) return false;
  const user = (comment && comment.user) || {};
  return String(user.login || '').toLowerCase() === expected;
}

function isSummaryComment(comment, appSlug) {
  const body = (comment && comment.body) || '';
  return body.includes(SUMMARY_MARKER) &&
    !body.startsWith(CONTINUATION_PREFIX) &&
    isBotAuthor(comment, appSlug);
}

function hasOcrInlineMarker(body) {
  return INLINE_FINDING_RE.test(String(body || ''));
}

function isOwnedOcrFindingRoot(comment, appSlug) {
  return Boolean(comment) &&
    isBotAuthor(comment, appSlug) &&
    hasOcrInlineMarker(comment.body);
}

function extractCheckpointMarkers(body) {
  const re = new RegExp(CHECKPOINT_SOURCE, 'g');
  return String(body || '').match(re) || [];
}

module.exports = {
  SUMMARY_MARKER,
  CONTINUATION_PREFIX,
  STATUS_PREFIX,
  SUMMARY_RUN_PREFIX,
  CHECKPOINT_SOURCE,
  botLogin,
  isBotAuthor,
  isSummaryComment,
  hasOcrInlineMarker,
  isOwnedOcrFindingRoot,
  extractCheckpointMarkers,
};
