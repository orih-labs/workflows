const { isOwnedOcrFindingRoot } = require('./lib/bot.cjs');
const { verifyFinding, lineRange } = require('./lib/verify-finding.cjs');
const {
  reopenMarker,
  getReviewThread,
  unresolveThread,
  dismissBotApprovalsAt,
  recordSummaryNote,
} = require('./lib/reopen.cjs');

const MAX_REOPENS_PER_HEAD = 2;

function locationLabel(root, range) {
  if (!root.path) return 'PR';
  if (!range) return `\`${root.path}\``;
  return range[0] === range[1]
    ? `\`${root.path}:${range[0]}\``
    : `\`${root.path}:${range[0]}-${range[1]}\``;
}

function resolveTarget({ context, core }) {
  const prNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    core.warning(`Invalid PR_NUMBER "${process.env.PR_NUMBER || ''}"; ignoring resolved thread.`);
    return null;
  }
  const threadNodeId = process.env.THREAD_NODE_ID || context.payload?.thread?.node_id || '';
  if (!threadNodeId) {
    core.warning('No review thread node id provided; ignoring resolve event.');
    return null;
  }
  const { owner, repo } = context.repo;
  const headRepo = context.payload?.pull_request?.head?.repo?.full_name;
  if (headRepo && headRepo !== `${owner}/${repo}`) {
    core.info(`Resolved thread belongs to fork head ${headRepo}; skipping.`);
    return null;
  }
  return { prNumber, threadNodeId, owner, repo };
}

async function loadFinding(github, { owner, repo, threadNodeId, appSlug, core }) {
  const thread = await getReviewThread(github, threadNodeId);
  if (!thread || !thread.isResolved) {
    core.info(`Review thread ${threadNodeId} is absent or not resolved; skipping.`);
    return null;
  }
  const comments = thread.comments?.nodes || [];
  const rootId = comments[0]?.databaseId;
  if (!rootId) {
    core.warning(`Review thread ${thread.id} has no root comment; skipping.`);
    return null;
  }
  const { data: root } = await github.rest.pulls.getReviewComment({ owner, repo, comment_id: rootId });
  if (!isOwnedOcrFindingRoot(root, appSlug)) {
    core.info(`Resolved thread ${thread.id} is not an OpenCodeReview finding; ignoring.`);
    return null;
  }
  return { thread, comments, rootId, root };
}

async function reopenThread({ github, owner, repo, prNumber, headSha, threadId, rootId, marker, shortSha, result, core }) {
  await unresolveThread(github, threadId);
  await dismissBotApprovalsAt({ github, owner, repo, prNumber, headSha, appSlug: process.env.APP_SLUG || '', core });
  await github.rest.pulls.createReplyForReviewComment({
    owner,
    repo,
    pull_number: prNumber,
    comment_id: rootId,
    body: `${marker}\nStill present at \`${shortSha}\`: ${result.evidence}.`,
  });
  core.info(`Reopened OCR finding thread ${threadId} at ${shortSha} (${result.source}).`);
}

async function handleThread({ github, context, core, target }) {
  const { owner, repo, prNumber, threadNodeId } = target;
  const appSlug = process.env.APP_SLUG || '';
  const found = await loadFinding(github, { owner, repo, threadNodeId, appSlug, core });
  if (!found) return;
  const { thread, comments, rootId, root } = found;

  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  const headSha = pr.head.sha;
  const shortSha = String(headSha).slice(0, 7);
  const marker = reopenMarker(headSha);
  const range = lineRange(root);
  const permalink = `${context.serverUrl || 'https://github.com'}/${owner}/${repo}/pull/${prNumber}#discussion_r${rootId}`;
  const key = `#discussion_r${rootId}`;
  const note = (suffix) => `- [${locationLabel(root, range)}](${permalink}) — ${suffix}`;

  const result = await verifyFinding({ github, owner, repo, headSha, root, core });
  if (result.verdict === 'still present') {
    const reopens = comments.filter((c) => String(c.body || '').includes(marker)).length;
    if (reopens >= MAX_REOPENS_PER_HEAD) {
      core.info(`Reopen cap (${MAX_REOPENS_PER_HEAD}) reached for thread ${thread.id} at ${shortSha}; leaving resolved.`);
      await recordSummaryNote({
        github,
        owner,
        repo,
        prNumber,
        appSlug,
        key,
        entry: note(`resolved but still failing at \`${shortSha}\` (reopen cap reached).`),
        core,
      });
      return;
    }
    await reopenThread({ github, owner, repo, prNumber, headSha, threadId: thread.id, rootId, marker, shortSha, result, core });
    return;
  }
  if (result.verdict === 'resolved') {
    core.info(`OCR finding thread ${thread.id} is fixed at ${shortSha}; leaving resolved.`);
    return;
  }
  core.warning(`Could not verify resolved OCR thread ${thread.id} at ${shortSha}: ${result.detail}`);
  await recordSummaryNote({
    github,
    owner,
    repo,
    prNumber,
    appSlug,
    key,
    entry: note(`could not verify at \`${shortSha}\` (${result.detail}).`),
    core,
  });
}

module.exports = async ({ github, context, core }) => {
  const target = resolveTarget({ context, core });
  if (!target) return;
  try {
    await handleThread({ github, context, core, target });
  } catch (err) {
    core.warning(`Could not re-check resolved review thread ${target.threadNodeId}: ${err.message}`);
  }
};
