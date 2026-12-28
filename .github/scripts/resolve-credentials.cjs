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

async function resolveToken(env) {
  const apiKey = env.SECRET_OPENCODE_API_KEY || '';
  const clientId = env.SECRET_OPENCODE_CLIENT_ID || '';
  if (apiKey) return apiKey;
  if (!clientId) throw new Error('Neither OPENCODE_API_KEY nor OPENCODE_CLIENT_ID is set');
  return exchangeOidc({
    clientId,
    requestUrl: env.ACTIONS_ID_TOKEN_REQUEST_URL,
    requestToken: env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  });
}

function sessionHeaders(env) {
  const llmUrl = env.INPUT_LLM_URL || '';
  if (!llmUrl.includes('opencode.ai/inference/go/') && !llmUrl.includes('opencode.ai/zen/go/')) return '';
  const suffix = env.PR_NUMBER || env.GITHUB_RUN_ID || 'run';
  const repoId = env.REPO_ID || 'repository';
  return `x-opencode-session=ses_${repoId}_${suffix}`;
}

module.exports = async ({ core }) => {
  const env = process.env;
  const token = await resolveToken(env);
  core.setSecret(token);
  fs.appendFileSync(env.GITHUB_ENV, `OPENCODE_AUTH_TOKEN=${token}\n`);
  core.setOutput('extra_headers', sessionHeaders(env));
};
