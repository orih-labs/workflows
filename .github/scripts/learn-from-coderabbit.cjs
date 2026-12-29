const { findSummaryComment } = require('./lib/summary.cjs');
const { callLlm, parseExtraBody } = require('./lib/llm.cjs');

const START_MARKER = '<!-- ocr-learnings-added:start -->';
const END_MARKER = '<!-- ocr-learnings-added:end -->';

async function getRepoFile(github, core, owner, repoName, filePath, ref) {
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
    core.warning(`Could not read ${owner}/${repoName}/${filePath}@${ref} (HTTP ${err.status || '?'}): ${err.message}`);
    throw err;
  }
}

async function collectFeedback(github, { owner, sourceRepo, pr, review }) {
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
  return feedbackItems;
}

function buildPrompts({ owner, sourceRepo, pr, learningsFile, ocrRulesFile, feedbackItems }) {
  const systemPrompt = [
    'You are a senior staff engineer maintaining a small, high-signal set of organization-wide code review rules across all repositories.',
    'Given CodeRabbit review feedback from one repository and the existing global rules files, extract ONLY genuinely cross-repository, recurring engineering rules or reviewer false-positive suppressions that apply across multiple different repositories.',
    'When in doubt, return {"rules":[]} — zero new rules is strongly preferred over noisy, obvious, or narrow rules.',
    'REJECT and discard:',
    '- Rules tied to one repository, domain, feature, or bug fix (for example: game/round/timer logic, tab-restore/sessionStorage semantics, specific UI state machines, or specific test fixture mistakes).',
    '- Generic or obvious best practices that a competent reviewer already checks (such as "include the token in tests that test token handling" or "trim strings before comparing").',
    '- One-off PR nitpicks, praise, summaries, and formatting-only comments handled by linters/formatters.',
    '- Anything already semantically covered by existing_global_ocr_rules_json or existing_global_learnings_md, even if phrased differently.',
    'Generalize overly project-specific paths into broad patterns (such as **/*.ts, **/*.go, .github/workflows/*.yml) only when the rule itself is truly reusable org-wide.',
    'Return at most 2 rules, written in concise, imperative English.',
    'Return strict JSON with this exact shape and no markdown fences:',
    '{"rules":[{"path":"glob pattern like **/*.ts or .github/workflows/*.yml","category":"security|correctness|testing|performance|architecture","rule":"Concise reusable rule text"}]}',
    'If nothing new and truly org-wide should be added, return {"rules":[]}.',
  ].join('\n');
  const userPrompt = JSON.stringify({
    source_repository: `${owner}/${sourceRepo}`,
    pull_request: { number: pr.number, title: pr.title },
    existing_global_learnings_md: learningsFile.text.slice(0, 12000),
    existing_global_ocr_rules_json: ocrRulesFile.text.slice(0, 12000),
    coderabbit_feedback: feedbackItems.slice(0, 40),
  });
  return { systemPrompt, userPrompt };
}

function parseRules(rawContent, core) {
  const cleaned = rawContent
    .replace(/^```(?:json)?\s*/i, '')
    .trim()
    .replace(/```$/, '')
    .trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    core.warning(`Could not parse LLM response as JSON: ${cleaned.slice(0, 400)}`);
    return null;
  }
  if (!parsed || !Array.isArray(parsed.rules)) {
    core.warning(`LLM response has no \`rules\` array (got ${parsed === null ? 'null' : typeof parsed.rules}); treating as no new rules.`);
    return [];
  }
  return parsed.rules
    .filter((r) => r && typeof r.rule === 'string' && r.rule.trim().length > 0)
    .map((r) => ({
      path: typeof r.path === 'string' && r.path.trim() ? r.path.trim() : '**/*',
      category: typeof r.category === 'string' && r.category.trim() ? r.category.trim() : 'correctness',
      rule: r.rule.trim(),
    }));
}

function loadOcrConfig(ocrRulesFile, targetRepo, ocrRulesPath) {
  if (!ocrRulesFile.exists || !ocrRulesFile.text.trim()) return { rules: [] };
  let existing;
  try {
    existing = JSON.parse(ocrRulesFile.text);
  } catch (err) {
    throw new Error(`Existing ${targetRepo}/${ocrRulesPath} is not valid JSON: ${err.message}`);
  }
  return existing && Array.isArray(existing.rules) ? existing : { rules: [] };
}

function ruleKey(path, rule) {
  return `${String(path || '').trim().toLowerCase()}|${String(rule || '').trim().toLowerCase()}`;
}

function ruleTokens(rule) {
  return new Set(
    String(rule || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function isNearDuplicate(candidate, existingRule) {
  const samePath =
    String(candidate.path || '').trim().toLowerCase() ===
    String(existingRule.path || '').trim().toLowerCase();
  if (!samePath) return false;
  const a = ruleTokens(candidate.rule);
  const b = ruleTokens(existingRule.rule);
  if (a.size === 0 || b.size === 0) return false;
  let overlap = 0;
  for (const w of a) {
    if (b.has(w)) overlap += 1;
  }
  const union = a.size + b.size - overlap;
  return union > 0 && overlap / union >= 0.6;
}

function newRules(candidates, ocrConfig) {
  const existing = new Set(ocrConfig.rules.map((r) => ruleKey(r.path, r.rule)));
  const seen = [...ocrConfig.rules];
  const fresh = [];
  for (const candidate of candidates) {
    const key = ruleKey(candidate.path, candidate.rule);
    if (existing.has(key)) continue;
    if (seen.some((prev) => isNearDuplicate(candidate, prev))) continue;
    existing.add(key);
    seen.push(candidate);
    fresh.push(candidate);
  }
  return fresh;
}

function learningsHeader(owner, ocrRulesPath) {
  return [
    '# Global Review Learnings',
    '',
    `Reusable engineering rules distilled from CodeRabbit reviews across \`${owner}\` repositories.`,
    `Kept in sync with \`${ocrRulesPath}\`, which is merged automatically during every \`open-code-review.yml\` run.`,
    '',
  ].join('\n');
}

function buildUpdatedLearnings({ learningsFile, header, owner, sourceRepo, pr, rules }) {
  let updated = learningsFile.exists ? learningsFile.text.trimEnd() + '\n' : header;
  if (!updated.trimStart().startsWith('# ')) updated = `${header}\n${updated.trimStart()}`;
  const dateStr = new Date().toISOString().slice(0, 10);
  updated += `\n## Learned from ${owner}/${sourceRepo}#${pr.number} (${dateStr})\n\n`;
  for (const r of rules) updated += `- **[${r.category}]** (\`${r.path}\`) ${r.rule}\n`;
  return updated;
}

function buildPrBody({ owner, sourceRepo, pr, targetRepo, learningsPath, ocrRulesPath, rules, ruleSummary }) {
  return [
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
  ].join('\n');
}

function buildLearningSection({ owner, targetRepo, learnPr, rules, rulesMarkdown }) {
  return [
    START_MARKER,
    '',
    '---',
    '',
    '### 📚 Learnings added',
    '',
    `Distilled **${rules.length}** new global review rule(s) from CodeRabbit feedback. Review and merge in [\`${owner}/${targetRepo}\`](${learnPr.html_url}):`,
    '',
    rulesMarkdown,
    '',
    END_MARKER,
  ].join('\n');
}

async function reportLearnings({ github, owner, sourceRepo, targetRepo, pr, learnPr, rules, ruleSummary, core }) {
  const summaryComment = await findSummaryComment(github, {
    owner,
    repo: sourceRepo,
    prNumber: pr.number,
    appSlug: process.env.APP_SLUG || '',
  });
  const section = (rulesMarkdown) => buildLearningSection({ owner, targetRepo, learnPr, rules, rulesMarkdown });
  if (!summaryComment) {
    await github.rest.issues.createComment({
      owner,
      repo: sourceRepo,
      issue_number: pr.number,
      body: `Learned **${rules.length}** new global review rule(s) from CodeRabbit feedback. Review and merge in \`${owner}/${targetRepo}\`: ${learnPr.html_url}`,
    });
    return;
  }
  const withoutOld = String(summaryComment.body || '')
    .replace(new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}\\n?`, 'g'), '')
    .trimEnd();
  const LIMIT = 65000;
  const shortBlock = section('_Rule list omitted to fit the GitHub comment limit; see the learning PR._');
  let nextBody = `${withoutOld}\n\n${section(ruleSummary.slice(0, 4000))}\n`;
  if (nextBody.length > LIMIT) {
    // Keep the heading, markers and learning PR link; trim the older summary instead.
    // Room is computed so END_MARKER survives intact: a blind slice could break the marker.
    // Cut on a line boundary so a trimmed line is not left half-written.
    const tail = `\n\n${shortBlock}\n`;
    const room = Math.max(0, LIMIT - tail.length);
    const cut = withoutOld.slice(0, room);
    const cutLine = cut.slice(0, cut.lastIndexOf('\n') + 1);
    nextBody = (cutLine || cut) + tail;
    core.warning('Trimmed sticky summary to fit the GitHub comment limit while keeping the learning PR link.');
  }
  await github.rest.issues.updateComment({
    owner,
    repo: sourceRepo,
    comment_id: summaryComment.id,
    body: nextBody,
  });
  core.info(`Appended learnings to sticky summary comment ${summaryComment.id}.`);
}

async function openLearningPr({ github, owner, targetRepo, targetDefaultBranch, branchName, learningsPath, ocrRulesPath, learningsFile, ocrRulesFile, updatedLearnings, updatedOcrJson, commitMsg, body }) {
  const { data: baseRef } = await github.rest.git.getRef({
    owner,
    repo: targetRepo,
    ref: `heads/${targetDefaultBranch}`,
  });
  await github.rest.git.createRef({
    owner,
    repo: targetRepo,
    ref: `refs/heads/${branchName}`,
    sha: baseRef.object.sha,
  });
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
  const { data: learnPr } = await github.rest.pulls.create({
    owner,
    repo: targetRepo,
    title: commitMsg,
    head: branchName,
    base: targetDefaultBranch,
    body,
  });
  return learnPr;
}

function skipReason(pr, review, branchPrefix) {
  if (!pr || !review || !review.id) return 'Event does not contain pull_request and review payloads; skipping.';
  if (branchPrefix && pr.head.ref.startsWith(branchPrefix)) return `Skipping self-generated learning PR branch: ${pr.head.ref}`;
  return '';
}

async function openLearningPrSafe({ core, args }) {
  try {
    return await openLearningPr(args);
  } catch (err) {
    core.setFailed(`Failed to open the learning PR in ${args.owner}/${args.targetRepo} (branch ${args.branchName}): HTTP ${err.status || '?'} ${err.message}`);
    return null;
  }
}

module.exports = async ({ github, context, core }) => {
  const { owner, repo: sourceRepo } = context.repo;
  const targetRepo = process.env.TARGET_REPO || sourceRepo;
  const pr = context.payload.pull_request;
  const review = context.payload.review;
  const branchPrefix = process.env.PR_BRANCH_PREFIX || 'chore/learn-coderabbit-';
  const skip = skipReason(pr, review, branchPrefix);
  if (skip) {
    core.info(skip);
    return;
  }

  const feedbackItems = await collectFeedback(github, { owner, sourceRepo, pr, review });
  if (feedbackItems.length === 0) {
    core.info('No actionable feedback found in CodeRabbit review; skipping.');
    return;
  }

  const { data: targetInfo } = await github.rest.repos.get({ owner, repo: targetRepo });
  const targetDefaultBranch = targetInfo.default_branch;
  const learningsPath = process.env.LEARNINGS_PATH;
  const ocrRulesPath = process.env.OCR_RULES_PATH;
  const learningsFile = await getRepoFile(github, core, owner, targetRepo, learningsPath, targetDefaultBranch);
  const ocrRulesFile = await getRepoFile(github, core, owner, targetRepo, ocrRulesPath, targetDefaultBranch);

  const { systemPrompt, userPrompt } = buildPrompts({
    owner,
    sourceRepo,
    pr,
    learningsFile,
    ocrRulesFile,
    feedbackItems,
  });
  const rawContent = await callLlm({
    env: {
      ...process.env,
      LLM_EXTRA_BODY: JSON.stringify({ ...parseExtraBody(process.env.LLM_EXTRA_BODY, core), thinking: { type: 'disabled' } }),
    },
    systemPrompt,
    userPrompt,
    temperature: 0.1,
    core,
  });

  const candidates = parseRules(rawContent, core);
  if (!candidates) return;
  const ocrConfig = loadOcrConfig(ocrRulesFile, targetRepo, ocrRulesPath);
  const rules = newRules(candidates, ocrConfig);
  if (rules.length === 0) {
    core.info('No new reusable global rules extracted from CodeRabbit review.');
    return;
  }

  const updatedLearnings = buildUpdatedLearnings({
    learningsFile,
    header: learningsHeader(owner, ocrRulesPath),
    owner,
    sourceRepo,
    pr,
    rules,
  });
  for (const r of rules) {
    ocrConfig.rules.push({ path: r.path, rule: r.rule, merge_system_rule: true });
  }
  const updatedOcrJson = JSON.stringify(ocrConfig, null, 2) + '\n';
  const ruleSummary = rules.map((r) => `- **[${r.category}]** (\`${r.path}\`) ${r.rule}`).join('\n');
  const commitMsg = `chore(review): learn global rules from ${sourceRepo} pr #${pr.number}`;

  const safeRepo = sourceRepo.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const learnPr = await openLearningPrSafe({
    core,
    args: {
      github,
      owner,
      targetRepo,
      targetDefaultBranch,
      branchName: `${branchPrefix}${safeRepo}-pr-${pr.number}-${context.runId}`,
      learningsPath,
      ocrRulesPath,
      learningsFile,
      ocrRulesFile,
      updatedLearnings,
      updatedOcrJson,
      commitMsg,
      body: buildPrBody({ owner, sourceRepo, pr, targetRepo, learningsPath, ocrRulesPath, rules, ruleSummary }),
    },
  });
  if (!learnPr) return;

  await reportLearnings({ github, owner, sourceRepo, targetRepo, pr, learnPr, rules, ruleSummary, core });
  core.info(`Opened global learning PR: ${learnPr.html_url}`);
};

module.exports.parseRules = parseRules;
