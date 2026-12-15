import { loadConfig } from './config.js';

/** Minimal OpenAI-compatible chat client. Works with LM Studio, Unsloth Studio,
 *  the Unsloth cloud API, and anything else that speaks /v1/chat/completions.
 *  `conn` is the active connection from the Settings panel (llm-connection-manager):
 *  { name, baseUrl, apiKey, model }. */
export async function chat(conn, messages, opts = {}) {
  const url = chatUrl(conn);
  const body = chatBody(conn, messages, opts, false);

  const headers = { 'content-type': 'application/json' };
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;

  let res;
  const t0 = Date.now();
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 180000),
    });
  } catch (e) {
    throw new Error(hint(e, conn));
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    throw new Error(hintStatus(res.status, raw, conn));
  }

  const data = await res.json().catch(() => null);
  const msg = data?.choices?.[0]?.message;
  const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content
    : typeof msg?.reasoning === 'string' ? msg.reasoning : '';
  let content = msg?.content ?? '';
  // Some local servers put the prose in a reasoning field and leave content empty.
  if (!content && reasoning) content = reasoning;
  if (!content) throw new Error(`Connection "${conn.name || conn.baseUrl}" returned an empty response.`);
  const usage = data?.usage ?? null;
  // Console monitor line: every LLM call prints its budget and reasoning size, so
  // moving the slider and re-filing a note shows the numbers change in the server window.
  console.log(`[llm] ${conn.name || conn.baseUrl} budget=${body.reasoning_budget} completion=${usage?.completion_tokens ?? '?'} reasoning_chars=${reasoning.length} ${Date.now() - t0}ms`);
  return { content, model: data?.model || conn.model || '', usage, reasoning_chars: reasoning.length, ms: Date.now() - t0 };
}

/** Streaming variant: asks for SSE deltas and forwards content chunks through
 *  `onDelta(text)` as they arrive, so callers can render the reply line by line.
 *  Returns the same shape as `chat()`. If a server ignores the stream flag and
 *  answers with plain JSON, `onDelta` is called once with the whole text. */
export async function chatStream(conn, messages, opts = {}, onDelta = () => {}) {
  const url = chatUrl(conn);
  const body = chatBody(conn, messages, opts, true);
  // An external signal (the chat panel's Stop button) composes with the overall
  // timeout: either ending aborts the upstream generation, not just our read.
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 180000);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;

  const headers = { 'content-type': 'application/json' };
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;

  let res;
  const t0 = Date.now();
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    throw new Error(hint(e, conn));
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    throw new Error(hintStatus(res.status, raw, conn));
  }

  if (!(res.headers.get('content-type') || '').includes('text/event-stream')) {
    // Server ignored the stream flag: one JSON answer, no deltas until now.
    const data = await res.json().catch(() => null);
    const msg = data?.choices?.[0]?.message;
    const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content
      : typeof msg?.reasoning === 'string' ? msg.reasoning : '';
    let content = msg?.content ?? '';
    if (!content && reasoning) content = reasoning;
    if (!content) throw new Error(`Connection "${conn.name || conn.baseUrl}" returned an empty response.`);
    onDelta(content);
    const usage = data?.usage ?? null;
    console.log(`[llm] ${conn.name || conn.baseUrl} budget=${body.reasoning_budget} completion=${usage?.completion_tokens ?? '?'} reasoning_chars=${reasoning.length} ${Date.now() - t0}ms`);
    return { content, model: data?.model || conn.model || '', usage, reasoning_chars: reasoning.length, ms: Date.now() - t0 };
  }

  let content = '';
  let reasoning = '';
  let model = conn.model || '';
  let usage = null;
  let buf = '';
  const decoder = new TextDecoder();
  try {
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue; // skip comments and blank lines
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        let ev;
        try { ev = JSON.parse(payload); } catch { continue; }
        if (ev.model) model = ev.model;
        if (ev.usage) usage = ev.usage; // final chunk, when the server honors stream_options
        const delta = ev.choices?.[0]?.delta;
        if (!delta) continue;
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content;
          onDelta(delta.content);
        }
        // Reasoning tokens arrive first when thinking is on; keep them for the
        // empty-content fallback below (mirrors chat()) but never show them.
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
        else if (typeof delta.reasoning === 'string') reasoning += delta.reasoning;
      }
    }
  } catch (e) {
    // Stop button: keep whatever arrived so far; an empty partial still throws below.
    if (!opts.signal?.aborted) throw e;
  }

  if (!content && reasoning) { content = reasoning; onDelta(reasoning); }
  if (!content) {
    throw new Error(opts.signal?.aborted
      ? 'Stopped before any text arrived.'
      : `Connection "${conn.name || conn.baseUrl}" returned an empty response.`);
  }
  console.log(`[llm] ${conn.name || conn.baseUrl} budget=${body.reasoning_budget} completion=${usage?.completion_tokens ?? '?'} reasoning_chars=${reasoning.length} stopped=${!!opts.signal?.aborted} ${Date.now() - t0}ms`);
  return { content, model: model || conn.model || '', usage, reasoning_chars: reasoning.length, ms: Date.now() - t0, stopped: !!opts.signal?.aborted };
}

function chatUrl(conn) {
  if (!conn || !conn.baseUrl) {
    throw new Error('No LLM connection configured. Open Settings → LLM connection and add one.');
  }
  return conn.baseUrl.replace(/\/+$/, '') + '/chat/completions';
}

function chatBody(conn, messages, opts, stream) {
  const body = {
    messages,
    temperature: opts.temperature ?? 0.2,
    stream,
  };
  if (conn.model) body.model = conn.model;
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (stream) body.stream_options = { include_usage: true };

  // "Reasoning budget" slider in Settings: 0..4096 tokens, steps of 256, 0 = disabled.
  // reasoning_budget is the forward-looking spec knob: always sent (0 included = explicit
  // "skip thinking"), at root and inside extra_body to mirror the OpenAI SDK, which unwraps
  // extra_body to root for when this client migrates to it. Empirical 2026-10-18 verdict
  // against FrogNano-4B on Unsloth Studio: it IGNORES reasoning_budget (and thinking_budget
  // sizes, and reasoning_effort low/high — identical 10,932 reasoning chars for all of them),
  // but honors enable_thinking as a hard on/off switch (false -> zero reasoning, ~3x faster).
  // So the slider additionally drives the knob that works today: 0 = enable_thinking false,
  // 256..4096 = thinking on plus thinking_budget for templates that support a cap. Servers
  // that don't know a field ignore it, same as every OpenAI-compatible server does.
  const budget = opts.reasoningBudget ?? loadConfig().reasoningBudget ?? 0;
  body.reasoning_budget = budget;
  body.enable_thinking = budget > 0;
  if (budget > 0) body.thinking_budget = budget;
  body.extra_body = { reasoning_budget: budget, enable_thinking: budget > 0, ...(budget > 0 ? { thinking_budget: budget } : {}) };

  return body;
}

// Model-list URL rule, identical to the llm-connection-manager plugin: a base
// URL may end in /v1 already; trailing slashes are stripped first.
function modelsUrl(baseUrl) {
  const base = baseUrl.trim().replace(/\/+$/, '');
  return base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
}

// Lenient model-id extraction — the same shapes the plugin accepts: OpenAI's
// {data:[{id}]}, Ollama's {models:[{name}]}, {models:["id"]}, bare arrays of
// strings or objects. A reachable server that silently yields an empty list is
// the "connected but no model id" trap, so be generous about the shape.
function extractModels(data) {
  let entries = [];
  if (Array.isArray(data)) entries = data;
  else if (data && typeof data === 'object') {
    if (Array.isArray(data.data)) entries = data.data;
    else if (Array.isArray(data.models)) entries = data.models;
  }
  const ids = [];
  for (const entry of entries) {
    if (typeof entry === 'string') { if (entry) ids.push(entry); }
    else if (entry && typeof entry === 'object') {
      if (typeof entry.id === 'string' && entry.id) ids.push(entry.id);
      else if (typeof entry.name === 'string' && entry.name) ids.push(entry.name);
    }
  }
  return [...new Set(ids)].sort();
}

/** List the models a server offers, for the Settings panel's proxy route.
 *  Returns `{ models, loaded }`: `loaded` is the id of the server's currently
 *  loaded model (Unsloth marks entries `loaded: true`), or null when none /
 *  unknown — the plugin uses it to auto-pick the loaded model on switch/test. */
export async function listModels(baseUrl, apiKey = '') {
  const base = String(baseUrl || '').trim();
  if (!base) throw new Error('Missing base URL.');
  const headers = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  let res;
  try {
    res = await fetch(modelsUrl(base), { headers, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new Error(hint(e, { baseUrl: base }));
  }
  if (!res.ok) throw new Error(hintStatus(res.status, await res.text().catch(() => ''), { baseUrl: base }));
  const data = await res.json().catch(() => null);
  return { models: extractModels(data), loaded: extractLoadedModel(data) };
}

// The loaded model's id, from whatever shape the server answered with: a
// top-level `loaded` id, an entry with `loaded: true`, or `status.value ===
// "loaded"` (Unsloth's shapes). Null when nothing is loaded or not reported.
function extractLoadedModel(data) {
  if (data && typeof data === 'object' && typeof data.loaded === 'string') return data.loaded;
  let entries = [];
  if (Array.isArray(data)) entries = data;
  else if (data && typeof data === 'object') {
    if (Array.isArray(data.data)) entries = data.data;
    else if (Array.isArray(data.models)) entries = data.models;
  }
  for (const entry of entries) {
    if (entry && typeof entry === 'object') {
      if (entry.loaded === true) return entry.id || null;
      if (entry.status && entry.status.value === 'loaded') return entry.id || null;
    }
  }
  return null;
}

function hint(e, p) {
  const base = `${p.name || p.baseUrl} (${p.baseUrl})`;
  const msg = e?.cause?.code || e?.message || String(e);
  if (/UND_ERR_CONNECT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|Failed to fetch/i.test(msg)) {
    return `Cannot reach ${base}. Is the server running and the port right? In LM Studio: Developer → Start Server (default http://localhost:1234/v1). In Unsloth: load a model, then Settings → API for the port and key.`;
  }
  if (/timeout/i.test(msg)) return `Timed out talking to ${base}. The model may be loading, or the prompt is too big for its context window.`;
  return `Cannot reach ${base}: ${msg}`;
}

function hintStatus(status, raw, p) {
  const base = `${p.name || p.baseUrl} (${p.baseUrl})`;
  if (status === 401 || status === 403) {
    return `${base} rejected the API key (HTTP ${status}). Set the key in Settings.`;
  }
  if (status === 404) {
    return `${base} returned 404. The baseUrl probably needs /v1 on the end, and "model" must match an id from GET /v1/models.`;
  }
  if (status === 429) return `${base} is rate limited (HTTP 429).`;
  const detail = (raw || '').replace(/\s+/g, ' ').slice(0, 300);
  return `${base} returned HTTP ${status}${detail ? `: ${detail}` : ''}`;
}
