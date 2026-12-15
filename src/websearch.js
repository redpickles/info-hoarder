// Server-side web search for chat turns — see docs/web-search-llm-api-component.md.
// The app never fetches the web itself: some OpenAI-compatible servers run server-side
// search tools and inject the results into the model's context. This module fingerprints
// the server family (two incompatible dialects exist), builds exactly one dialect's
// request fields plus the dated system note, memoizes servers that reject the knobs,
// and detects evidence that a search actually ran.

// The one byte the proxy rides into the reply text when a search verifiably ran.
// Model text can never contain it, so the client can strip it back out.
export const SEARCH_MARKER = '\u0001';

// Dialect probe cache, per (baseUrl, apiKey): a positive answer lives for the
// process lifetime, a negative one is re-asked after ~60 s — attaching MCP
// servers is a config edit plus a restart of the LLM server, never of this app.
const probeCache = new Map();
const NEGATIVE_TTL = 60_000;

// (baseUrl, model) pairs proven to bounce the search fields: later turns pay
// one POST instead of rediscovering it (keyed per model too — a server may
// refuse the knobs for one model but not another).
const searchRejected = new Set();

const pairKey = (conn) => `${conn.baseUrl} ${conn.model ?? ''}`;
const probeKey = (conn) => `${conn.baseUrl} ${conn.apiKey ?? ''}`;

/** True when this turn should actually carry the search fields. */
export function searchOn(conn, webSearch) {
  return webSearch === true && !searchRejected.has(pairKey(conn));
}

/** Memoize a pair that bounced every knob state. */
export function rejectSearch(conn) { searchRejected.add(pairKey(conn)); }

/** Fingerprint the server family: MCP-loop hosts answer GET {root}/mcp (at the
 *  server root — a trailing /v1 is stripped) with a `servers` array; no other
 *  OpenAI-compatible server answers that route. The reply also names the real
 *  tools, which the system note quotes. A timeout / 404 / refusal just means
 *  "not the MCP-loop host" — Dialect A continues untouched, never a failed turn. */
export async function probeDialect(conn) {
  const key = probeKey(conn);
  const hit = probeCache.get(key);
  if (hit && (hit.mcp || Date.now() - hit.at < NEGATIVE_TTL)) return hit;
  const root = String(conn.baseUrl).replace(/\/+$/, '').replace(/\/v1$/, '');
  const headers = { accept: 'application/json' };
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;
  let mcp = false;
  let toolNames = [];
  try {
    const res = await fetch(`${root}/mcp`, { headers, signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && Array.isArray(data.servers)) {
        mcp = true;
        toolNames = toolNamesOf(data.servers);
      }
    }
  } catch { /* unreachable / timeout / refusal: not the MCP-loop host */ }
  const result = { mcp, toolNames, at: Date.now() };
  probeCache.set(key, result);
  return result;
}

// `serverName__toolName` per tool: that host merges each MCP tool into the prompt
// under that name. Tolerant of string or object tool entries.
function toolNamesOf(servers) {
  const out = [];
  for (const s of servers) {
    if (!s || typeof s !== 'object') continue;
    const name = String(s.name || s.server || s.id || '').trim();
    if (!name) continue;
    for (const t of Array.isArray(s.tools) ? s.tools : []) {
      const tn = typeof t === 'string' ? t.trim() : String(t?.name || '').trim();
      if (tn) out.push(`${name}__${tn}`);
    }
  }
  return out;
}

/** The search fields for exactly one dialect — never both. Dialect A is the
 *  llama-server family (the switch Studio's own Chat tab enables; permission_mode
 *  "off" is required — tool confirmation 400s a streaming tool call). Dialect B is
 *  the MCP-loop host: one top-level flag runs its configured MCP servers. The
 *  older tools:[{type:"web_search"}] spelling is silently ignored — never send it. */
export function searchFields(mcp) {
  return mcp
    ? { strata_mcp: true }
    : { enable_tools: true, enabled_tools: ['web_search'], permission_mode: 'off' };
}

/** The dated system note (searched requests only — without it models insist they
 *  cannot browse even with the tools offered). Built once per turn: the wire note
 *  and the token estimate both read it. Quotes the probed tool names when known,
 *  because the served chat template can advertise dead tools beside the real ones. */
export function searchNote(toolNames) {
  const today = new Date().toISOString().slice(0, 10);
  let note = 'LIVE WEB SEARCH IS ENABLED for this conversation. Real search tools run on the server; when you call one, you get fresh web results in your next turn. Rules:\n'
    + `- Never say you cannot search or browse - you can, via these tools. Today is ${today}; anything at or before that date is NOT the future, so "latest"/"as of"/recent months need a search, never a refusal.\n`
    + '- For recent/current things (events, prices, dates, rankings, "latest", "as of", "still true"), call the search tool and answer from its results, naming the source and its date.\n'
    + '- For timeless background, answer from your own knowledge without searching.';
  if (toolNames.length) {
    note += `\n- Use ONLY these tool names, exactly as written: ${toolNames.map((n) => `\`${n}\``).join(', ')}. Any other name ("search", "google_search:search") is NOT a tool here; calling one ends your turn with nothing sent.`;
  }
  return note;
}

// The searched turn's opposite, for the toolless replay of a dead tool call.
export const TOOLLESS_NOTE = 'Answer in plain text only for this reply. You may NOT call any tool — no web search, no functions of any kind. If the answer is not something you know, say so.';

// Last resort when even the toolless replay came back empty: an honest line beats
// an empty bubble.
export const EMPTY_TURN_TEXT = 'The reply ended in a tool call, and this server does not run tools.';

/** Prompt-token jump — the search evidence both dialects share: the server
 *  injected scraped pages, so usage.prompt_tokens lands far above what was sent.
 *  Only checked when the winning request carried the search fields. */
export function tokenJump(usage, sentChars) {
  const pt = usage?.prompt_tokens;
  return typeof pt === 'number' && pt > (sentChars / 3.5) * 1.35 + 400;
}
