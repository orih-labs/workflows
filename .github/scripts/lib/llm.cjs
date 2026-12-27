function parseExtraHeaders(raw) {
  const result = {};
  for (const part of String(raw || '').split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    result[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return result;
}

function parseExtraBody(raw, core) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    if (core && core.warning) core.warning(`Ignoring invalid llm_extra_body: ${err.message}`);
    return {};
  }
}

function isOpenAiCompatible(env = process.env) {
  return String(env.LLM_PROTOCOL || 'openai').toLowerCase() === 'openai';
}

const MAX_TIMEOUT_SECONDS = 300;

function timeoutSeconds(env = process.env) {
  const parsed = Number(env.LLM_TIMEOUT || MAX_TIMEOUT_SECONDS);
  const requested = Number.isFinite(parsed) && parsed > 0 ? parsed : MAX_TIMEOUT_SECONDS;
  return Math.max(10, Math.min(requested, MAX_TIMEOUT_SECONDS));
}

async function requestCompletion({ url, headers, signal, seconds, payload }) {
  let resp;
  try {
    resp = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify(payload) });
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
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error(`LLM returned a non-JSON response (${resp.status}): ${rawText.slice(0, 200)}`);
  }
}

function completionContent(data) {
  return String((data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
}

// Same as replace(/\/+$/, '') without the S8786 quadratic scan.
function stripTrailingSlashes(url) {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}

async function callLlm({ env = process.env, systemPrompt, userPrompt, temperature = 0.2, core }) {
  const llmUrl = stripTrailingSlashes(String(env.LLM_URL || ''));
  if (!llmUrl) throw new Error('LLM_URL is not set');
  if (!env.OPENCODE_AUTH_TOKEN) throw new Error('OPENCODE_AUTH_TOKEN is not set');

  // LLM_EXTRA_HEADERS cannot replace the managed Authorization header: the token set above wins.
  const headers = {
    'Content-Type': 'application/json',
    ...parseExtraHeaders(env.LLM_EXTRA_HEADERS),
    Authorization: `Bearer ${env.OPENCODE_AUTH_TOKEN}`,
  };

  const controller = new AbortController();
  const seconds = timeoutSeconds(env);
  const timer = setTimeout(() => controller.abort(), seconds * 1000);
  try {
    const data = await requestCompletion({
      url: `${llmUrl}/chat/completions`,
      headers,
      signal: controller.signal,
      seconds,
      payload: {
        ...parseExtraBody(env.LLM_EXTRA_BODY, core),
        // Non-streaming only: requestCompletion parses a single JSON body, so LLM_EXTRA_BODY cannot enable SSE.
        stream: false,
        model: env.LLM_MODEL,
        temperature,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    });
    return completionContent(data);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseExtraHeaders, parseExtraBody, isOpenAiCompatible, timeoutSeconds, stripTrailingSlashes, callLlm };
