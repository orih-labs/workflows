const fs = require('node:fs');
const { isOwnedOcrFindingRoot } = require('./lib/bot.cjs');
const { verifyFinding, lineRange } = require('./lib/verify-finding.cjs');
const {
  reopenMarker,
  getReviewThread,
  unresolveThread,
  dismissBotApprovalsAt,
  recordSummaryNote,
  listResolvedOcrCandidates,
} = require('./lib/reopen.cjs');

const MAX_REOPENS_PER_HEAD = 2;
const MAX_LLM_VERIFICATIONS_PER_RUN = 10;
const DEFAULT_STATE_FILE = '.ocr-reopen-poll-state.json';

function locationLabel(root, range) {
  if (!root.path) return 'PR';
  if (!range) return `\`${root.path}\``;
  return range[0] === range[1]
    ? `\`${root.path}:${range[0]}\``
    : `\`${root.path}:${range[0]}-${range[1]}\``;
}

// {threadNodeId: headSha | unknown@headSha | capped@headSha}: resolved, unverified, or
// reopen-capped at that head. Any read or parse problem means "no cache": the poll re-checks
// everything instead of failing.
function readState(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed).filter(([, head]) => typeof head === 'string'));
}

function isCachedForHead(value, headSha) {
  return value === headSha || value === `unknown@${headSha}` || value === `capped@${headSha}`;
}

function isEligiblePr(pr, fullName) {
  if (!pr || pr.state !== 'open' || pr.draft) return false;
  const user = pr.user || {};
  const login = String(user.login || '').toLowerCase();
  // Bot PRs (dependabot, renovate, our own learn PRs) are out of scope.
  if (user.type === 'Bot' || login.endsWith('[bot]')) return false;
  // Fork heads cannot be verified against this repository's refs.
  return pr.head?.repo?.full_name === fullName;
}

async function listInstallationRepos(github) {
  const repos = [];
  for (let page = 1; page <= 100; page += 1) {
    const { data } = await github.rest.apps.listReposAccessibleToInstallation({ per_page: 100, page });
    const batch = data?.repositories || [];
    repos.push(...batch);
    if (batch.length < 100 || repos.length >= Number(data?.total_count || 0)) break;
  }
  return repos;
}

async function reopenThread({ github, owner, repo, prNumber, headSha, threadId, rootId, marker, shortSha, result, appSlug, core }) {
  await unresolveThread(github, threadId);
  await dismissBotApprovalsAt({ github, owner, repo, prNumber, headSha, appSlug, core });
  await github.rest.pulls.createReplyForReviewComment({
    owner,
    repo,
    pull_number: prNumber,
    comment_id: rootId,
    body: `${marker}\nStill present at \`${shortSha}\`: ${result.evidence}.`,
  });
  core.info(`Reopened OCR finding thread ${threadId} at ${shortSha} (${result.source}).`);
}

async function loadCandidate({ github, owner, repo, threadNodeId, appSlug, core }) {
  const thread = await getReviewThread(github, threadNodeId);
  if (!thread || !thread.isResolved) {
    core.info(`Review thread ${threadNodeId} is absent or not resolved; skipping.`);
    return null;
  }
  const comments = thread.comments?.nodes || [];
  const rootId = comments[0]?.databaseId;
  if (!rootId) {
    core.warning(`Review thread ${thread.id} has no root comment; skipping.`);
    return null;
  }
  const { data: root } = await github.rest.pulls.getReviewComment({ owner, repo, comment_id: rootId });
  if (!isOwnedOcrFindingRoot(root, appSlug)) {
    core.info(`Resolved thread ${thread.id} is not an OpenCodeReview finding; ignoring.`);
    return null;
  }
  return { thread, comments, root, rootId };
}

async function handleThread({ github, context, core, owner, repo, prNumber, headSha, threadNodeId, appSlug, state, budget }) {
  const candidate = await loadCandidate({ github, owner, repo, threadNodeId, appSlug, core });
  if (!candidate) return 'skipped';
  const { thread, comments, root, rootId } = candidate;

  const shortSha = String(headSha).slice(0, 7);
  const marker = reopenMarker(headSha);
  const range = lineRange(root);
  const permalink = `${context.serverUrl || 'https://github.com'}/${owner}/${repo}/pull/${prNumber}#discussion_r${rootId}`;
  const key = `#discussion_r${rootId}`;
  const note = (suffix) => `- [${locationLabel(root, range)}](${permalink}) — ${suffix}`;
  const summarize = (entry) => recordSummaryNote({ github, owner, repo, prNumber, appSlug, key, entry, core });

  const result = await verifyFinding({
    github,
    owner,
    repo,
    headSha,
    root,
    core,
    llmBudget: budget,
    isOutdated: thread.isOutdated,
  });
  if (result.verdict === 'resolved') {
    // A verified-resolved finding gets no comment at all; the cache is what keeps the next
    // hourly run from re-verifying (or re-asking the LLM) until the head moves.
    state[threadNodeId] = headSha;
    core.info(`OCR finding thread ${thread.id} is fixed at ${shortSha} (${result.source || 'llm'}); leaving resolved.`);
    return 'resolved';
  }
  if (result.verdict === 'skipped') {
    core.info(`Skipped OCR finding thread ${thread.id} at ${shortSha}: ${result.detail}.`);
    return 'skipped';
  }
  if (result.verdict !== 'still present') {
    state[threadNodeId] = `unknown@${headSha}`;
    core.warning(`Could not verify resolved OCR thread ${thread.id} at ${shortSha}: ${result.detail}`);
    await summarize(note(`could not verify at \`${shortSha}\` (${result.detail}).`));
    return 'unverified';
  }
  delete state[threadNodeId];
  const reopens = comments.filter((c) => String(c.body || '').includes(marker)).length;
  if (reopens >= MAX_REOPENS_PER_HEAD) {
    core.info(`Reopen cap (${MAX_REOPENS_PER_HEAD}) reached for thread ${thread.id} at ${shortSha}; leaving resolved.`);
    state[threadNodeId] = `capped@${headSha}`;
    await summarize(note(`resolved but still failing at \`${shortSha}\` (reopen cap reached).`));
    return 'capped';
  }
  await reopenThread({ github, owner, repo, prNumber, headSha, threadId: thread.id, rootId, marker, shortSha, result, appSlug, core });
  return 'reopened';
}

async function pollPullRequest({ github, context, core, owner, repo, pr, appSlug, state, seen, budget, stats }) {
  const headSha = pr.head?.sha;
  if (!headSha) return;
  const threadIds = await listResolvedOcrCandidates(github, { owner, repo, prNumber: pr.number, appSlug });
  for (const threadNodeId of threadIds) {
    seen.add(threadNodeId);
    stats.candidates += 1;
    if (isCachedForHead(state[threadNodeId], headSha)) {
      stats.cached += 1;
      continue;
    }
    try {
      const outcome = await handleThread({ github, context, core, owner, repo, prNumber: pr.number, headSha, threadNodeId, appSlug, state, budget });
      stats[outcome] += 1;
    } catch (err) {
      stats.errors += 1;
      core.warning(`Could not re-check resolved thread ${threadNodeId} on ${owner}/${repo}#${pr.number}: ${err.message}`);
    }
  }
}

async function pollRepoPrs({ github, context, core, repo, owner, name, appSlug, state, seen, budget, stats }) {
  let prs;
  try {
    prs = await github.paginate(github.rest.pulls.list, { owner, repo: name, state: 'open', per_page: 100 });
  } catch (err) {
    stats.errors += 1;
    core.warning(`Skipping repository ${repo.full_name}: ${err.message}`);
    return;
  }
  for (const pr of prs) {
    if (!isEligiblePr(pr, repo.full_name)) continue;
    stats.prs += 1;
    try {
      await pollPullRequest({ github, context, core, owner, repo: name, pr, appSlug, state, seen, budget, stats });
    } catch (err) {
      stats.errors += 1;
      core.warning(`Skipping pull request ${repo.full_name}#${pr.number}: ${err.message}`);
    }
  }
}

async function pollRepo(args) {
  const { repo, stats } = args;
  if (repo.archived) return;
  const [owner, name] = String(repo.full_name).split('/');
  if (!owner || !name) return;
  stats.repos += 1;
  await pollRepoPrs({ ...args, owner, name });
}

function finalizePoll({ stateFile, state, seen, stats, budget, core }) {
  // Drop state for threads that are no longer resolved OCR candidates, unless a repo or PR
  // failed this run: its candidates were not seen, so pruning would discard live entries.
  if (stats.errors === 0) {
    for (const id of Object.keys(state)) if (!seen.has(id)) delete state[id];
  }
  try {
    fs.writeFileSync(stateFile, JSON.stringify(state));
  } catch (err) {
    core.warning(`Could not write resolved-finding poll state ${stateFile}: ${err.message}`);
  }
  core.info(
    `Resolved-finding poll: ${stats.repos} repo(s), ${stats.prs} PR(s), ${stats.candidates} candidate thread(s) — ` +
    `${stats.cached} cached, ${stats.reopened} reopened, ${stats.capped} at reopen cap, ${stats.resolved} verified resolved, ` +
    `${stats.skipped} skipped, ${stats.unverified} unverified, ${stats.errors} error(s); ` +
    `LLM verifications ${budget.used}/${budget.max}.`
  );
}

async function poll({ github, context, core }) {
  const appSlug = process.env.APP_SLUG || '';
  const stateFile = process.env.REOPEN_POLL_STATE || DEFAULT_STATE_FILE;
  const state = readState(stateFile);
  const budget = { max: MAX_LLM_VERIFICATIONS_PER_RUN, used: 0 };
  const seen = new Set();
  const stats = {
    repos: 0,
    prs: 0,
    candidates: 0,
    cached: 0,
    reopened: 0,
    capped: 0,
    resolved: 0,
    skipped: 0,
    unverified: 0,
    errors: 0,
  };

  const repos = await listInstallationRepos(github);
  for (const repo of repos) {
    await pollRepo({ github, context, core, repo, appSlug, state, seen, budget, stats });
  }
  finalizePoll({ stateFile, state, seen, stats, budget, core });
}

module.exports = async ({ github, context, core }) => {
  await poll({ github, context, core });
};
