const fs = require('fs');
const path = require('path');
const { contentsUrl, collectWorkflowRefs, loadWorkflowChunks } = require('./lib/workflow-refs.cjs');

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

async function fetchPrMeta({ owner, repo, prNumber, token, core }) {
  const prUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}`;
  const meta = { baseRef: '', headSha: '', prFiles: '', prAdditions: '', prDeletions: '' };
  try {
    const resp = await fetchGitHub(prUrl, token);
    if (resp.ok) {
      const pr = await resp.json();
      meta.baseRef = (pr.base && pr.base.ref) || '';
      meta.headSha = (pr.head && pr.head.sha) || '';
      // Leave the stats empty when the API did not report them: callers omit
      // them instead of rendering "0 files changed".
      meta.prFiles = pr.changed_files == null ? '' : String(pr.changed_files);
      meta.prAdditions = pr.additions == null ? '' : String(pr.additions);
      meta.prDeletions = pr.deletions == null ? '' : String(pr.deletions);
    } else {
      core.warning(`Could not fetch PR #${prNumber} metadata (HTTP ${resp.status}); falling back to event values.`);
    }
  } catch (err) {
    core.warning(`Could not fetch PR #${prNumber} metadata (${err.message}); falling back to event values.`);
  }
  return meta;
}

function repoEnv(env) {
  const owner = env.REPO_OWNER || '';
  const repo = (env.GITHUB_REPOSITORY || '').split('/')[1] || '';
  const prNumber = env.PR_NUMBER || '';
  return { owner, repo, prNumber };
}

function pickRefs(meta, env) {
  const baseRef = meta.baseRef || env.EVENT_BASE_REF || '';
  const headSha = meta.headSha || env.EVENT_HEAD_SHA || '';
  return { baseRef, headSha };
}

async function resolvePrContext({ core, env }) {
  const { owner, repo, prNumber } = repoEnv(env);
  const meta = await fetchPrMeta({ owner, repo, prNumber, token: env.APP_TOKEN || '', core });
  const { baseRef, headSha } = pickRefs(meta, env);

  if (!baseRef || !headSha) {
    throw new Error(`Could not resolve base_ref/head_sha for PR #${prNumber}`);
  }
  core.setOutput('base_ref', baseRef);
  core.setOutput('head_sha', headSha);
  core.setOutput('pr_files', meta.prFiles);
  core.setOutput('pr_additions', meta.prAdditions);
  core.setOutput('pr_deletions', meta.prDeletions);
  return { baseRef, headSha };
}

async function loadGlobalRules({ owner, env, core }) {
  const globalRepo = env.INPUT_GLOBAL_REPO || '';
  const globalPath = env.INPUT_GLOBAL_RULES_PATH || '';
  if (!globalRepo || !globalPath) return { rules: [] };
  const where = `${owner}/${globalRepo}/${globalPath}`;
  const url = contentsUrl(owner, globalRepo, globalPath);
  try {
    const resp = await fetchGitHub(url, env.APP_TOKEN || '', 'application/vnd.github.raw');
    if (!resp.ok) {
      core.warning(`Could not fetch global rules (${where}, HTTP ${resp.status}); continuing without global rules.`);
      return { rules: [] };
    }
    const parsed = JSON.parse(await resp.text());
    if (parsed && Array.isArray(parsed.rules)) return parsed;
    core.warning(`Global rules at ${where} have no rules array; ignoring.`);
  } catch (err) {
    core.warning(`Could not load global rules (${where}): ${err.message}; continuing without global rules.`);
  }
  return { rules: [] };
}

function loadLocalRules(localPath, core) {
  if (!localPath || !fs.existsSync(localPath)) return { rules: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    if (parsed && Array.isArray(parsed.rules)) return parsed;
    core.warning(`Local rules at ${localPath} have no rules array; ignoring.`);
  } catch (err) {
    core.warning(`Could not parse local rules at ${localPath}: ${err.message}; ignoring.`);
  }
  return { rules: [] };
}

function rulesSummary(rules) {
  const escapeHtml = (value) => String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const shown = rules.slice(0, 20).map((rule) => {
    const rulePath = clean(rule.path || '**/*').replace(/`/g, '\\`');
    const ruleText = clean(rule.rule || '').slice(0, 500);
    return `- \`${rulePath}\` — ${escapeHtml(ruleText)}`;
  });
  const more = rules.length > shown.length ? `\n\n_... and ${rules.length - shown.length} more rule(s)._` : '';
  return `${shown.join('\n')}${more}\n`;
}

async function resolveRules({ core, env, runnerTemp }) {
  const owner = env.REPO_OWNER || '';
  const globalRules = await loadGlobalRules({ owner, env, core });
  const localRules = loadLocalRules(env.INPUT_LOCAL_RULES_PATH || '', core);
  const merged = {
    rules: [
      ...(Array.isArray(globalRules.rules) ? globalRules.rules : []),
      ...(Array.isArray(localRules.rules) ? localRules.rules : []),
    ],
  };
  const mergedPath = path.join(runnerTemp, 'ocr-merged-rule.json');
  writeJson(mergedPath, merged);

  const ruleCount = merged.rules.length;
  core.info(ruleCount > 0
    ? `Loaded ${ruleCount} merged OCR rule(s).`
    : 'No custom OCR rules found; using built-in ruleset only.');

  const rulesSummaryPath = path.join(runnerTemp, 'ocr-rules-summary.md');
  fs.writeFileSync(rulesSummaryPath, rulesSummary(merged.rules), 'utf8');

  core.setOutput('rules_file', ruleCount > 0 ? mergedPath : '');
  core.setOutput('rule_count', String(ruleCount));
  core.setOutput('rules_summary_path', rulesSummaryPath);
}

async function fetchPrFiles({ owner, repo, pr, headersJson, core }) {
  const files = [];
  // Bounded to 5 pages (500 files): background discovery is best-effort context.
  for (let page = 1; page <= 5; page++) {
    let pageFiles;
    try {
      const filesResp = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${pr}/files?per_page=100&page=${page}`, { headers: headersJson });
      if (!filesResp.ok) {
        core.warning(`Could not list PR #${pr} files (HTTP ${filesResp.status}); stopping pagination.`);
        break;
      }
      pageFiles = await filesResp.json();
    } catch (err) {
      core.warning(`Could not list PR #${pr} files page ${page} (${err.message}); stopping pagination.`);
      break;
    }
    if (!Array.isArray(pageFiles)) break;
    files.push(...pageFiles);
    if (pageFiles.length < 100) break;
  }
  return files;
}

async function loadPrBackground({ owner, repo, pr, headSha, headersRaw, headersJson, core }) {
  if (!pr || !owner || !repo || !headSha) return { chunks: [], totalBytes: 0 };
  const files = await fetchPrFiles({ owner, repo, pr, headersJson, core });
  if (files.length === 0) {
    core.warning(`No PR files listed for PR #${pr}; skipping referenced workflow background.`);
    return { chunks: [], totalBytes: 0 };
  }
  const refs = await collectWorkflowRefs({ owner, repo, files, headSha, headersRaw });
  return loadWorkflowChunks({ owner, refs, headersRaw });
}

const REPO_GUIDANCE_FILES = ['AGENTS.md', 'CLAUDE.md', 'docs/architecture.md'];
const REPO_GUIDANCE_PER_FILE_LIMIT = 10000;
const REPO_GUIDANCE_TOTAL_LIMIT = 20000;

function sliceUtf8Bytes(text, maxBytes) {
  const input = String(text || '');
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;
  let bytes = 0;
  let out = '';
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

async function fetchGuidanceFile({ owner, repo, filePath, ref, headersRaw, core, fetchFn = fetch }) {
  try {
    const resp = await fetchFn(contentsUrl(owner, repo, filePath, ref), { headers: headersRaw });
    if (!resp.ok) return '';
    return (await resp.text()).trim();
  } catch (err) {
    core.warning(`Could not read repo guidance file ${filePath} at ${ref}: ${err.message}`);
    return '';
  }
}

function formatGuidanceChunk(filePath, trimmed, room) {
  let slice = sliceUtf8Bytes(trimmed, room);
  const fullBytes = Buffer.byteLength(trimmed, 'utf8');
  let bytes = Buffer.byteLength(slice, 'utf8');
  let truncated = '';
  if (bytes < fullBytes) {
    const lastNewline = slice.lastIndexOf('\n');
    if (lastNewline > 0) {
      slice = slice.slice(0, lastNewline);
      bytes = Buffer.byteLength(slice, 'utf8');
    }
    const fenceCount = (slice.match(/^```/gm) || []).length;
    const closeFence = fenceCount % 2 === 1 ? '\n```' : '';
    truncated = `${closeFence}\n\n_(truncated)_`;
  }
  return {
    chunk: `### Repository guidance: ${filePath}\n\n${slice}${truncated}`,
    bytes,
  };
}

async function loadRepoGuidance({ owner, repo, baseRef, headersRaw, core, fetchFn = fetch }) {
  if (!owner || !repo || !baseRef) return { chunks: [], totalBytes: 0 };
  const chunks = [];
  let totalBytes = 0;
  for (const filePath of REPO_GUIDANCE_FILES) {
    if (totalBytes >= REPO_GUIDANCE_TOTAL_LIMIT) break;
    const trimmed = await fetchGuidanceFile({ owner, repo, filePath, ref: baseRef, headersRaw, core, fetchFn });
    if (!trimmed) continue;
    const room = Math.min(REPO_GUIDANCE_PER_FILE_LIMIT, REPO_GUIDANCE_TOTAL_LIMIT - totalBytes);
    const { chunk, bytes } = formatGuidanceChunk(filePath, trimmed, room);
    if (bytes === 0) break;
    chunks.push(chunk);
    totalBytes += bytes;
  }
  return { chunks, totalBytes };
}

async function collectBackgroundSections({ owner, repo, pr, baseRef, headSha, headersRaw, headersJson, core }) {
  const sections = [];
  try {
    const guidance = await loadRepoGuidance({ owner, repo, baseRef, headersRaw, core });
    if (guidance.chunks.length > 0) {
      sections.push(`Repository architecture and review guidance (from ${owner}/${repo}@${baseRef}):\n\n${guidance.chunks.join('\n\n')}`);
      core.info(`Loaded ${guidance.chunks.length} repo guidance file(s) from ${baseRef} into OCR background (${guidance.totalBytes} bytes).`);
    }
  } catch (err) {
    core.warning(`Failed to load repo guidance background: ${err.message}`);
  }
  try {
    const { chunks, totalBytes } = await loadPrBackground({ owner, repo, pr, headSha, headersRaw, headersJson, core });
    if (chunks.length > 0) {
      sections.push(`Referenced organization reusable workflows (read from the exact pinned ref):\n\n${chunks.join('\n\n')}`);
      core.info(`Loaded ${chunks.length} referenced reusable workflow(s) into OCR background (${totalBytes} bytes).`);
    }
  } catch (err) {
    core.warning(`Failed to load reusable workflow background: ${err.message}`);
  }
  return sections;
}

async function resolveBackground({ core, env, runnerTemp, baseRef, headSha }) {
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

  // Same headers as fetchGitHub: raw/json fetches elsewhere also send these.
  const apiHeaders = (accept) => ({
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'User-Agent': 'open-code-review-workflow',
    'X-GitHub-Api-Version': '2022-11-28',
  });
  const headersRaw = apiHeaders('application/vnd.github.raw');
  const headersJson = apiHeaders('application/vnd.github+json');
  const sections = await collectBackgroundSections({
    owner,
    repo,
    pr,
    baseRef,
    headSha,
    headersRaw,
    headersJson,
    core,
  });

  if (sections.length > 0) {
    fs.writeFileSync(bgOut, sections.join('\n\n---\n\n'), 'utf8');
  }

  core.setOutput('background', fs.readFileSync(bgOut, 'utf8'));
}

module.exports = async ({ github, core }) => {
  const env = process.env;
  const runnerTemp = env.RUNNER_TEMP || '/tmp';
  const { baseRef, headSha } = await resolvePrContext({ github, core, env });
  await resolveRules({ core, env, runnerTemp });
  await resolveBackground({ core, env, runnerTemp, baseRef, headSha });
  core.setOutput('pr_number', env.PR_NUMBER || '');
};

module.exports.sliceUtf8Bytes = sliceUtf8Bytes;
module.exports.loadRepoGuidance = loadRepoGuidance;
