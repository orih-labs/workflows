const fs = require('fs');

async function exchangeOidc({ clientId, requestUrl, requestToken }) {
  if (!requestUrl || !requestToken) {
    throw new Error('ACTIONS_ID_TOKEN_REQUEST_URL/TOKEN are not available; ensure id-token: write is granted');
  }
  const separator = requestUrl.includes('?') ? '&' : '?';
  const oidcResp = await fetch(`${requestUrl}${separator}audience=https://opencode.ai/console`, {
    headers: { Authorization: `Bearer ${requestToken}`, Accept: 'application/json' },
  });
  if (!oidcResp.ok) {
    const text = await oidcResp.text();
    throw new Error(`Failed to request GitHub OIDC token (${oidcResp.status}): ${text.slice(0, 300)}`);
  }
  const oidc = await oidcResp.json();
  if (!oidc.value) {
    throw new Error('GitHub OIDC token response did not include a value');
  }

  const tokenResp = await fetch('https://opencode.ai/console/auth/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      client_id: clientId,
      subject_token: oidc.value,
    }),
  });
  if (!tokenResp.ok) {
    const text = await tokenResp.text();
    throw new Error(`Failed to exchange OIDC token for OpenCode access token (${tokenResp.status}): ${text.slice(0, 300)}`);
  }
  const data = await tokenResp.json();
  if (!data.access_token || data.access_token === 'null') {
    throw new Error('Failed to exchange OIDC token for OpenCode access token');
  }
  return data.access_token;
}

module.exports = async ({ core }) => {
  let token = process.env.SECRET_OPENCODE_API_KEY || '';
  const clientId = process.env.SECRET_OPENCODE_CLIENT_ID || '';
  if (!token && clientId) {
    token = await exchangeOidc({
      clientId,
      requestUrl: process.env.ACTIONS_ID_TOKEN_REQUEST_URL,
      requestToken: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
    });
  }
  if (!token) {
    throw new Error('Neither OPENCODE_API_KEY nor OPENCODE_CLIENT_ID is set');
  }

  core.setSecret(token);
  fs.appendFileSync(process.env.GITHUB_ENV, `OPENCODE_AUTH_TOKEN=${token}\n`);

  const llmUrl = process.env.INPUT_LLM_URL || '';
  let extraHeaders = '';
  if (
    llmUrl.includes('opencode.ai/inference/go/') ||
    llmUrl.includes('opencode.ai/zen/go/')
  ) {
    const suffix = process.env.PR_NUMBER || process.env.GITHUB_RUN_ID || 'run';
    const repoId = process.env.REPO_ID || 'repository';
    extraHeaders = `x-opencode-session=ses_${repoId}_${suffix}`;
  }
  core.setOutput('extra_headers', extraHeaders);
};
