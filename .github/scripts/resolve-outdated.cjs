module.exports = async ({ github, context, core }) => {
const prNumber = Number(process.env.PR_NUMBER);
const forceResolve = process.env.COMMAND_MODE === 'resolve';
const { owner, repo } = context.repo;
const marker = '<!-- ocr-auto-resolve-note -->';

const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
const headSha = pr.head.sha;
const shortSha = headSha.slice(0, 7);

let commitHeadline = '';
try {
  const { data: commit } = await github.rest.repos.getCommit({ owner, repo, ref: headSha });
  commitHeadline = (commit.commit.message || '').split('\n')[0].trim();
} catch (err) {
  core.info(`Could not fetch commit message for ${shortSha}: ${err.message}`);
}

const query = `
  query($owner: String!, $repo: String!, $pr: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $pr) {
        reviewThreads(first: 100) {
          nodes {
            id
            isResolved
            isOutdated
            first: comments(first: 1) {
              nodes {
                databaseId
                body
              }
            }
            last: comments(last: 1) {
              nodes {
                body
              }
            }
          }
        }
      }
    }
  }
`;

const result = await github.graphql(query, { owner, repo, pr: prNumber });
const threads = result?.repository?.pullRequest?.reviewThreads?.nodes || [];

const reason = commitHeadline
  ? `Resolved automatically: the referenced lines are outdated as of \`${shortSha}\` (${commitHeadline}).`
  : `Resolved automatically: the referenced lines are outdated as of \`${shortSha}\`.`;
const body = `${marker}\n${reason}`;

let resolved = 0;
let replied = 0;
for (const thread of threads) {
  if (!thread.isOutdated) continue;
  const firstComment = thread.first?.nodes?.[0];
  const lastComment = thread.last?.nodes?.[0];
  if (!firstComment || !firstComment.databaseId) continue;
  // Only touch threads created by OpenCodeReview
  if (!firstComment.body || !firstComment.body.includes('<!-- ocr-')) continue;

  if (forceResolve && !thread.isResolved) {
    await github.graphql(
      `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`,
      { id: thread.id }
    );
    resolved += 1;
  } else if (!thread.isResolved) {
    continue;
  }

  // Avoid duplicate resolution replies
  if (lastComment && lastComment.body && lastComment.body.includes(marker)) continue;

  await github.rest.pulls.createReplyForReviewComment({
    owner,
    repo,
    pull_number: prNumber,
    comment_id: firstComment.databaseId,
    body,
  });
  replied += 1;
}
core.info(`Resolved ${resolved} outdated thread(s); posted explanation on ${replied} OCR thread(s).`);
};
