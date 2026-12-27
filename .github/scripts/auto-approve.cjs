const { botLogin } = require('./lib/bot.cjs');
const { listUnresolvedOcrThreads, dismissBotApprovalsAt } = require('./lib/reopen.cjs');

const APPROVAL_MARKER = '<!-- ocr-auto-approve -->';

function isOwnApproval(review, headSha, expectedBotLogin) {
  if (review.state !== 'APPROVED' || review.commit_id !== headSha) return false;
  if (!review.body || !review.body.includes(APPROVAL_MARKER)) return false;
  if (expectedBotLogin) {
    return String((review.user && review.user.login) || '').toLowerCase() === expectedBotLogin;
  }
  return Boolean(review.user && review.user.type === 'Bot');
}

async function unresolvedCount(github, { owner, repo, prNumber, appSlug, core }) {
  if (!appSlug) {
    // Without the bot slug no thread can be recognized as OCR-owned: fail closed.
    core.warning('APP_SLUG is not set; cannot identify OpenCodeReview threads; skipping approval.');
    return null;
  }
  try {
    const list = await listUnresolvedOcrThreads(github, { owner, repo, prNumber, appSlug });
    return list.length;
  } catch (err) {
    core.warning(`Could not list review threads for PR #${prNumber}: ${err.message}; skipping approval.`);
    return null;
  }
}

function approvalBody(isExplicit, headSha) {
  const short = headSha.slice(0, 7);
  return isExplicit
    ? `${APPROVAL_MARKER}\nApproved on explicit \`@orih approve\` request for \`${short}\`.`
    : `${APPROVAL_MARKER}\nApproved automatically by OpenCodeReview — no findings on \`${short}\`.`;
}

function prNumberFromEnv() {
  const prNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR_NUMBER: ${process.env.PR_NUMBER || '(empty)'}`);
  }
  return prNumber;
}

module.exports = async ({ github, context, core }) => {
  const prNumber = prNumberFromEnv();
  const { owner, repo } = context.repo;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  const headSha = pr.head.sha;
  const shortSha = headSha.slice(0, 7);
  const reviewedSha = process.env.REVIEWED_HEAD_SHA || '';

  if (reviewedSha && headSha !== reviewedSha) {
    core.warning(`PR #${prNumber} head moved from ${reviewedSha.slice(0, 7)} to ${shortSha}; skipping approval.`);
    return;
  }

  // Approving with an unresolved OpenCodeReview thread in the PR would let a
  // resolved-but-still-reproducing finding slip past the gate.
  const appSlug = process.env.APP_SLUG || '';
  const unresolved = await unresolvedCount(github, { owner, repo, prNumber, appSlug, core });
  if (unresolved === null) return;
  if (unresolved) {
    await dismissBotApprovalsAt({ github, owner, repo, prNumber, headSha, appSlug, core });
    core.info(`PR #${prNumber} has ${unresolved} unresolved OpenCodeReview thread(s); skipping approval.`);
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
  if (reviews.some((r) => isOwnApproval(r, headSha, expectedBotLogin))) {
    core.info(`PR #${prNumber} is already auto-approved for commit ${shortSha}; skipping.`);
    return;
  }

  await github.rest.pulls.createReview({
    owner,
    repo,
    pull_number: prNumber,
    commit_id: headSha,
    event: 'APPROVE',
    body: approvalBody(process.env.COMMAND_MODE === 'approve', headSha),
  });
  core.info(`Approved PR #${prNumber} for commit ${shortSha}.`);
};
