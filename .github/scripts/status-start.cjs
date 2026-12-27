const fs = require('fs');
const {
  SUMMARY_MARKER,
  STATUS_PREFIX,
  extractCheckpointMarkers,
} = require('./lib/bot.cjs');
const { findSummaryComment } = require('./lib/summary.cjs');
const { addReaction } = require('./lib/reactions.cjs');

module.exports = async ({ github, context, core }) => {
  const prNumber = Number(process.env.PR_NUMBER);
  const { owner, repo } = context.repo;
  const appSlug = process.env.APP_SLUG || '';
  const statusMarker = `${STATUS_PREFIX}${context.runId}-${context.runAttempt} -->`;
  const startedAt = Date.now();
  const runTag = `${context.runId}-${context.runAttempt}`;

  let existing = null;
  try {
    existing = await findSummaryComment(github, { owner, repo, prNumber, appSlug });
  } catch (err) {
    core.warning(`Could not look up the existing review summary: ${err.message}`);
  }

  const previousPath = `${process.env.RUNNER_TEMP}/ocr-previous-summary.md`;
  // A placeholder left by a cancelled run is not a previous final summary.
  if (existing && !String(existing.body || '').includes('<!-- ocr-status-run:')) {
    fs.writeFileSync(previousPath, existing.body || '', 'utf8');
  } else if (fs.existsSync(previousPath)) {
    fs.unlinkSync(previousPath);
  }

  const previousBody = existing ? existing.body || '' : '';
  const checkpointMarkers = extractCheckpointMarkers(previousBody);
  const shortSha = (process.env.HEAD_SHA || '').slice(0, 7) || 'unknown';
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const modeLabel = process.env.MODE === 'full-review' ? 'Full review' : 'Incremental review';
  const startedLine = process.env.EVENT_NAME === 'issue_comment'
    ? '- [x] Command received'
    : '- [x] Review started';

  const body = [
    SUMMARY_MARKER,
    statusMarker,
    ...checkpointMarkers,
    '',
    '### 🔄 OpenCodeReview — reviewing PR',
    '',
    startedLine,
    `- [x] Rules and context loaded — ${process.env.RULE_COUNT || '0'} rule(s) · ${process.env.PR_FILES || '0'} file(s) (+${process.env.PR_ADDITIONS || '0'} −${process.env.PR_DELETIONS || '0'})`,
    '- [ ] Reviewing changes…',
    '- [ ] Publishing inline comments',
    '- [ ] Final checks',
    '',
    `> ⏳ Mode: **${modeLabel}** · Commit: \`${shortSha}\` · [View logs](${runUrl})`,
  ].join('\n');

  let commentId = existing ? existing.id : null;
  try {
    if (existing) {
      const { data } = await github.rest.issues.updateComment({
        owner,
        repo,
        comment_id: existing.id,
        body,
      });
      commentId = data.id;
    } else {
      const { data } = await github.rest.issues.createComment({
        owner,
        repo,
        issue_number: prNumber,
        body,
      });
      commentId = data.id;
    }
  } catch (err) {
    core.warning(`Could not write review progress comment: ${err.message}`);
  }

  core.setOutput('comment_id', commentId || '');
  core.setOutput('start_epoch', String(startedAt));

  const triggerCommentId = Number(process.env.TRIGGER_COMMENT_ID || '0');
  let reactionKind = '';
  let reactionId = '';
  if (triggerCommentId) {
    reactionKind = process.env.EVENT_NAME === 'pull_request_review_comment'
      ? 'review_comment'
      : process.env.EVENT_NAME === 'issue_comment'
        ? 'issue_comment'
        : '';
    if (reactionKind) {
      reactionId = await addReaction({
        github,
        owner,
        repo,
        kind: reactionKind,
        commentId: triggerCommentId,
        content: 'eyes',
        core,
      });
      if (!reactionId) reactionKind = '';
    }
  }
  core.setOutput('reaction_kind', reactionKind);
  core.setOutput('reaction_id', reactionId);
  core.info(`Started review status for ${runTag}`);
};
