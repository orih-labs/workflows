const { isSummaryComment } = require('./bot.cjs');

const FINAL_MARKER = '<!-- ocr-final-status:start -->';
const FINAL_MARKER_END = '<!-- ocr-final-status:end -->';
const PREVIOUS_BACKUP_RE = /<!-- ocr-previous-summary:([A-Za-z0-9+/=]+) -->/;

function embedPreviousSummary(previousBody) {
  if (!String(previousBody || '').trim()) return '';
  const encoded = Buffer.from(String(previousBody), 'utf8').toString('base64');
  if (encoded.length > 56000) return '';
  return `<!-- ocr-previous-summary:${encoded} -->`;
}

function extractPreviousSummary(body) {
  const match = String(body || '').match(PREVIOUS_BACKUP_RE);
  if (!match) return '';
  try {
    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    return decoded.includes('<!-- ocr-summary -->') ? decoded : '';
  } catch (err) {
    return '';
  }
}

// Returns the newest comment written by this app that carries the summary marker;
// later comments from other bots/users (including our own learning PR notes) are ignored.
async function findSummaryComment(github, { owner, repo, prNumber, appSlug }) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  });
  for (let i = comments.length - 1; i >= 0; i--) {
    if (isSummaryComment(comments[i], appSlug)) return comments[i];
  }
  return null;
}

// The transient backup line is crash scaffolding, not a marker to hoist: once a block is
// injected the previous body it carries is either preserved or obsolete.
function isLeadingMarker(line) {
  return /^\s*<!--[^>]*-->\s*$/.test(line) && !line.includes('<!-- ocr-previous-summary:');
}

function leadingMarkerLines(body) {
  const markers = [];
  for (const line of String(body || '').split('\n')) {
    if (isLeadingMarker(line)) markers.push(line);
    else break;
  }
  return markers;
}

function injectAfterLeadingMarkers(body, block) {
  const lines = String(body || '').split('\n');
  let i = 0;
  while (i < lines.length && isLeadingMarker(lines[i])) i++;
  const leading = lines.slice(0, i).join('\n');
  // Drop backup markers: they are transient crash scaffolding and a stale backup must not
  // survive a successful injection. Only the canonical marker token is removed, so text on
  // the same line survives; the line itself is dropped when nothing else remains.
  const restRaw = lines.slice(i).flatMap((line) => {
    if (!line.includes('<!-- ocr-previous-summary:')) return [line];
    const stripped = line.replace(new RegExp(PREVIOUS_BACKUP_RE.source, 'g'), '').trimEnd();
    return stripped.trim() ? [stripped] : [];
  });
  let rest = restRaw.join('\n');
  rest = rest.replace(new RegExp(`${FINAL_MARKER}[\\s\\S]*?${FINAL_MARKER_END}\\n?`, 'g'), '');
  rest = rest.trimStart();
  const parts = [];
  if (leading.trim()) parts.push(leading.trimEnd());
  parts.push(String(block || '').trim());
  if (rest.trim()) parts.push('---', rest.trim());
  return `${parts.join('\n\n')}\n`;
}

module.exports = {
  FINAL_MARKER,
  FINAL_MARKER_END,
  findSummaryComment,
  leadingMarkerLines,
  injectAfterLeadingMarkers,
  embedPreviousSummary,
  extractPreviousSummary,
};
