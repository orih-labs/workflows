const { botLogin } = require('./lib/bot.cjs');
const { listUnresolvedOcrThreads, dismissBotApprovalsAt } = require('./lib/reopen.cjs');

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

  // Approving with an unresolved OpenCodeReview thread in the PR would let a
  // resolved-but-still-reproducing finding slip past the gate.
  const appSlug = process.env.APP_SLUG || '';
  let unresolved;
  try {
    unresolved = await listUnresolvedOcrThreads(github, { owner, repo, prNumber, appSlug });
  } catch (err) {
    core.warning(
      `Could not list review threads for PR #${prNumber}: ${err.message}; skipping approval.`
    );
    return;
  }
  if (unresolved.length) {
    await dismissBotApprovalsAt({ github, owner, repo, prNumber, headSha, appSlug, core });
    core.info(
      `PR #${prNumber} has ${unresolved.length} unresolved OpenCodeReview thread(s); skipping approval.`
    );
    return;
  }

  // Avoid duplicate approvals for the same commit, only counting reviews by
  // the bot identity that owns this workflow.
  const expectedBotLogin = botLogin(appSlug);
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
