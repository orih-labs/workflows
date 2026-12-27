module.exports = async ({ github, context, core }) => {
  const prNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR_NUMBER: ${process.env.PR_NUMBER || '(empty)'}`);
  }
  const command = process.env.CODERABBIT_COMMAND || '@coderabbitai review';
  const hasPat = process.env.HAS_TRIGGER_PAT === 'true';
  const owner = context.repo.owner;
  const repo = context.repo.repo;

  const body = hasPat
    ? command
    : `OpenCodeReview completed with no new findings. Comment \`${command}\` to run the final CodeRabbit check.`;

  // Best-effort dedupe for the current PR head: skip only when an identical
  // trigger/reminder was already posted after the head commit. Any other
  // comment (summary, human reply) does not cause an unnecessary repost or a
  // missed trigger for a new commit.
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  // Scope the dedupe window to the commit this run actually reviewed; a push
  // mid-review would otherwise move pr.head.sha past the posted comment.
  const reviewedSha = process.env.REVIEWED_HEAD_SHA || pr.head.sha;
  const { data: headCommit } = await github.rest.repos.getCommit({
    owner,
    repo,
    ref: reviewedSha,
  });
  const headCommittedAt = new Date(headCommit.commit.committer.date).getTime();
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  });
  const alreadyPosted = comments.some(
    (comment) =>
      comment.body &&
      comment.body.trim() === body.trim() &&
      new Date(comment.created_at).getTime() >= headCommittedAt
  );
  if (alreadyPosted) {
    core.info(`An identical CodeRabbit trigger/reminder already exists for ${reviewedSha.slice(0, 7)}; skipping.`);
    return;
  }

  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body,
  });
  core.info(
    hasPat
      ? `Triggered CodeRabbit on PR #${prNumber} with: ${command}`
      : `Posted manual CodeRabbit trigger reminder on PR #${prNumber} (no CODERABBIT_TRIGGER_TOKEN configured).`
  );
};
