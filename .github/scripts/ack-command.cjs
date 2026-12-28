const { addReaction } = require('./lib/reactions.cjs');

module.exports = async ({ github, context, core }) => {
  const commentId = Number(process.env.TRIGGER_COMMENT_ID || '0');
  if (!commentId) return;
  const reactionId = await addReaction({
    github,
    owner: context.repo.owner,
    repo: context.repo.repo,
    kind: 'issue_comment',
    commentId,
    content: 'eyes',
    core,
  });
  if (reactionId) {
    core.setOutput('reaction_kind', 'issue_comment');
    core.setOutput('reaction_id', reactionId);
  }
};
