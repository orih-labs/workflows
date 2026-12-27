const { hasOcrInlineMarker } = require('./lib/bot.cjs');

const MARKER = '<!-- ocr-auto-resolve-note -->';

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
              # Root comment only (for the OCR marker check) plus the tail page, so a marker
              # reply at the end of a long thread is still visible.
              comments(first: 1) {
                nodes { databaseId body }
              }
              tail: comments(last: 100) {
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
    for (const thread of connection?.nodes || []) {
      const head = thread.comments?.nodes || [];
      const tail = thread.tail?.nodes || [];
      const seen = new Set(head.map((c) => c.databaseId).filter((id) => id !== null && id !== undefined));
      const { tail: _tail, ...rest } = thread;
      threads.push({
        ...rest,
        comments: {
          nodes: head.concat(tail.filter((c) => c.databaseId === null || c.databaseId === undefined || !seen.has(c.databaseId))),
        },
      });
    }
    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
  } while (after);
  return threads;
}

async function resolveThread(github, threadId) {
  await github.graphql(
    `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`,
    { id: threadId }
  );
}

async function readHeadInfo(github, { owner, repo, prNumber, core }) {
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  const shortSha = pr.head.sha.slice(0, 7);
  let commitHeadline = '';
  try {
    const { data: commit } = await github.rest.repos.getCommit({ owner, repo, ref: pr.head.sha });
    commitHeadline = (commit.commit.message || '').split('\n')[0].trim();
  } catch (err) {
    core.info(`Could not fetch commit message for ${shortSha}: ${err.message}`);
  }
  const reason = commitHeadline
    ? `Resolved automatically: the referenced lines are outdated as of \`${shortSha}\` (${commitHeadline}).`
    : `Resolved automatically: the referenced lines are outdated as of \`${shortSha}\`.`;
  return { body: `${MARKER}\n${reason}` };
}

async function processThread({ github, owner, repo, prNumber, thread, forceResolve, body }) {
  if (!thread.isOutdated) return null;
  const comments = thread.comments?.nodes || [];
  const firstComment = comments[0];
  if (!firstComment || !firstComment.databaseId) return null;
  if (!hasOcrInlineMarker(firstComment.body)) return null;

  let resolved = false;
  if (!thread.isResolved) {
    if (!forceResolve) return null;
    await resolveThread(github, thread.id);
    resolved = true;
  }
  // Automatic review-time resolution stays silent (the count lands in the sticky summary);
  // only an explicit @orih resolve explains each thread inline.
  if (!forceResolve) return { resolved, replied: false };
  // Avoid duplicate resolution replies even after later human replies.
  if (comments.some((comment) => String(comment.body || '').includes(MARKER))) {
    return { resolved, replied: false };
  }

  await github.rest.pulls.createReplyForReviewComment({
    owner,
    repo,
    pull_number: prNumber,
    comment_id: firstComment.databaseId,
    body,
  });
  return { resolved, replied: true };
}

module.exports = async ({ github, context, core }) => {
  const prNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid PR_NUMBER: ${process.env.PR_NUMBER || '(empty)'}`);
  }
  const forceResolve = process.env.COMMAND_MODE === 'resolve';
  const { owner, repo } = context.repo;
  const body = forceResolve ? (await readHeadInfo(github, { owner, repo, prNumber, core })).body : '';
  const threads = await listReviewThreads(github, { owner, repo, prNumber });

  let resolved = 0;
  let replied = 0;
  for (const thread of threads) {
    const outcome = await processThread({ github, owner, repo, prNumber, thread, forceResolve, body });
    if (!outcome) continue;
    if (outcome.resolved) resolved += 1;
    if (outcome.replied) replied += 1;
  }
  core.setOutput('auto_resolved', String(resolved));
  core.info(
    forceResolve
      ? `Resolved ${resolved} outdated thread(s); posted explanation on ${replied} OCR thread(s).`
      : `Auto-resolved ${resolved} outdated thread(s) (count folded into the sticky summary; no per-thread replies).`
  );
};
