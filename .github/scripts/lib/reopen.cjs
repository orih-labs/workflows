const { botLogin, isOwnedOcrFindingRoot } = require('./bot.cjs');
const { findSummaryComment } = require('./summary.cjs');

const CHECKS_START = '<!-- ocr-resolve-checks:start -->';
const CHECKS_END = '<!-- ocr-resolve-checks:end -->';
const AUTO_APPROVE_MARKER = '<!-- ocr-auto-approve -->';

function reopenMarker(headSha) {
  return `<!-- ocr-reopen:${headSha} -->`;
}

async function getReviewThread(github, threadNodeId) {
  const query = `
    query($id: ID!) {
      node(id: $id) {
        ... on PullRequestReviewThread {
          id
          isResolved
          isOutdated
          comments(first: 100) {
            nodes { databaseId body }
          }
        }
      }
    }
  `;
  const result = await github.graphql(query, { id: threadNodeId });
  return result?.node || null;
}

async function unresolveThread(github, threadId) {
  await github.graphql(
    `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`,
    { id: threadId }
  );
}

async function listUnresolvedOcrThreads(github, { owner, repo, prNumber, appSlug }) {
  const query = `
    query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $pr) {
          reviewThreads(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              isResolved
              comments(first: 1) {
                nodes { body author { login } }
              }
            }
          }
        }
      }
    }
  `;
  const unresolved = [];
  let after = null;
  do {
    const result = await github.graphql(query, { owner, repo, pr: prNumber, after });
    const connection = result?.repository?.pullRequest?.reviewThreads;
    for (const thread of connection?.nodes || []) {
      if (thread.isResolved) continue;
      const root = thread.comments?.nodes?.[0];
      if (!root) continue;
      const rootLike = { body: root.body, user: { login: root.author?.login } };
      if (isOwnedOcrFindingRoot(rootLike, appSlug)) unresolved.push(thread.id);
    }
    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
  } while (after);
  return unresolved;
}

// Threads that are resolved (by any actor: human, PR author, agent or bot) and whose root
// comment is an OpenCodeReview finding — the candidates a scheduled poll re-checks.
async function listResolvedOcrCandidates(github, { owner, repo, prNumber, appSlug }) {
  const query = `
    query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $pr) {
          reviewThreads(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id
              isResolved
              resolvedBy { login }
              comments(first: 1) {
                nodes { body author { login } }
              }
            }
          }
        }
      }
    }
  `;
  const resolved = [];
  let after = null;
  do {
    const result = await github.graphql(query, { owner, repo, pr: prNumber, after });
    const connection = result?.repository?.pullRequest?.reviewThreads;
    for (const thread of connection?.nodes || []) {
      if (!thread.isResolved || !thread.resolvedBy) continue;
      const root = thread.comments?.nodes?.[0];
      if (!root) continue;
      const rootLike = { body: root.body, user: { login: root.author?.login } };
      if (isOwnedOcrFindingRoot(rootLike, appSlug)) resolved.push(thread.id);
    }
    if (!connection?.pageInfo?.hasNextPage) break;
    after = connection.pageInfo.endCursor;
  } while (after);
  return resolved;
}

async function fetchReviews(github, { owner, repo, prNumber, core }) {
  try {
    return await github.paginate(github.rest.pulls.listReviews, {
      owner,
      repo,
      pull_number: prNumber,
      per_page: 100,
    });
  } catch (err) {
    core.warning(`Could not list reviews to dismiss stale approvals: ${err.message}`);
    return null;
  }
}

function isStaleApproval(review, expectedLogin, headSha) {
  const isBot = String((review.user && review.user.login) || '').toLowerCase() === expectedLogin;
  return (
    review.state === 'APPROVED' &&
    review.commit_id === headSha &&
    isBot &&
    String(review.body || '').includes(AUTO_APPROVE_MARKER)
  );
}

async function dismissReview(github, { owner, repo, prNumber, review, core }) {
  try {
    await github.rest.pulls.dismissReview({
      owner,
      repo,
      pull_number: prNumber,
      review_id: review.id,
      message: 'OpenCodeReview reopened a finding that still reproduces at this commit.',
    });
    return true;
  } catch (err) {
    core.warning(`Could not dismiss stale approval ${review.id}: ${err.message}`);
    return false;
  }
}

async function dismissBotApprovalsAt({ github, owner, repo, prNumber, headSha, appSlug, core }) {
  const expected = botLogin(appSlug);
  if (!expected) return 0;
  const reviews = await fetchReviews(github, { owner, repo, prNumber, core });
  if (!reviews) return 0;
  let dismissed = 0;
  for (const review of reviews) {
    if (!isStaleApproval(review, expected, headSha)) continue;
    if (await dismissReview(github, { owner, repo, prNumber, review, core })) dismissed += 1;
  }
  return dismissed;
}

function buildChecksBlock(entries) {
  return [
    CHECKS_START,
    '',
    '### 🔁 Resolved OCR thread re-checks',
    '',
    ...entries,
    '',
    CHECKS_END,
  ].join('\n');
}

async function recordSummaryNote({ github, owner, repo, prNumber, appSlug, key, entry, core }) {
  try {
    const summary = await findSummaryComment(github, { owner, repo, prNumber, appSlug });
    if (!summary) {
      core.info('No sticky summary found; resolve re-check note not recorded.');
      return;
    }
    const body = String(summary.body || '');
    const blockRe = new RegExp(`${CHECKS_START}[\\s\\S]*?${CHECKS_END}\\n?`, 'g');
    const existing = (body.match(blockRe) || []).join('\n');
    const entries = existing.split('\n').filter((line) => line.startsWith('- '));
    const idx = entries.findIndex((line) => line.includes(key));
    if (idx >= 0) entries[idx] = entry;
    else entries.push(entry);
    let kept = entries.slice(-10);
    const base = body.replace(blockRe, '').trimEnd();
    const LIMIT = 65000;
    let nextBody = `${base}\n\n${buildChecksBlock(kept)}\n`;
    while (nextBody.length > LIMIT && kept.length > 1) {
      kept = kept.slice(1);
      nextBody = `${base}\n\n${buildChecksBlock(kept)}\n`;
    }
    // ponytail: single read-modify-write, last write wins; a concurrent review run rewriting
    // this comment can drop the note. Re-read + retry here if notes go missing in practice.
    await github.rest.issues.updateComment({ owner, repo, comment_id: summary.id, body: nextBody });
  } catch (err) {
    core.warning(`Could not update sticky summary with resolve re-check note: ${err.message}`);
  }
}

module.exports = {
  CHECKS_START,
  CHECKS_END,
  reopenMarker,
  getReviewThread,
  unresolveThread,
  listUnresolvedOcrThreads,
  listResolvedOcrCandidates,
  dismissBotApprovalsAt,
  recordSummaryNote,
};
