const KINDS = new Set(['issue_comment', 'review_comment']);

function validateKind(kind) {
  if (!KINDS.has(kind)) {
    throw new Error(`Unsupported reaction target kind: ${kind || '(empty)'}`);
  }
}

function reactionApi(github, kind) {
  validateKind(kind);
  return kind === 'review_comment'
    ? github.rest.reactions.createForPullRequestReviewComment
    : github.rest.reactions.createForIssueComment;
}

function deleteReactionApi(github, kind) {
  validateKind(kind);
  return kind === 'review_comment'
    ? github.rest.reactions.deleteForPullRequestReviewComment
    : github.rest.reactions.deleteForIssueComment;
}

async function addReaction({ github, owner, repo, kind, commentId, content, core }) {
  if (!kind || !commentId) return '';
  try {
    const create = reactionApi(github, kind);
    const { data } = await create({ owner, repo, comment_id: Number(commentId), content });
    return String(data.id);
  } catch (err) {
    if (core && core.warning) core.warning(`Could not add ${content} reaction (${kind}): ${err.message}`);
    return '';
  }
}

async function removeReaction({ github, owner, repo, kind, commentId, reactionId, core }) {
  if (!kind || !commentId || !reactionId) return;
  try {
    const remove = deleteReactionApi(github, kind);
    await remove({ owner, repo, comment_id: Number(commentId), reaction_id: Number(reactionId) });
  } catch (err) {
    if (core && core.warning) core.warning(`Could not remove reaction (${kind}): ${err.message}`);
  }
}

module.exports = { addReaction, removeReaction, validateKind };
