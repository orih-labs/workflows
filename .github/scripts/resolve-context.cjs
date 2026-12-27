const fs = require('fs');
const path = require('path');

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function fetchGitHub(url, token, accept = 'application/vnd.github+json') {
  return fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      'User-Agent': 'open-code-review-workflow',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
}

async function resolvePrContext({ github, core, env }) {
  const owner = env.REPO_OWNER || '';
  const repo = (env.GITHUB_REPOSITORY || '').split('/')[1] || '';
  const prNumber = env.PR_NUMBER || '';
  const token = env.APP_TOKEN || '';
  const prUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}`;

  let baseRef = env.EVENT_BASE_REF || '';
  let headSha = env.EVENT_HEAD_SHA || '';
  let prFiles = 0;
  let prAdditions = 0;
  let prDeletions = 0;

  try {
    const resp = await fetchGitHub(prUrl, token);
    if (resp.ok) {
      const pr = await resp.json();
      baseRef = (pr.base && pr.base.ref) || baseRef;
      headSha = (pr.head && pr.head.sha) || headSha;
      prFiles = pr.changed_files || 0;
      prAdditions = pr.additions || 0;
      prDeletions = pr.deletions || 0;
    } else {
      core.warning(`Could not fetch PR #${prNumber} metadata (HTTP ${resp.status}); falling back to event values.`);
    }
  } catch (err) {
    core.warning(`Could not fetch PR #${prNumber} metadata (${err.message}); falling back to event values.`);
  }

  if (!baseRef || !headSha) {
    throw new Error(`Could not resolve base_ref/head_sha for PR #${prNumber}`);
  }
  core.setOutput('base_ref', baseRef);
  core.setOutput('head_sha', headSha);
  core.setOutput('pr_files', String(prFiles));
  core.setOutput('pr_additions', String(prAdditions));
  core.setOutput('pr_deletions', String(prDeletions));
}

async function resolveRules({ core, env, runnerTemp }) {
  const owner = env.REPO_OWNER || '';
  const globalRepo = env.INPUT_GLOBAL_REPO || '';
  const globalPath = env.INPUT_GLOBAL_RULES_PATH || '';
  const localPath = env.INPUT_LOCAL_RULES_PATH || '';
  const token = env.APP_TOKEN || '';

  let globalRules = { rules: [] };
  if (globalRepo && globalPath) {
    const encodedPath = globalPath.split('/').map(encodeURIComponent).join('/');
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(globalRepo)}/contents/${encodedPath}`;
    try {
      const resp = await fetchGitHub(url, token, 'application/vnd.github.raw');
      if (resp.ok) {
        const text = await resp.text();
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.rules)) globalRules = parsed;
        else core.warning(`Global rules at ${owner}/${globalRepo}/${globalPath} have no rules array; ignoring.`);
      } else {
        core.warning(`Could not fetch global rules (${owner}/${globalRepo}/${globalPath}, HTTP ${resp.status}); continuing without global rules.`);
      }
    } catch (err) {
      core.warning(`Could not load global rules (${owner}/${globalRepo}/${globalPath}): ${err.message}; continuing without global rules.`);
    }
  }

  let localRules = { rules: [] };
  if (localPath && fs.existsSync(localPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(localPath, 'utf8'));
      if (parsed && Array.isArray(parsed.rules)) localRules = parsed;
      else core.warning(`Local rules at ${localPath} have no rules array; ignoring.`);
    } catch (err) {
      core.warning(`Could not parse local rules at ${localPath}: ${err.message}; ignoring.`);
    }
  }

  const merged = {
    rules: [
      ...(Array.isArray(globalRules.rules) ? globalRules.rules : []),
      ...(Array.isArray(localRules.rules) ? localRules.rules : []),
    ],
  };
  const mergedPath = path.join(runnerTemp, 'ocr-merged-rule.json');
  writeJson(mergedPath, merged);

  const ruleCount = merged.rules.length;
  if (ruleCount > 0) core.info(`Loaded ${ruleCount} merged OCR rule(s).`);
  else core.info('No custom OCR rules found; using built-in ruleset only.');

  const rulesSummaryPath = path.join(runnerTemp, 'ocr-rules-summary.md');
  const escapeHtml = (value) => String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const shown = merged.rules.slice(0, 20).map((rule) => {
    const rulePath = clean(rule.path || '**/*').replace(/`/g, '\\`');
    const ruleText = clean(rule.rule || '').slice(0, 500);
    return `- \`${rulePath}\` — ${escapeHtml(ruleText)}`;
  });
  const more = ruleCount > shown.length ? `\n\n_... and ${ruleCount - shown.length} more rule(s)._` : '';
  fs.writeFileSync(rulesSummaryPath, `${shown.join('\n')}${more}\n`, 'utf8');

  core.setOutput('rules_file', ruleCount > 0 ? mergedPath : '');
  core.setOutput('rule_count', String(ruleCount));
  core.setOutput('rules_summary_path', rulesSummaryPath);
}

async function resolveBackground({ core, env, runnerTemp }) {
  const owner = env.REPO_OWNER || '';
  const repo = (env.GITHUB_REPOSITORY || '').split('/')[1] || '';
  const pr = env.PR_NUMBER || '';
  const token = env.APP_TOKEN || '';
  const bgOut = path.join(runnerTemp, 'ocr-background.txt');
  fs.writeFileSync(bgOut, '', 'utf8');

  if (!pr || !owner) {
    core.setOutput('background', '');
    return;
  }

  const headersRaw = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw' };
  const headersJson = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' };
  const escapedOwner = owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  try {
    const prResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${pr}`, { headers: headersJson });
    const headSha = prResp.ok ? ((await prResp.json()).head || {}).sha : null;

    const filesResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${pr}/files?per_page=100`, { headers: headersJson });
    if (filesResp.ok) {
      const files = await filesResp.json();
      const workflowFiles = files
        .filter((file) => file.status !== 'removed' && /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/.test(file.filename))
        .slice(0, 10);

      const refs = new Map();
      const re = new RegExp(`uses:\\s*${escapedOwner}/([A-Za-z0-9._-]+)/(\\.github/workflows/[A-Za-z0-9._/-]+\\.ya?ml)@([A-Za-z0-9._-]+)`, 'g');
      for (const wf of workflowFiles) {
        let text = '';
        if (fs.existsSync(wf.filename)) {
          text = fs.readFileSync(wf.filename, 'utf8');
        } else if (headSha) {
          const wfResp = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/contents/${wf.filename}?ref=${encodeURIComponent(headSha)}`,
            { headers: headersRaw },
          );
          if (wfResp.ok) text = await wfResp.text();
        }
        if (!text) continue;
        let match;
        while ((match = re.exec(text)) !== null) {
          refs.set(`${match[1]}/${match[2]}@${match[3]}`, { r: match[1], p: match[2], s: match[3] });
        }
      }

      const chunks = [];
      let totalBytes = 0;
      const visited = new Set();
      const queue = Array.from(refs.values());
      while (queue.length > 0 && visited.size < 4 && totalBytes < 32000) {
        const item = queue.shift();
        const key = `${item.r}/${item.p}@${item.s}`;
        if (visited.has(key)) continue;
        visited.add(key);

        const resp = await fetch(
          `https://api.github.com/repos/${owner}/${item.r}/contents/${item.p}?ref=${encodeURIComponent(item.s)}`,
          { headers: headersRaw },
        );
        if (!resp.ok) continue;
        const body = await resp.text();
        const slice = body.slice(0, Math.max(0, 32000 - totalBytes));
        if (!slice) {
          if (totalBytes >= 32000) break;
          continue;
        }
        chunks.push(`### Referenced reusable workflow: ${owner}/${key}\n\`\`\`yaml\n${slice}\n\`\`\``);
        totalBytes += slice.length;

        const localRe = /uses:\s*\.\/(\.github\/workflows\/[A-Za-z0-9._/-]+\.ya?ml)/g;
        let localMatch;
        while ((localMatch = localRe.exec(body)) !== null) {
          queue.push({ r: item.r, p: localMatch[1], s: item.s });
        }
      }

      if (chunks.length > 0) {
        const out = `Referenced organization reusable workflows (read from the exact pinned ref):\n\n${chunks.join('\n\n')}`;
        fs.writeFileSync(bgOut, out, 'utf8');
        core.info(`Loaded ${chunks.length} referenced reusable workflow(s) into OCR background (${totalBytes} bytes).`);
      }
    }
  } catch (err) {
    core.warning(`Failed to load reusable workflow background: ${err.message}`);
  }

  const text = fs.readFileSync(bgOut, 'utf8');
  core.setOutput('background', text);
}

module.exports = async ({ github, core }) => {
  const env = process.env;
  const runnerTemp = env.RUNNER_TEMP || '/tmp';
  await resolvePrContext({ github, core, env });
  await resolveRules({ core, env, runnerTemp });
  await resolveBackground({ core, env, runnerTemp });
  core.setOutput('pr_number', env.PR_NUMBER || '');
};
