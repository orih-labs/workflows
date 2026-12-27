const { hasOcrInlineMarker } = require('./lib/bot.cjs');

async function listReviewThreads(github, { owner, repo, prNumber }) {
  const query = `
    query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $pr) {
          reviewThreads(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              isResolved
              isOutdated
              comments(first: 100) {
                nodes { databaseId body }
              }
            }
          }
        }
      }
    }
  `;
  const threads = [];
  let after = null;
  do {
    const result = await github.graphql(query, { owner, repo, pr: prNumber, after });
    const connection = result?.repository?.pullRequest?.reviewThreads;
    threads.push(...(connection?.nodes || []));
    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
  } while (after);
  return threads;
}

module.exports = async ({ github, context, core }) => {
  const prNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR_NUMBER: ${process.env.PR_NUMBER || '(empty)'}`);
  }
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

  const threads = await listReviewThreads(github, { owner, repo, prNumber });
  const reason = commitHeadline
    ? `Resolved automatically: the referenced lines are outdated as of \`${shortSha}\` (${commitHeadline}).`
    : `Resolved automatically: the referenced lines are outdated as of \`${shortSha}\`.`;
  const body = `${marker}\n${reason}`;

  let resolved = 0;
  let replied = 0;
  for (const thread of threads) {
    if (!thread.isOutdated) continue;
    const comments = thread.comments?.nodes || [];
    const firstComment = comments[0];
    if (!firstComment || !firstComment.databaseId) continue;
    if (!hasOcrInlineMarker(firstComment.body)) continue;

    if (forceResolve && !thread.isResolved) {
      await github.graphql(
        `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`,
        { id: thread.id }
      );
      resolved += 1;
    } else if (!thread.isResolved) {
      continue;
    }

    // Avoid duplicate resolution replies even after later human replies.
    if (comments.some((comment) => String(comment.body || '').includes(marker))) continue;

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
