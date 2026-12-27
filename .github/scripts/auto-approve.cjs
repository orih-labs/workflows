const { botLogin } = require('./lib/bot.cjs');

module.exports = async ({ github, context, core }) => {
  const prNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR_NUMBER: ${process.env.PR_NUMBER || '(empty)'}`);
  }
  const isExplicit = process.env.COMMAND_MODE === 'approve';
  const { owner, repo } = context.repo;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  const headSha = pr.head.sha;
  const reviewedSha = process.env.REVIEWED_HEAD_SHA || '';
  const marker = '<!-- ocr-auto-approve -->';

  if (reviewedSha && headSha !== reviewedSha) {
    core.warning(
      `PR #${prNumber} head moved from ${reviewedSha.slice(0, 7)} to ${headSha.slice(0, 7)}; skipping approval.`
    );
    return;
  }

  // Avoid duplicate approvals for the same commit, only counting reviews by
  // the bot identity that owns this workflow.
  const expectedBotLogin = botLogin(process.env.APP_SLUG || '');
  const reviews = await github.paginate(github.rest.pulls.listReviews, {
    owner,
    repo,
    pull_number: prNumber,
    per_page: 100,
  });
  const alreadyApproved = reviews.some(
    (r) =>
      r.state === 'APPROVED' &&
      r.commit_id === headSha &&
      r.body &&
      r.body.includes(marker) &&
      (expectedBotLogin
        ? String((r.user && r.user.login) || '').toLowerCase() === expectedBotLogin
        : r.user && r.user.type === 'Bot')
  );
  if (alreadyApproved) {
    core.info(`PR #${prNumber} is already auto-approved for commit ${headSha.slice(0, 7)}; skipping.`);
    return;
  }

  const approvalBody = isExplicit
    ? `${marker}\nApproved on explicit \`@orih approve\` request for \`${headSha.slice(0, 7)}\`.`
    : `${marker}\nApproved automatically by OpenCodeReview — no findings on \`${headSha.slice(0, 7)}\`.`;

  await github.rest.pulls.createReview({
    owner,
    repo,
    pull_number: prNumber,
    commit_id: headSha,
    event: 'APPROVE',
    body: approvalBody,
  });
  core.info(`Approved PR #${prNumber} for commit ${headSha.slice(0, 7)}.`);
};
