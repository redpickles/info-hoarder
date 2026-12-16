import { createNote, updateNote, setTags, findByHash, bumpSeen, getNote, tagsFor } from './db.js';
import { chat } from './llm.js';
import { fetchPage } from './fetchpage.js';
import { promptForNote, promptForUrl, promptForRetag, promptForTags, promptForDiscussion } from './prompts.js';
import { detectUrls, urlKey, hostOf, titleFromUrl, dedupeTags, truncate, normalizeTag, wordCount, extractJson, textHash, condense } from './util.js';
import { loadConfig, activeConnection } from './config.js';

const queue = [];
let running = 0;

export function queueStats() {
  return { queued: queue.length, running };
}

export function capture({ input, hint, sourceUrl } = {}) {
  const text = String(input ?? '').trim();
  const source = normalizeSource(sourceUrl);
  if (!text && !source) throw new Error('Nothing to save — add text or a source URL.');

  const cfg = loadConfig();
  const urls = detectUrls(text);
  const prose = text.replace(/\bhttps?:\/\/[^\s<>"'()\[\]]+|\bwww\.[^\s<>"'()\[\]]+/gi, '').trim();

  const created = [];
  const deduped = [];

  if (!text && source) {
    // Source URL only: the same as pasting a bare link — save and read the page.
    const key = urlKey(source);
    const existing = findByHash(key);
    if (existing) {
      bumpSeen(existing.id);
      deduped.push(getNote(existing.id));
    } else {
      const id = createNote({
        kind: 'url',
        body: condense(source, cfg.maxBodyChars ?? 4096),
        raw_input: condense(source, cfg.maxBodyChars ?? 4096),
        source_url: source,
        source_host: hostOf(source),
        content_hash: key,
      });
      created.push(id);
    }
  } else if (urls.length && prose.length < 40) {
    // A paste that is basically just links: one note per link.
    const seen = new Set();
    for (const url of urls.slice(0, 6)) {
      const key = urlKey(url);
      if (seen.has(key)) continue;
      seen.add(key);
      const existing = findByHash(key);
      if (existing) {
        bumpSeen(existing.id);
        deduped.push(getNote(existing.id));
        continue;
      }
      const id = createNote({
        kind: 'url',
        body: condense(text.length > 40 ? text : url, cfg.maxBodyChars ?? 4096),
        raw_input: condense(text, cfg.maxBodyChars ?? 4096),
        source_url: url,
        source_host: hostOf(url),
        content_hash: key,
      });
      created.push(id);
    }
  } else {
    // Text (with links inside it, or not). One note, links stay attached in the body.
    // The SOURCE is whatever the Source URL box declared, if anything.
    const key = textHash(text);
    const existing = findByHash(key);
    if (existing) {
      bumpSeen(existing.id);
      deduped.push(getNote(existing.id));
      return { ids: [], deduped, queued: 0 };
    }
    const id = createNote({
      kind: 'note',
      body: condense(text, cfg.maxBodyChars ?? 4096),
      raw_input: condense(text, cfg.maxBodyChars ?? 4096),
      full_text: text, // the complete paste, uncapped — what chat reads
      source_url: source,
      source_host: source ? hostOf(source) : '',
      content_hash: key,
      note: hint || '',
    });
    created.push(id);
  }

  for (const id of created) enqueue(id);
  return { ids: created, deduped, queued: created.length };
}

// Accept the Source URL box's content: optional scheme ("example.com" -> https://),
// trailing punctuation trimmed by detectUrls. Anything unparseable is rejected.
function normalizeSource(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/\s/.test(s)) throw new Error('Source URL cannot contain spaces.');
  const candidate = /^https?:\/\//i.test(s) ? s : 'https://' + s.replace(/^\/+/, '');
  const url = detectUrls(candidate)[0];
  if (!url || !hostOf(url)) throw new Error('Source URL does not look like a link.');
  return url;
}

export function enqueue(id) {
  queue.push(Number(id));
  pump();
}

export function reprocess(id) {
  const note = getNote(id);
  if (!note) throw new Error('No such note.');
  // A retry runs against whatever connection is active in Settings right now.
  updateNote(id, { status: 'processing', error: null });
  queue.push(Number(id));
  pump();
  return { id: Number(id) };
}

function pump() {
  const cfg = loadConfig();
  const max = Math.max(1, Math.min(Number(cfg.maxParallel) || 1, 4));
  while (running < max && queue.length) {
    const id = queue.shift();
    running++;
    run(id)
      .catch((e) => {
        // The paste is already stored; mark it so the UI can offer "Re-file with LLM".
        console.error(`[capture #${id}]`, e.message);
        try {
          const n = getNote(id);
          const patch = { status: 'failed', error: e.message };
          if (n && !n.title) {
            const seed = n.kind === 'url' && n.source_url ? titleFromUrl(n.source_url) : n.body;
            patch.title = truncate(firstLine(seed), 90) || 'Saved paste';
          }
          updateNote(id, patch);
        } catch { /* ignore */ }
      })
      .finally(() => { running--; pump(); });
  }
}

async function run(id) {
  const cfg = loadConfig();
  let note = getNote(id);
  if (!note) return;

  // The active connection from Settings files every note — including retries,
  // so fixing the connection in Settings is enough to unstick a failed note.
  const conn = activeConnection();
  if (!conn || !conn.baseUrl) {
    throw new Error('No LLM connection configured. Open Settings → LLM connection, add one, then Re-file.');
  }
  let page = null;

  if (note.kind === 'url' && note.source_url) {
    try {
      page = await fetchPage(note.source_url, cfg.maxContentChars);
      updateNote(id, {
        source_url: page.url || note.source_url,
        source_host: hostOf(page.url || note.source_url),
        source_title: page.title || '',
        site_name: page.siteName || '',
        body: page.text && page.text.length > wordCount(note.body) * 4 ? condense(page.text, cfg.maxBodyChars ?? 4096) : note.body,
        full_text: page.text || note.body, // whole fetched page (already capped at maxContentChars) for chat
        note: page.note || '',
        content_hash: canonicalHashFor(note, page),
      });
      note = getNote(id);
    } catch (e) {
      // The link is still worth keeping even if we cannot read the page.
      updateNote(id, {
        status: 'ready',
        title: note.source_title || titleFromUrl(note.source_url),
        category: 'reference',
        summary: `Saved link. ${e.message}`,
        key_points: [],
        error: e.message,
      });
      setTags(id, [...deriveTagsFromUrl(note.source_url), ...tagsFor(id)]);
      return;
    }
  }

  const buildPrompt = (maxChars) =>
    note.kind === 'url' && page?.text
      ? promptForUrl(note.source_url, { ...page, text: page.text.slice(0, maxChars) })
      : (note.status === 'ready' && note.title ? promptForRetag(note) : promptForNote(note.body.slice(0, maxChars)));

  let prompt = buildPrompt(cfg.maxContentChars);
  let { content, model } = await chat(conn, [
    { role: 'system', content: prompt.system },
    { role: 'user', content: prompt.user },
  ], {
    temperature: cfg.temperature ?? 0.2,
    maxTokens: 4000,
    timeoutMs: 240000,
  });

  let parsed = parseLlmJson(content);
  // Thinking models can spend the whole token budget rambling before the JSON appears.
  // If nothing usable came back, retry once with half the text: shorter input, shorter rambling.
  if (!hasFilingFields(parsed) && prompt.user.length > 4000) {
    console.error(`[capture #${id}] LLM answer had no usable JSON; retrying with half the text`);
    prompt = buildPrompt(Math.max(2000, Math.floor(cfg.maxContentChars / 2)));
    const retry = await chat(conn, [
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user },
    ], {
      temperature: cfg.temperature ?? 0.2,
      maxTokens: 4000,
      timeoutMs: 240000,
    });
    content = retry.content;
    model = retry.model;
    parsed = parseLlmJson(content);
  }
  const fallbackTitle = page?.title || note.source_title || titleFromUrl(note.source_url) || firstLine(note.body);

  const title = cleanTitle(parsed.title) || fallbackTitle || 'Untitled';
  const summary = String(parsed.summary || '').trim() || fallbackSummary(note, page);
  const category = normalizeTag(parsed.category) || 'reference';
  const keyPoints = (Array.isArray(parsed.key_points) ? parsed.key_points : [])
    .map((k) => String(k).replace(/^[-*•]\s*/, '').trim()).filter(Boolean).slice(0, cfg.maxKeyPoints ?? 10).map((k) => truncate(k, 200));

  // Retry on the LLM giving no tags, not on the merged list being empty: a
  // re-file already has a category that would mask the missing tags.
  let llmTags = dedupeTags(Array.isArray(parsed.tags) ? parsed.tags : [], cfg.maxTags ?? 16);
  if (!llmTags.length) {
    console.error(`[capture #${id}] LLM returned no tags; retrying with a tags-only prompt`);
    const rp = promptForTags({ ...note, title, category, summary });
    try {
      const retry = await chat(conn, [
        { role: 'system', content: rp.system },
        { role: 'user', content: rp.user },
      ], {
        temperature: cfg.temperature ?? 0.2,
        maxTokens: 4000,
        timeoutMs: 240000,
      });
      const reparsed = parseLlmJson(retry.content);
      llmTags = dedupeTags(Array.isArray(reparsed.tags) ? reparsed.tags : [], cfg.maxTags ?? 16);
    } catch { /* the filing already succeeded; keep it even if the retag retry fails */ }
  }

  const tags = dedupeTags([
    ...llmTags,
    ...(note.kind === 'url' ? deriveTagsFromUrl(note.source_url) : []),
    page?.siteName ? [normalizeTag(page.siteName)] : [],
    category ? [category] : [],
  ], cfg.maxTags ?? 16);

  updateNote(id, {
    title,
    summary,
    category,
    key_points: keyPoints,
    provider: conn.name || conn.baseUrl,
    model,
    error: null,
    word_count: wordCount(note.body),
  });
  setTags(id, tags);

  // Discussion analysis: a focused second pass over the full text, looking for
  // multi-user conversations, debates or comment threads. The note stays
  // 'processing' until this pass finishes, so the UI can show an animated
  // "Analyzing…" in the Discussion tab; a failure here never breaks the note —
  // it goes ready and the tab simply has nothing to show.
  let disc = null;
  try {
    disc = await analyzeDiscussion(note.full_text || note.body);
  } catch (e) {
    console.error(`[capture #${id}] discussion analysis failed:`, e.message);
  }
  updateNote(id, disc ? { status: 'ready', discussion_points: disc } : { status: 'ready' });
}

// Focused discussion-extraction pass. Returns {present, themes, consensus} or null
// when there is no connection to run it with. Low temperature keeps the quotes verbatim.
async function analyzeDiscussion(text) {
  const conn = activeConnection();
  if (!conn || !conn.baseUrl) return null;
  const p = promptForDiscussion(String(text || '').slice(0, 12000));
  const { content } = await chat(conn, [
    { role: 'system', content: p.system },
    { role: 'user', content: p.user },
  ], { temperature: 0.1, maxTokens: 3000, timeoutMs: 180000 });
  return normalizeDiscussion(parseLlmJson(content));
}

// Coerce the model's answer into the exact shape the UI renders. A sloppy reply
// still displays; present=false collapses to the empty shape.
function normalizeDiscussion(parsed) {
  if (!parsed || parsed.present !== true) return { present: false, themes: [], consensus: '' };
  const themes = (Array.isArray(parsed.themes) ? parsed.themes : [])
    .map((t) => ({
      theme: String(t?.theme ?? '').trim(),
      quotes: (Array.isArray(t?.quotes) ? t.quotes : []).map((q) => String(q).trim()).filter(Boolean),
    }))
    .filter((t) => t.theme || t.quotes.length);
  return { present: true, themes, consensus: String(parsed.consensus ?? '').trim() };
}

function parseLlmJson(content) {
  const parsed = extractJson(content);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

/** Did the model actually file anything, or just ramble (thinking models before the JSON)? */
function hasFilingFields(parsed) {
  return Boolean(
    (parsed.title && String(parsed.title).trim()) ||
    (parsed.summary && String(parsed.summary).trim()) ||
    (Array.isArray(parsed.tags) && parsed.tags.length),
  );
}

/** When the LLM gives no summary, use the page's own title + description, not raw page chrome. */
function fallbackSummary(note, page) {
  if (page) {
    const t = String(page.title || note.source_title || '').trim();
    const d = String(page.description || '').trim();
    const parts = [];
    if (t) parts.push(t);
    if (d && !t.includes(d) && !d.includes(t)) parts.push(d);
    if (parts.length) return truncate(parts.join(' — '), 600);
  }
  return truncate(note.body.replace(/\s+/g, ' '), 320);
}

function cleanTitle(t) {
  let s = String(t ?? '').trim().replace(/^["'“”]+|["'“”]+$/g, '');
  s = s.replace(/^(title|note|summary)\s*[:\-]\s*/i, '');
  return truncate(s, 120);
}

function firstLine(text) {
  const line = String(text).split('\n').map((l) => l.trim()).find(Boolean) || '';
  return truncate(line, 90) || 'Untitled';
}

function deriveTagsFromUrl(url) {
  const out = [];
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    out.push(host.split('.')[0]);
    const parts = u.pathname.split('/').filter(Boolean).map((p) => normalizeTag(decodeURIComponent(p)));
    out.push(...parts.slice(0, 2));
    if (host.includes('github.com')) out.push('github', 'code');
    if (host.includes('youtube.com')) out.push('video', 'youtube');
    if (host.includes('arxiv.org')) out.push('paper', 'research');
    if (/reddit\.com$/.test(host)) out.push('forum', 'reddit');
    if (/news|blog|press/.test(host)) out.push('news');
  } catch { /* ignore */ }
  return out.filter(Boolean);
}

// Keep the dedupe key sane after a redirect: a bare-link note adopts the canonical
// URL's key, a text note keeps its own text key, and nobody steals an existing key.
function canonicalHashFor(note, page) {
  const cur = note.content_hash;
  if (!cur || String(cur).startsWith('text:')) return cur;
  const key = page.canonical ? urlKey(page.canonical) : null;
  if (!key || key === cur) return cur;
  return findByHash(key) ? cur : key;
}

export { deriveTagsFromUrl };
