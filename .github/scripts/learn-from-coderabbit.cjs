const { findSummaryComment } = require('./lib/summary.cjs');

module.exports = async ({ github, context, core }) => {
const { owner, repo: sourceRepo } = context.repo;
const targetRepo = process.env.TARGET_REPO || sourceRepo;
const pr = context.payload.pull_request;
const review = context.payload.review;
if (!pr || !review) {
  core.info('Event does not contain pull_request and review payloads; skipping.');
  return;
}

const branchPrefix = process.env.PR_BRANCH_PREFIX;
if (pr.head.ref.startsWith(branchPrefix)) {
  core.info(`Skipping self-generated learning PR branch: ${pr.head.ref}`);
  return;
}

// Read inline comments belonging to this CodeRabbit review in the source repository
const reviewComments = await github.paginate(
  github.rest.pulls.listReviewCommentsForReview,
  { owner, repo: sourceRepo, pull_number: pr.number, review_id: review.id, per_page: 100 }
);

const feedbackItems = [];
if (review.body && review.body.trim()) {
  feedbackItems.push({ path: '(review summary)', line: null, body: review.body.trim().slice(0, 6000) });
}
for (const c of reviewComments) {
  if (!c.body || !c.body.trim()) continue;
  feedbackItems.push({
    path: c.path,
    line: c.line || c.original_line || null,
    body: c.body.trim().slice(0, 2000),
  });
}

if (feedbackItems.length === 0) {
  core.info('No actionable feedback found in CodeRabbit review; skipping.');
  return;
}

// Read existing global rules from target_repo (e.g., orih-labs/workflows)
const { data: targetInfo } = await github.rest.repos.get({ owner, repo: targetRepo });
const targetDefaultBranch = targetInfo.default_branch;

async function getRepoFile(repoName, filePath, ref) {
  try {
    const { data } = await github.rest.repos.getContent({ owner, repo: repoName, path: filePath, ref });
    if (Array.isArray(data) || !data.content) return { exists: false, sha: null, text: '' };
    return {
      exists: true,
      sha: data.sha,
      text: Buffer.from(data.content, 'base64').toString('utf8'),
    };
  } catch (err) {
    if (err.status === 404) return { exists: false, sha: null, text: '' };
    throw err;
  }
}

const learningsPath = process.env.LEARNINGS_PATH;
const ocrRulesPath = process.env.OCR_RULES_PATH;
const learningsFile = await getRepoFile(targetRepo, learningsPath, targetDefaultBranch);
const ocrRulesFile = await getRepoFile(targetRepo, ocrRulesPath, targetDefaultBranch);

const systemPrompt = [
  'You are a senior staff engineer maintaining organization-wide code review rules across all repositories.',
  'Given CodeRabbit review feedback from one repository and the existing global rules files, extract ONLY new, reusable, generalizable engineering rules that apply across future PRs.',
  'Generalize overly project-specific paths into broad patterns (such as **/*.ts, **/*.go, **/*) when the underlying principle is reusable.',
  'Discard one-off PR nitpicks, praise, summaries, duplicates already covered, and formatting-only comments handled by linters/formatters.',
  'Write every rule in concise, imperative English.',
  'Return strict JSON with this exact shape and no markdown fences:',
  '{"rules":[{"path":"glob pattern like **/*.ts or **/*","category":"security|correctness|testing|performance|architecture","rule":"Concise reusable rule text"}]}',
  'If nothing new and reusable should be added, return {"rules":[]}.',
].join('\n');

const userPrompt = JSON.stringify({
  source_repository: `${owner}/${sourceRepo}`,
  pull_request: { number: pr.number, title: pr.title },
  existing_global_learnings_md: learningsFile.text.slice(0, 12000),
  existing_global_ocr_rules_json: ocrRulesFile.text.slice(0, 12000),
  coderabbit_feedback: feedbackItems.slice(0, 40),
});

const llmUrl = process.env.LLM_URL.replace(/\/+$/, '');
const headers = {
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${process.env.OPENCODE_AUTH_TOKEN}`,
};
if (llmUrl.includes('opencode.ai/inference/go/') || llmUrl.includes('opencode.ai/zen/go/')) {
  headers['x-opencode-session'] = `ses_${process.env.REPO_ID}_learn_${pr.number}`;
}

const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || '180') * 1000;
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);

let rawContent = '';
try {
  const resp = await fetch(`${llmUrl}/chat/completions`, {
    method: 'POST',
    headers,
    signal: controller.signal,
    body: JSON.stringify({
      model: process.env.LLM_MODEL,
      temperature: 0.1,
      thinking: { type: 'disabled' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`LLM request failed (${resp.status}): ${errText.slice(0, 500)}`);
  }
  const data = await resp.json();
  rawContent = data.choices?.[0]?.message?.content || '';
} finally {
  clearTimeout(timer);
}

const cleaned = rawContent
  .replace(/^```(?:json)?\s*/i, '')
  .replace(/\s*```$/i, '')
  .trim();

let parsed;
try {
  parsed = JSON.parse(cleaned);
} catch (err) {
  core.warning(`Could not parse LLM response as JSON: ${cleaned.slice(0, 400)}`);
  return;
}

const rules = Array.isArray(parsed.rules)
  ? parsed.rules
      .filter((r) => r && typeof r.rule === 'string' && r.rule.trim().length > 0)
      .map((r) => ({
        path: typeof r.path === 'string' && r.path.trim() ? r.path.trim() : '**/*',
        category: typeof r.category === 'string' && r.category.trim() ? r.category.trim() : 'correctness',
        rule: r.rule.trim(),
      }))
  : [];

if (rules.length === 0) {
  core.info('No new reusable global rules extracted from CodeRabbit review.');
  return;
}

// Build updated rules/global-learnings.md
const header = [
  '# Global Review Learnings',
  '',
  `Reusable engineering rules distilled from CodeRabbit reviews across \`${owner}\` repositories.`,
  `Kept in sync with \`${ocrRulesPath}\`, which is merged automatically during every \`open-code-review.yml\` run.`,
  '',
].join('\n');

let updatedLearnings = learningsFile.exists ? learningsFile.text.trimEnd() + '\n' : header;
const dateStr = new Date().toISOString().slice(0, 10);
updatedLearnings += `\n## Learned from ${owner}/${sourceRepo}#${pr.number} (${dateStr})\n\n`;
for (const r of rules) {
  updatedLearnings += `- **[${r.category}]** (\`${r.path}\`) ${r.rule}\n`;
}

// Build updated rules/global-rule.json
let ocrConfig = { rules: [] };
if (ocrRulesFile.exists && ocrRulesFile.text.trim()) {
  try {
    const existing = JSON.parse(ocrRulesFile.text);
    if (existing && Array.isArray(existing.rules)) {
      ocrConfig = existing;
    }
  } catch (err) {
    throw new Error(`Existing ${targetRepo}/${ocrRulesPath} is not valid JSON: ${err.message}`);
  }
}
for (const r of rules) {
  ocrConfig.rules.push({
    path: r.path,
    rule: r.rule,
    merge_system_rule: true,
  });
}
const updatedOcrJson = JSON.stringify(ocrConfig, null, 2) + '\n';

// Create branch and PR in target_repo (e.g., orih-labs/workflows)
const { data: baseRef } = await github.rest.git.getRef({
  owner,
  repo: targetRepo,
  ref: `heads/${targetDefaultBranch}`,
});
const safeRepo = sourceRepo.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
const branchName = `${branchPrefix}${safeRepo}-pr-${pr.number}-${context.runId}`;
await github.rest.git.createRef({
  owner,
  repo: targetRepo,
  ref: `refs/heads/${branchName}`,
  sha: baseRef.object.sha,
});

const commitMsg = `chore(review): learn global rules from ${sourceRepo} pr #${pr.number}`;
await github.rest.repos.createOrUpdateFileContents({
  owner,
  repo: targetRepo,
  path: learningsPath,
  message: commitMsg,
  content: Buffer.from(updatedLearnings, 'utf8').toString('base64'),
  branch: branchName,
  ...(learningsFile.sha ? { sha: learningsFile.sha } : {}),
});

await github.rest.repos.createOrUpdateFileContents({
  owner,
  repo: targetRepo,
  path: ocrRulesPath,
  message: commitMsg,
  content: Buffer.from(updatedOcrJson, 'utf8').toString('base64'),
  branch: branchName,
  ...(ocrRulesFile.sha ? { sha: ocrRulesFile.sha } : {}),
});

const ruleSummary = rules.map((r) => `- **[${r.category}]** (\`${r.path}\`) ${r.rule}`).join('\n');
const { data: learnPr } = await github.rest.pulls.create({
  owner,
  repo: targetRepo,
  title: commitMsg,
  head: branchName,
  base: targetDefaultBranch,
  body: [
    '## Summary',
    '',
    `Automatically distilled **${rules.length}** new reusable global review rule(s) from CodeRabbit feedback on ${owner}/${sourceRepo}#${pr.number}.`,
    '',
    '## Learned rules',
    '',
    ruleSummary,
    '',
    '## Files updated',
    '',
    `- \`${learningsPath}\` (human-readable global log)`,
    `- \`${ocrRulesPath}\` (automatically merged by \`open-code-review.yml\` across org repos)`,
  ].join('\n'),
});

// Report learnings in the existing OpenCodeReview sticky summary so the
// PR keeps a single top-level bot comment. Fall back to a new comment
// only when no OCR summary exists.
const summaryComment = await findSummaryComment(github, {
  owner,
  repo: sourceRepo,
  prNumber: pr.number,
  appSlug: process.env.APP_SLUG || '',
});

const startMarker = '<!-- ocr-learnings-added:start -->';
const endMarker = '<!-- ocr-learnings-added:end -->';
const ruleList = ruleSummary.slice(0, 4000);
const learningSection = [
  startMarker,
  '',
  '---',
  '',
  `### 📚 Learnings added`,
  '',
  `Distilled **${rules.length}** new global review rule(s) from CodeRabbit feedback. Review and merge in [\`${owner}/${targetRepo}\`](${learnPr.html_url}):`,
  '',
  ruleList,
  '',
  endMarker,
].join('\n');

if (summaryComment) {
  const withoutOld = String(summaryComment.body || '')
    .replace(new RegExp(`${startMarker}[\\s\\S]*?${endMarker}\\n?`, 'g'), '')
    .trimEnd();
  const nextBody = `${withoutOld}\n\n${learningSection}\n`;
  await github.rest.issues.updateComment({
    owner,
    repo: sourceRepo,
    comment_id: summaryComment.id,
    body: nextBody.length <= 65000
      ? nextBody
      : `${withoutOld}\n\n${learningSection.slice(0, Math.max(0, 64500 - withoutOld.length))}\n${endMarker}\n`,
  });
  core.info(`Appended learnings to sticky summary comment ${summaryComment.id}.`);
} else {
  await github.rest.issues.createComment({
    owner,
    repo: sourceRepo,
    issue_number: pr.number,
    body: `Learned **${rules.length}** new global review rule(s) from CodeRabbit feedback. Review and merge in \`${owner}/${targetRepo}\`: ${learnPr.html_url}`,
  });
}
core.info(`Opened global learning PR: ${learnPr.html_url}`);
};
