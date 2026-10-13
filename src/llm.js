import { resolveProvider } from './config.js';

/** Minimal OpenAI-compatible chat client. Works with LM Studio, Unsloth Studio,
 *  the Unsloth cloud API, and anything else that speaks /v1/chat/completions. */
export async function chat(providerId, messages, opts = {}) {
  const p = typeof providerId === 'object' ? providerId : resolveProvider(providerId);
  if (!p.baseUrl) throw new Error(`Provider "${p.id}" has no baseUrl.`);
  const url = p.baseUrl.replace(/\/+$/, '') + '/chat/completions';

  const body = {
    messages,
    temperature: opts.temperature ?? 0.2,
    stream: false,
  };
  if (p.model) body.model = p.model;
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (p.jsonMode) body.response_format = { type: 'json_object' };

  const headers = { 'content-type': 'application/json' };
  if (p.apiKey) headers.authorization = `Bearer ${p.apiKey}`;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 180000),
    });
  } catch (e) {
    throw new Error(hint(e, p));
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    throw new Error(hintStatus(res.status, raw, p));
  }

  const data = await res.json().catch(() => null);
  const msg = data?.choices?.[0]?.message;
  let content = msg?.content ?? '';
  // Some local servers put the prose in a reasoning field and leave content empty.
  if (!content && typeof msg?.reasoning_content === 'string') content = msg.reasoning_content;
  if (!content) throw new Error(`Provider "${p.label || p.id}" returned an empty response.`);
  return { content, provider: p.id, model: data?.model || p.model || '' };
}

export async function listModels(providerId) {
  const p = resolveProvider(providerId);
  const headers = { accept: 'application/json' };
  if (p.apiKey) headers.authorization = `Bearer ${p.apiKey}`;
  let res;
  try {
    res = await fetch(p.baseUrl.replace(/\/+$/, '') + '/models', {
      headers,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new Error(hint(e, p));
  }
  if (!res.ok) throw new Error(hintStatus(res.status, await res.text().catch(() => ''), p));
  const data = await res.json().catch(() => null);
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
  return list.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
}

export async function ping(providerId) {
  const started = Date.now();
  const { content, model } = await chat(providerId, [
    { role: 'user', content: 'Reply with exactly: OK' },
  ], { temperature: 0, maxTokens: 16, timeoutMs: 45000 });
  return { ok: true, ms: Date.now() - started, model, sample: content.slice(0, 80) };
}

function hint(e, p) {
  const base = `${p.label || p.id} (${p.baseUrl})`;
  const msg = e?.cause?.code || e?.message || String(e);
  if (/UND_ERR_CONNECT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|Failed to fetch/i.test(msg)) {
    return `Cannot reach ${base}. Is the server running and the port right? In LM Studio: Developer → Start Server (default http://localhost:1234/v1). In Unsloth: load a model, then Settings → API for the port and key.`;
  }
  if (/timeout/i.test(msg)) return `Timed out talking to ${base}. The model may be loading, or the prompt is too big for its context window.`;
  return `Cannot reach ${base}: ${msg}`;
}

function hintStatus(status, raw, p) {
  const base = `${p.label || p.id} (${p.baseUrl})`;
  if (status === 401 || status === 403) {
    return `${base} rejected the API key (HTTP ${status}). Set the key in Settings, or export ${p.apiKeyEnv || 'an API key'} before starting the app.`;
  }
  if (status === 404) {
    return `${base} returned 404. The baseUrl probably needs /v1 on the end, and "model" must match an id from GET /v1/models.`;
  }
  if (status === 429) return `${base} is rate limited (HTTP 429).`;
  const detail = (raw || '').replace(/\s+/g, ' ').slice(0, 300);
  return `${base} returned HTTP ${status}${detail ? `: ${detail}` : ''}`;
}
