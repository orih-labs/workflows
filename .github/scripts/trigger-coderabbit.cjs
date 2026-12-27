module.exports = async ({ github, context, core }) => {
const prNumber = Number(process.env.PR_NUMBER);
const command = process.env.CODERABBIT_COMMAND;
const hasPat = process.env.HAS_TRIGGER_PAT === 'true';

const body = hasPat
  ? command
  : `OpenCodeReview completed with no new findings. Comment \`${command}\` to run the final CodeRabbit check.`;

// Avoid duplicate reminder/trigger comments on consecutive clean runs.
// Paginate every page: listComments is oldest-first, so a small first
// page would keep comparing against an old comment on busy PRs.
const comments = await github.paginate(github.rest.issues.listComments, {
  owner: context.repo.owner,
  repo: context.repo.repo,
  issue_number: prNumber,
  per_page: 100,
});
const last = comments[comments.length - 1];
if (last && last.body && last.body.trim() === body.trim()) {
  core.info('Identical trigger/reminder comment already posted; skipping.');
  return;
}

await github.rest.issues.createComment({
  owner: context.repo.owner,
  repo: context.repo.repo,
  issue_number: prNumber,
  body,
});
core.info(hasPat
  ? `Triggered CodeRabbit on PR #${prNumber} with: ${command}`
  : `Posted manual CodeRabbit trigger reminder on PR #${prNumber} (no CODERABBIT_TRIGGER_TOKEN configured).`);
};
