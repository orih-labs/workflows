module.exports = async ({ github, context, core }) => {
const prNumber = Number(process.env.PR_NUMBER);
const isExplicit = process.env.COMMAND_MODE === 'approve';
const { owner, repo } = context.repo;
const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
const headSha = pr.head.sha;
const marker = '<!-- ocr-auto-approve -->';

// Avoid duplicate approvals for the same commit
const reviews = await github.paginate(github.rest.pulls.listReviews, {
  owner,
  repo,
  pull_number: prNumber,
  per_page: 100,
});
const alreadyApproved = reviews.some(
  (r) => r.state === 'APPROVED' && r.commit_id === headSha && r.body && r.body.includes(marker)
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
