const { addReaction, removeReaction } = require('./lib/reactions.cjs');

module.exports = async ({ github, context, core }) => {
  const { owner, repo } = context.repo;
  const commentId = Number(process.env.TRIGGER_COMMENT_ID || '0');
  if (!commentId) return;

  await removeReaction({
    github,
    owner,
    repo,
    kind: 'issue_comment',
    commentId,
    reactionId: process.env.REACTION_ID || '',
    core,
  });

  const mode = process.env.MODE;
  const outcome = mode === 'resolve'
    ? process.env.RESOLVE_OUTCOME
    : process.env.APPROVE_OUTCOME;
  const failed = process.env.JOB_STATUS !== 'success' || outcome !== 'success';

  await addReaction({
    github,
    owner,
    repo,
    kind: 'issue_comment',
    commentId,
    content: failed ? 'confused' : 'rocket',
    core,
  });
};
