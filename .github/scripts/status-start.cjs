const fs = require('fs');
const os = require('os');
const {
  SUMMARY_MARKER,
  STATUS_PREFIX,
  extractCheckpointMarkers,
} = require('./lib/bot.cjs');
const {
  findSummaryComment,
  embedPreviousSummary,
  extractPreviousSummary,
} = require('./lib/summary.cjs');
const { addReaction } = require('./lib/reactions.cjs');

function statsLine(env) {
  // Only render the diff summary when every stat is known: a missing addition count must not show as +0.
  const { PR_FILES: files, PR_ADDITIONS: added, PR_DELETIONS: deleted } = env;
  if ([files, added, deleted].some((v) => v === undefined || v === null || v === '')) return '';
  return ` · ${files} file(s) (+${added} −${deleted})`;
}

function buildStatusBody({ env, context, owner, repo, runId, statusMarker, existingBody, previousBody }) {
  const shortSha = (env.HEAD_SHA || '').slice(0, 7) || 'unknown';
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${runId}`;
  const modeLabel = env.MODE === 'full-review' ? 'Full review' : 'Incremental review';
  const startedLine = env.EVENT_NAME === 'issue_comment'
    ? '- [x] Command received'
    : '- [x] Review started';
  const backupMarker = embedPreviousSummary(previousBody);
  return [
    SUMMARY_MARKER,
    statusMarker,
    ...extractCheckpointMarkers(existingBody),
    '',
    '### 🔄 OpenCodeReview — reviewing PR',
    '',
    startedLine,
    `- [x] Rules and context loaded — ${env.RULE_COUNT || '0'} rule(s)${statsLine(env)}`,
    '- [ ] Reviewing changes…',
    '- [ ] Publishing inline comments',
    '- [ ] Final checks',
    '',
    `> ⏳ Mode: **${modeLabel}** · Commit: \`${shortSha}\` · [View logs](${runUrl})`,
    ...(backupMarker ? ['', backupMarker] : []),
  ].join('\n');
}

async function writeStatusComment({ github, core, owner, repo, prNumber, existing, body }) {
  try {
    const response = existing
      ? await github.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body })
      : await github.rest.issues.createComment({ owner, repo, issue_number: prNumber, body });
    return response.data.id;
  } catch (err) {
    core.warning(`Could not write review progress comment: ${err.message}`);
    return null;
  }
}

async function addAckReaction({ github, core, owner, repo, env }) {
  const commentId = Number(env.TRIGGER_COMMENT_ID || '0');
  const kind = env.EVENT_NAME === 'pull_request_review_comment'
    ? 'review_comment'
    : env.EVENT_NAME === 'issue_comment'
      ? 'issue_comment'
      : '';
  if (!commentId || !kind) return { kind: '', id: '' };
  const id = await addReaction({ github, owner, repo, kind, commentId, content: 'eyes', core });
  return { kind: id ? kind : '', id: id || '' };
}

function syncPreviousSummary(existingBody, previousPath) {
  // A placeholder left by a cancelled run may still carry a compact backup of
  // the previous final summary; prefer that over the placeholder itself.
  const previousBody = existingBody.includes(STATUS_PREFIX)
    ? extractPreviousSummary(existingBody)
    : existingBody;
  if (previousBody.trim()) fs.writeFileSync(previousPath, previousBody, 'utf8');
  // Leftover from an earlier step/attempt on this runner; status-finalize reads
  // the same path, so keep it in sync with the comment we just read.
  else if (fs.existsSync(previousPath)) fs.unlinkSync(previousPath);
  return previousBody;
}

async function publishStatusComment({ github, core, owner, repo, prNumber, existing, lookupFailed, body }) {
  // A failed lookup must not publish a second sticky summary comment.
  if (lookupFailed) return null;
  return writeStatusComment({ github, core, owner, repo, prNumber, existing, body });
}

module.exports = async ({ github, context, core }) => {
  const env = process.env;
  const prNumber = Number(env.PR_NUMBER);
  const { owner, repo } = context.repo;
  const appSlug = env.APP_SLUG || '';
  const runId = env.GITHUB_RUN_ID || context.runId;
  const runTag = `${runId}-${env.GITHUB_RUN_ATTEMPT || context.runAttempt}`;
  const statusMarker = `${STATUS_PREFIX}${runTag} -->`;
  const startedAt = Date.now();

  let existing = null;
  let lookupFailed = false;
  try {
    existing = await findSummaryComment(github, { owner, repo, prNumber, appSlug });
  } catch (err) {
    lookupFailed = true;
    core.warning(`Could not look up the existing review summary: ${err.message}`);
  }

  const previousPath = `${env.RUNNER_TEMP || os.tmpdir()}/ocr-previous-summary.md`;
  const existingBody = existing ? existing.body || '' : '';
  const previousBody = syncPreviousSummary(existingBody, previousPath);

  const commentId = await publishStatusComment({
    github,
    core,
    owner,
    repo,
    prNumber,
    existing,
    lookupFailed,
    body: buildStatusBody({ env, context, owner, repo, runId, statusMarker, existingBody, previousBody }),
  });

  core.setOutput('comment_id', commentId || '');
  core.setOutput('start_epoch', String(startedAt));

  const reaction = await addAckReaction({ github, core, owner, repo, env });
  core.setOutput('reaction_kind', reaction.kind);
  core.setOutput('reaction_id', reaction.id);
  core.info(`Started review status for ${runTag}`);
};
