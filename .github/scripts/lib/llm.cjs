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

function timeoutSeconds(env, maxTimeoutSeconds) {
  const parsed = Number(env.LLM_TIMEOUT || '300');
  const requested = Number.isFinite(parsed) && parsed > 0 ? parsed : 300;
  return Math.max(10, Math.min(requested, maxTimeoutSeconds));
}

async function callLlm({ env = process.env, systemPrompt, userPrompt, temperature = 0.2, maxTimeoutSeconds = 120, core }) {
  const llmUrl = String(env.LLM_URL || '').replace(/\/+$/, '');
  if (!llmUrl) throw new Error('LLM_URL is not set');
  if (!env.OPENCODE_AUTH_TOKEN) throw new Error('OPENCODE_AUTH_TOKEN is not set');

  const headers = {
    'Content-Type': 'application/json',
    ...parseExtraHeaders(env.LLM_EXTRA_HEADERS),
    Authorization: `Bearer ${env.OPENCODE_AUTH_TOKEN}`,
  };

  let extraBody = {};
  try {
    extraBody = JSON.parse(env.LLM_EXTRA_BODY || '{}');
    if (!extraBody || typeof extraBody !== 'object' || Array.isArray(extraBody)) extraBody = {};
  } catch (err) {
    if (core && core.warning) core.warning(`Ignoring invalid llm_extra_body: ${err.message}`);
  }

  const controller = new AbortController();
  const seconds = timeoutSeconds(env, maxTimeoutSeconds);
  const timer = setTimeout(() => controller.abort(), seconds * 1000);
  try {
    let resp;
    try {
      resp = await fetch(`${llmUrl}/chat/completions`, {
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
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`LLM request timed out after ${seconds}s`);
      }
      throw err;
    }
    if (!resp.ok) {
      const errorText = await resp.text();
      throw new Error(`LLM request failed (${resp.status}): ${errorText.slice(0, 300)}`);
    }
    const rawText = await resp.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch (err) {
      throw new Error(`LLM returned a non-JSON response (${resp.status}): ${rawText.slice(0, 200)}`);
    }
    return String(
      (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
    ).trim();
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseExtraHeaders, isOpenAiCompatible, timeoutSeconds, callLlm };
