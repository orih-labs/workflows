'use strict';

// Shared GitHub file helpers for the review scripts. Every read goes through
// repos.getContent and decodes the base64 payload; a missing file is reported
// as an absent record instead of an error, so callers can branch on existence.

/**
 * Reads a repository file, tolerating an absent path.
 *
 * @returns {Promise<{exists: boolean, sha: (null|string), text: string}>}
 */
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

/**
 * Reads a repository file's text, or null when the path or ref has no file.
 * Missing files are the caller's expected branch (a finding whose anchor file
 * was deleted), so they are not warnings.
 */
async function readFileAt(github, { owner, repo, path, ref }) {
  if (!path || !ref) return null;
  try {
    const { data } = await github.rest.repos.getContent({ owner, repo, path, ref });
    if (Array.isArray(data) || !data || data.content == null) return null;
    return Buffer.from(data.content, 'base64').toString('utf8');
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

module.exports = { getRepoFile, readFileAt };
