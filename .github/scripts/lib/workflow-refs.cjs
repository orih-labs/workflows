// Discovery of the org reusable workflows referenced by a PR, so the review
// prompt can see the exact workflow definitions the caller pinned.

const WORKFLOW_FILE_RE = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;
const LOCAL_USE_RE = /uses:\s*\.\/(\.github\/workflows\/[A-Za-z0-9._/-]+\.ya?ml)/;
const MAX_WORKFLOW_BYTES = 32000;
const MAX_WORKFLOWS = 4;
const MAX_WORKFLOW_FILES = 10;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contentsUrl(owner, repo, filePath, ref) {
  const encoded = String(filePath).split('/').map(encodeURIComponent).join('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}`;
  return ref ? `${base}?ref=${encodeURIComponent(ref)}` : base;
}

function pinnedRefsRegex(owner) {
  return new RegExp(
    `uses:\\s*${escapeRegExp(owner)}/([A-Za-z0-9._-]+)/(\\.github/workflows/[A-Za-z0-9._/-]+\\.ya?ml)@([A-Za-z0-9._-]+)`,
    'g',
  );
}

async function readWorkflowText({ owner, repo, filename, headSha, headersRaw, fetchFn = fetch }) {
  if (!headSha) return '';
  try {
    const resp = await fetchFn(contentsUrl(owner, repo, filename, headSha), { headers: headersRaw });
    return resp.ok ? await resp.text() : '';
  } catch {
    // Best-effort discovery: one transient fetch failure must not fail the review context step.
    return '';
  }
}

async function collectWorkflowRefs({ owner, repo, files, headSha, headersRaw, fetchFn }) {
  const refs = new Map();
  const workflowFiles = (files || [])
    .filter((file) => file.status !== 'removed' && WORKFLOW_FILE_RE.test(file.filename))
    .slice(0, MAX_WORKFLOW_FILES);
  for (const workflow of workflowFiles) {
    const text = await readWorkflowText({ owner, repo, filename: workflow.filename, headSha, headersRaw, fetchFn });
    const re = pinnedRefsRegex(owner);
    let match;
    while ((match = re.exec(text)) !== null) {
      refs.set(`${match[1]}/${match[2]}@${match[3]}`, { r: match[1], p: match[2], s: match[3] });
    }
  }
  return Array.from(refs.values());
}

async function fetchWorkflowBody({ owner, ref, headersRaw, fetchFn }) {
  try {
    const resp = await fetchFn(contentsUrl(owner, ref.r, ref.p, ref.s), { headers: headersRaw });
    if (!resp.ok) return '';
    return await resp.text();
  } catch {
    // Best-effort: one failed workflow fetch or body read skips only that workflow.
    return '';
  }
}

function enqueueLocalUses(body, ref, queue) {
  const localRe = new RegExp(LOCAL_USE_RE.source, 'g');
  let localMatch;
  while ((localMatch = localRe.exec(body)) !== null) {
    queue.push({ r: ref.r, p: localMatch[1], s: ref.s });
  }
}

async function loadWorkflowChunks({ owner, refs, headersRaw, fetchFn = fetch, maxBytes = MAX_WORKFLOW_BYTES, maxWorkflows = MAX_WORKFLOWS }) {
  const chunks = [];
  const visited = new Set();
  const queue = Array.from(refs);
  let totalBytes = 0;
  while (queue.length > 0 && visited.size < maxWorkflows && totalBytes < maxBytes) {
    const item = queue.shift();
    const key = `${item.r}/${item.p}@${item.s}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const body = await fetchWorkflowBody({ owner, ref: item, headersRaw, fetchFn });
    const slice = body.slice(0, maxBytes - totalBytes);
    if (!slice) continue;
    chunks.push(`### Referenced reusable workflow: ${owner}/${key}\n\`\`\`yaml\n${slice}\n\`\`\``);
    totalBytes += slice.length;
    enqueueLocalUses(body, item, queue);
  }
  return { chunks, totalBytes };
}

module.exports = { contentsUrl, collectWorkflowRefs, loadWorkflowChunks };
