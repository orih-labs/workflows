function parseExtraHeaders(raw) {
  const result = {};
  for (const part of String(raw || '').split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    result[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return result;
}

function isOpenAiCompatible(env = process.env) {
  return String(env.LLM_PROTOCOL || 'openai').toLowerCase() === 'openai';
}

async function callLlm({ env = process.env, systemPrompt, userPrompt, temperature = 0.2, maxTimeoutSeconds = 120, core }) {
  const llmUrl = String(env.LLM_URL || '').replace(/\/+$/, '');
  if (!llmUrl) throw new Error('LLM_URL is not set');
  if (!env.OPENCODE_AUTH_TOKEN) throw new Error('OPENCODE_AUTH_TOKEN is not set');

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${env.OPENCODE_AUTH_TOKEN}`,
    ...parseExtraHeaders(env.LLM_EXTRA_HEADERS),
  };

  let extraBody = {};
  try {
    extraBody = JSON.parse(env.LLM_EXTRA_BODY || '{}');
    if (!extraBody || typeof extraBody !== 'object' || Array.isArray(extraBody)) extraBody = {};
  } catch (err) {
    if (core && core.warning) core.warning(`Ignoring invalid llm_extra_body: ${err.message}`);
  }

  const controller = new AbortController();
  const timeoutSeconds = Math.max(10, Math.min(Number(env.LLM_TIMEOUT || '300'), maxTimeoutSeconds));
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  try {
    const resp = await fetch(`${llmUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        ...extraBody,
        model: env.LLM_MODEL,
        temperature,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!resp.ok) {
      const errorText = await resp.text();
      throw new Error(`LLM request failed (${resp.status}): ${errorText.slice(0, 300)}`);
    }
    const data = await resp.json();
    return String(
      (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
    ).trim();
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseExtraHeaders, isOpenAiCompatible, callLlm };
