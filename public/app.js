// Info Hoarder UI. Vanilla JS, no build step.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// localStorage namespace for the llm-connection-manager plugin (keeps its
// profiles separate from other apps sharing this browser).
const LCM_PREFIX = 'infohoarder';

// Web search toggle: global boolean, persisted as "1"/"0" (absent = default off).
const WEBSEARCH_KEY = 'infohoarder.webSearch';

// Font size: browser-only text scale (--fs, consumed by calc() in style.css),
// persisted (absent/invalid = 100%). A user preference like the web-search
// toggle, so it never touches server config. Only font sizes scale — spacing
// and controls stay as designed. Plugin inputs inside its shadow root keep
// their own sizes (plugins/ is read-only).
const FONT_KEY = 'infohoarder.fontScale';
const FONT_DEFAULT = 1;
const FONT_MIN = 0.8, FONT_MAX = 1.5;
function loadFontScale() {
  const v = Number(localStorage.getItem(FONT_KEY));
  return v >= FONT_MIN && v <= FONT_MAX ? v : FONT_DEFAULT;
}
function applyFontScale() {
  document.documentElement.style.setProperty('--fs', String(state.fontScale));
}
// The proxy's evidence byte for "a web search verifiably ran": rides the reply
// text stream, is stripped from the render, and lights the chip. Model text can
// never contain it.
const SEARCH_MARKER = '\u0001';

const state = {
  q: '', tags: [], cats: [], kinds: [], sort: 'relevance',
  items: [], total: 0, limit: 60,
  llm: null, pluginReady: false, settings: {},
  tagCloud: [], catsList: [], stats: {},
  openId: null, lastPending: '', tab: 'summary',
  chatNoteId: null, chatBusy: false, chatAbort: null,
  webSearch: localStorage.getItem(WEBSEARCH_KEY) === '1',
  fontScale: loadFontScale(),
  filedAt: {}, wasPending: null,
};

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg, bad = false, ms = 3200) {
  const el = $('#toast');
  el.innerHTML = msg;
  el.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function timeAgo(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 8) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// ---------------------------------------------------------------- capture

async function save() {
  const box = $('#input');
  const srcBox = $('#source-url');
  const input = box.value.trim();
  const sourceUrl = srcBox.value.trim();
  if (!input && !sourceUrl) { box.focus(); return; }
  const btn = $('#btn-save');
  btn.disabled = true;
  try {
    const out = await api('/api/capture', { method: 'POST', body: JSON.stringify({ input, sourceUrl }) });
    box.value = '';
    box.style.height = '';
    srcBox.value = '';
    const n = out.ids?.length || 0;
    const dup = out.deduped?.length || 0;
    if (n && dup) toast(`Saved ${n} new, ${dup} already in the vault.`);
    else if (n) toast(out.queued ? `Saved ${n}. Filing with ${esc(state.llm?.name || 'the LLM')}…` : `Saved ${n}.`);
    else if (dup) {
      const d = out.deduped[0];
      toast(`Already saved${d.saved_count > 1 ? ` (${d.saved_count}×)` : ''}: <b>${esc(d.title || d.source_url)}</b> · <a href="#${d.id}" data-open="${d.id}">open</a>`, false, 6000);
    }
    pollQueue(true);
    loadList();
  } catch (e) {
    toast(esc(e.message), true, 8000);
  } finally {
    btn.disabled = false;
    box.focus();
  }
}

async function pasteClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) return toast('Clipboard is empty.', true);
    const box = $('#input');
    box.value = box.value ? box.value + (box.value.endsWith('\n') ? '' : '\n') + text : text;
    box.focus();
    markUrl();
  } catch {
    toast('Clipboard access needs the page served over http://localhost and a click on the button.', true);
  }
}

function markUrl() {
  const v = $('#input').value;
  $('#input').classList.toggle('has-url', /https?:\/\/|www\./i.test(v));
}

// ---------------------------------------------------------------- list

function listQuery() {
  const p = new URLSearchParams();
  if (state.q) p.set('q', state.q);
  state.tags.forEach((t) => p.append('tag', t));
  state.cats.forEach((c) => p.append('category', c));
  state.kinds.forEach((k) => p.append('kind', k));
  p.set('sort', state.sort);
  p.set('limit', state.limit);
  return '/api/notes?' + p.toString();
}

async function loadList() {
  try {
    const out = await api(listQuery());
    state.items = out.items;
    state.total = out.total;
    renderList();
    loadTags();
  } catch (e) {
    $('#list').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

function renderList() {
  const list = $('#list');
  for (const id in state.filedAt) if (Date.now() - state.filedAt[id] >= 8000) delete state.filedAt[id];
  renderChips();
  if (!state.items.length) {
    list.innerHTML = `<div class="empty">${state.q || state.tags.length || state.cats.length
      ? 'Nothing matches. Try fewer words, or a looser tag.'
      : 'Nothing saved yet. Paste a link or a thought above.'}</div>`;
    return;
  }
  list.innerHTML = state.items.map(cardHtml).join('');
}

function markSafe(s) {
  return esc(s).replace(/&lt;mark&gt;/g, '<mark>').replace(/&lt;\/mark&gt;/g, '</mark>');
}

function clip(s, n) {
  s = String(s ?? '');
  return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…';
}

function cardHtml(n) {
  const title = n.title || n.source_url || 'Untitled';
  const bits = [];
  if (n.kind === 'url' && n.source_host) bits.push(`<span class="src">${esc(n.source_host)}</span>`);
  const tags = (n.tags || []).slice(0, 7).map((t) => `<span class="tag" data-tag="${esc(t)}">${esc(t)}</span>`).join('');
  const status = n.status !== 'ready'
    ? `<span class="badge ${n.status}">${n.status === 'processing' ? 'filing…' : 'needs a retry'}</span>` : '';
  const preview = n.snippet ? markSafe(clip(n.snippet, 300)) : esc(clip(n.summary || '', 260));
  const filedAt = state.filedAt[n.id];
  const glow = filedAt !== undefined && Date.now() - filedAt < 8000;
  return `<article class="card${n.pinned ? ' pinned' : ''}${glow ? ' filed' : ''}"${glow ? ` style="animation-delay:-${Math.min(Date.now() - filedAt, 8000)}ms"` : ''} data-id="${n.id}">
    <div class="card-top">
      <div class="card-title">${esc(title)} ${bits.join(' ')}</div>
      ${n.category ? `<span class="badge">${esc(n.category)}</span>` : ''}
      ${status}
      ${n.kind === 'url' ? '<span class="badge url">link</span>' : '<span class="badge note">note</span>'}
    </div>
    ${preview ? `<div class="card-summary">${preview}</div>` : ''}
    ${tags ? `<div class="card-tags">${tags}</div>` : ''}
    <div class="card-meta">
      ${n.pinned ? '<span class="pin">pinned</span>' : ''}
      <span>${timeAgo(n.created_at)}</span>
      ${n.saved_count > 1 ? `<span>saved ${n.saved_count}×</span>` : ''}
      ${n.word_count ? `<span>${n.word_count} words filed</span>` : ''}
      ${n.source_url ? `<a href="${esc(n.source_url)}" target="_blank" rel="noopener" data-stop>source</a>` : ''}
    </div>
  </article>`;
}

function renderChips() {
  const el = $('#chips');
  const chips = [
    ...state.tags.map((t) => `<span class="chip">#${esc(t)}<button data-x="tag" data-v="${esc(t)}">×</button></span>`),
    ...state.cats.map((c) => `<span class="chip cat">${esc(c)}<button data-x="cat" data-v="${esc(c)}">×</button></span>`),
    ...state.kinds.map((k) => `<span class="chip kind">is:${k}<button data-x="kind" data-v="${esc(k)}">×</button></span>`),
  ];
  el.innerHTML = chips.join('') + (chips.length ? `<button class="tag" data-clear>clear all</button>` : '');
}

async function loadTags() {
  const [tags, cats, stats] = await Promise.all([
    api('/api/tags?limit=220'), api('/api/categories'), api('/api/stats'),
  ]);
  state.tagCloud = tags;
  state.catsList = cats;
  state.stats = stats;
  renderRails();
}

function renderRails() {
  const filter = $('#tagfilter').value.toLowerCase();
  const on = new Set(state.tags);
  const matched = state.tagCloud.filter((t) => !filter || t.name.includes(filter));
  // Smart rail: only the busiest tags, plus any tag you have active as a filter
  // even if it sits outside the top; the rest stay reachable via the filter box.
  const cap = filter ? 40 : 16;
  const shown = matched.slice(0, cap);
  for (const t of matched.slice(cap)) if (on.has(t.name) && shown.length < cap + 6) shown.push(t);
  const hidden = matched.length - shown.length;
  $('#taglist').innerHTML =
    shown.map((t) => `<span class="tag${on.has(t.name) ? ' on' : ''}" data-tag="${esc(t.name)}">#${esc(t.name)}<span class="n">${t.count}</span></span>`).join('') +
    (hidden ? `<span class="hint">+${hidden} more — type above to filter</span>` : '') ||
    '<span class="hint">no tags yet</span>';

  const onCat = new Set(state.cats);
  $('#catlist').innerHTML = state.catsList
    .map((c) => `<span class="tag${onCat.has(c.name) ? ' on' : ''}" data-cat="${esc(c.name)}">${esc(c.name)}<span class="n">${c.count}</span></span>`)
    .join('') || '<span class="hint">no categories yet</span>';

  const s = state.stats;
  $('#stats').innerHTML = `${s.notes} notes · ${s.urls} links · ${s.tags} tags`
    + (s.pending ? ` · ${s.pending} filing` : '') + (s.failed ? ` · ${s.failed} failed` : '');
}

// ---------------------------------------------------------------- detail

async function openDetail(id) {
  try {
    const n = await api(`/api/notes/${id}`);
    state.openId = n.id;
    if (state.chatNoteId && state.chatNoteId !== n.id) closeChat(); // thread belongs to the old note
    $('#detail').innerHTML = detailHtml(n);
    $('#detail').classList.remove('hidden');
    applyTab();
    $('#detail').scrollTop = 0;
  } catch (e) { toast(esc(e.message), true); }
}

function detailHtml(n) {
  const src = n.source_url
    ? `<a href="${esc(n.source_url)}" target="_blank" rel="noopener">${esc(n.source_title || n.source_url)}</a>
       ${n.site_name ? `<span class="hint"> · ${esc(n.site_name)}</span>` : ''}`
    : '<span class="hint">no link</span>';
  const points = (n.key_points || []).length
    ? `<ul class="d-points">${n.key_points.map((k) => `<li>${esc(k)}</li>`).join('')}</ul>`
    : '<span class="hint">none</span>';
  // Discussion Points: themes + verbatim quotes + consensus, or the exact
  // "No discussions were detected." when the source had no multi-user thread.
  const disc = n.discussion_points;
  const hasDiscussion = disc && disc.present && ((disc.themes || []).length > 0 || String(disc.consensus || '').trim());
  // While the note is being filed/analyzed, show an animated "Analyzing…"
  // instead of the static "Not analyzed yet." so the user sees activity.
  const discussion = n.status === 'processing'
    ? '<span class="d-analyzing">Analyzing…</span>'
    : !disc
      ? '<span class="hint">Not analyzed yet.</span>'
      : !hasDiscussion
        ? '<span class="hint">No discussions were detected.</span>'
        : `<div class="d-discuss">${(() => {
            // Alternate quote border colors (green/blue) across the whole list;
            // the counter runs through all themes so alternation never resets.
            let i = 0;
            return (disc.themes || []).map((t) => `<div class="d-theme">${
              t.theme ? `<div class="d-theme-title">${esc(t.theme)}</div>` : ''
            }${(t.quotes || []).map((q) => `<blockquote class="d-quote${(i++ % 2) ? ' alt' : ''}">${esc(q)}</blockquote>`).join('')}</div>`).join('');
          })()}${disc.consensus ? `<div class="d-consensus"><div class="d-label">Overall Consensus / General Impression</div><div class="d-consensus-body">${esc(disc.consensus)}</div></div>` : ''}</div>`;
  const tags = (n.tags || []).map((t) => `<span class="tag on">#${esc(t)}<button data-rmtag="${esc(t)}" data-note="${n.id}" style="border:none;background:none;color:#8fd6ab;cursor:pointer;padding:0 0 0 5px">×</button></span>`).join(' ');
  const related = (n.related || []).map((r) =>
    `<span class="tag" data-open="${r.id}">${esc(r.title || 'Untitled')}<span class="n">${r.shared} shared</span></span>`).join(' ')
    || '<span class="hint">nothing yet</span>';

  return `<div>
    <button class="ghost close" data-close>Close ✕</button>
    <h2>${esc(n.title || 'Untitled')}</h2>
    <div class="card-meta">
      <span class="badge ${n.kind}">${n.kind === 'url' ? 'link' : 'note'}</span>
      ${n.category ? `<span class="badge">${esc(n.category)}</span>` : ''}
      <span>${timeAgo(n.created_at)}</span>
      ${n.saved_count > 1 ? `<span>saved ${n.saved_count}×</span>` : ''}
      ${n.model ? `<span>${esc(n.model)}</span>` : ''}
    </div>

    ${n.error ? `<div class="d-section"><span class="badge failed">LLM problem</span> <span class="hint">${esc(n.error)}</span></div>` : ''}
    ${n.note ? `<div class="d-section hint">${esc(n.note)}</div>` : ''}

    <div class="d-section">
      <div class="d-srcrow"><span class="d-label">Source</span><button class="ghost" data-src="${n.id}" data-src-url="${esc(n.source_url || '')}">${n.source_url ? 'Edit' : 'Add'}</button></div>
      <div class="d-src">${src}</div>
    </div>

    ${n.raw_input && n.raw_input !== n.body ? `<div class="d-section">
      <div class="d-label">Raw input (as pasted)</div>
      <details><summary class="hint">show / hide</summary><div class="d-body">${esc((n.raw_input || '').slice(0, 20000))}</div></details>
    </div>` : ''}

    <div class="d-tabs">
      <div class="tabbar">
        <button class="tab" data-tab="summary">Summary</button>
        <button class="tab" data-tab="points">Key points</button>
        <button class="tab" data-tab="discussion">Discussion points</button>
      </div>
      <div class="tab-body" data-tab="summary">
        <textarea class="line" data-field="summary" rows="8">${esc(n.summary || '')}</textarea>
      </div>
      <div class="tab-body" data-tab="points">${points}</div>
      <div class="tab-body" data-tab="discussion">${discussion}</div>
    </div>

    <div class="d-section">
      <div class="d-label">Title &amp; category</div>
      <div class="grid2">
        <input class="line" data-field="title" value="${esc(n.title || '')}">
        <input class="line" data-field="category" value="${esc(n.category || '')}" placeholder="category">
      </div>
    </div>

    <div class="d-section">
      <div class="d-label">Tags</div>
      <div class="card-tags">${tags || '<span class="hint">none</span>'}</div>
      <div class="spread">
        <input class="line" id="addtags" placeholder="add tags, comma separated" style="flex:1">
        <button class="ghost" data-addtags data-note="${n.id}">Add</button>
      </div>
    </div>

    <div class="d-section">
      <div class="d-label">${n.raw_input === n.body ? 'Raw text' : 'Filed text'} (${n.word_count} words)</div>
      <details><summary class="hint">show / hide</summary><div class="d-body">${esc((n.body || '').slice(0, 20000))}</div></details>
    </div>

    <div class="d-section">
      <div class="d-label">Related by tags</div>
      <div class="card-tags">${related}</div>
    </div>

    <div class="d-actions">
      <button class="ghost" data-pin="${n.id}">${n.pinned ? 'Unpin' : 'Pin'}</button>
      <button class="ghost" data-reprocess="${n.id}">Re-file with LLM</button>
      <button class="ghost" data-copy="${esc(n.source_url || '')}">Copy link</button>
      <button class="ghost" data-save="${n.id}">Save edits</button>
      <button class="primary" data-chat="${n.id}">Chat</button>
      <span class="grow"></span>
      <button class="danger" data-del="${n.id}">Delete</button>
    </div>
  </div>`;
}

function closeDetail() {
  $('#detail').classList.add('hidden');
  $('#detail').innerHTML = '';
  state.openId = null;
  closeChat();
}

// Summary, Key points and Discussion points are tabs side by side: only the
// active one is rendered. The choice is remembered in state, so the next note
// you open keeps the tab you were reading.
function applyTab() {
  for (const b of $$('#detail [data-tab]')) b.classList.toggle('on', b.dataset.tab === state.tab);
  fitSummary($('[data-field=summary]'));
}

// The summary box is always as tall as its text, so it never scrolls internally.
function fitSummary(ta) {
  if (!ta || ta.closest('.tab-body:not(.on)')) return; // hidden tab: nothing to measure
  ta.style.height = (ta.scrollHeight + 2) + 'px'; // + 1px top/bottom border
}

// ---------------------------------------------------------------- chat

// The Chat button slides a panel out to the left of the detail panel. The thread
// is stored per note on the server (chat_messages); the panel loads it when it
// opens and posts each question to /api/notes/<id>/chat.
function toggleChat(id) {
  if (state.chatNoteId === id) closeChat();
  else openChat(id);
}

async function openChat(id) {
  state.chatNoteId = id;
  const box = $('#chat');
  box.innerHTML = `<div class="chat-head">
      <h3>Chat</h3>
      <button class="ghost" data-chat-close title="Close chat">✕</button>
    </div>
    <div class="chat-list"></div>
    <div class="chat-form">
      <textarea id="chat-input" class="line" rows="1" placeholder="Ask about this note… (Enter sends, Shift+Enter for a new line)"></textarea>
      <button class="primary" data-chat-send>Send</button>
    </div>
    <div class="chat-tools">
      <button class="globe${state.webSearch ? ' on' : ''}" data-chat-websearch aria-pressed="${state.webSearch}" title="${esc(webSearchTitle())}">🌐</button>
    </div>`;
  box.classList.add('open');
  try {
    const out = await api(`/api/notes/${id}/chat`);
    const list = $('.chat-list');
    if (!out.messages.length) list.innerHTML = '<div class="msg bot intro">Ask anything about this note.</div>';
    for (const m of out.messages) {
      const bot = m.role === 'assistant';
      let searched = false;
      if (bot && m.meta) { try { searched = JSON.parse(m.meta).searched === true; } catch {} }
      addMsg(bot ? 'bot' : 'user', m.content, metaLine(m), searched);
    }
    scrollChat();
    $('#chat-input').focus();
  } catch (e) { toast(esc(e.message), true); }
}

// The globe under the message box toggles web search: global value, persisted
// as "1"/"0" so it survives restarts. Off by default — searching is opt-in.
function webSearchTitle() {
  return `Web search ${state.webSearch ? 'on' : 'off'} — the model may search the live web when answering. Click to toggle.`;
}

function toggleWebSearch() {
  state.webSearch = !state.webSearch;
  localStorage.setItem(WEBSEARCH_KEY, state.webSearch ? '1' : '0');
  const btn = $('[data-chat-websearch]');
  if (btn) {
    btn.classList.toggle('on', state.webSearch);
    btn.setAttribute('aria-pressed', String(state.webSearch));
    btn.title = webSearchTitle();
  }
}

function closeChat() {
  state.chatAbort?.abort(); // leaving the panel mid-reply stops the generation
  $('#chat').classList.remove('open');
  state.chatNoteId = null;
}

function addMsg(cls, text, meta, searched = false) {
  const list = $('.chat-list');
  if (!list) return null;
  const bubble = document.createElement('div');
  bubble.className = `msg ${cls}`;
  bubble.textContent = text;
  if (meta || searched) {
    // Footer lives outside the bubble box, under it, right-aligned to its edge.
    const wrap = document.createElement('div');
    wrap.className = `msgwrap ${cls.split(' ')[0]}`;
    wrap.append(bubble);
    if (searched) wrap.append(searchChip());
    if (meta) {
      const m = document.createElement('div');
      m.className = 'msg-meta';
      m.textContent = meta;
      wrap.append(m);
    }
    list.appendChild(wrap);
  } else list.appendChild(bubble);
  return bubble;
}

function searchChip() {
  const c = document.createElement('div');
  c.className = 'search-chip';
  c.textContent = 'Searched the web';
  return c;
}

// "12.3 tok/s · model" line under a stored assistant reply; null when unknown.
function metaLine(m) {
  if (m.role !== 'assistant' || !m.meta) return null;
  try {
    const p = JSON.parse(m.meta);
    const bits = [];
    if (p.tok_s) bits.push(`${p.tok_s} tok/s`);
    if (p.model) bits.push(p.model);
    if (p.stopped) bits.push('stopped');
    return bits.join(' · ') || null;
  } catch { return null; }
}

function scrollChat() {
  const list = $('.chat-list');
  if (list) list.scrollTop = list.scrollHeight;
}

async function sendChat() {
  const id = state.chatNoteId;
  if (!id || state.chatBusy) return;
  const input = $('#chat-input');
  const message = input.value.trim();
  if (!message) return;
  input.value = '';
  state.chatBusy = true;
  const ac = new AbortController();
  state.chatAbort = ac;
  setSendBusy(true);
  $('.msg.intro')?.remove();
  const mine = addMsg('user', message);
  scrollChat();
  try {
    const res = await fetch(`/api/notes/${id}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, webSearch: state.webSearch }),
      signal: ac.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
      await streamReply(res.body);
    } else {
      // Older server shape: one JSON answer, rendered at once.
      const out = await res.json();
      const bits = [];
      if (out.tok_s) bits.push(`${out.tok_s} tok/s`);
      if (out.model) bits.push(out.model);
      const reply = addMsg('bot', out.reply, bits.join(' · ') || null);
      if (out.mode === 'chunks' && reply) reply.title = `Answered from ${out.chunks} relevant excerpts`;
      scrollChat();
    }
  } catch (e) {
    if (ac.signal.aborted) {
      // Stop pressed: keep the question and whatever reply text arrived; drop
      // an empty bubble so nothing dangling is left behind.
      const bub = [...document.querySelectorAll('.msgwrap.bot .msg')].pop();
      if (bub && (!bub.textContent.trim() || bub.classList.contains('thinking'))) bub.closest('.msgwrap')?.remove();
      else if (bub) {
        bub.classList.remove('streaming');
        const wrap = bub.closest('.msgwrap');
        if (wrap && !wrap.querySelector('.msg-meta')) {
          const m = document.createElement('div');
          m.className = 'msg-meta';
          m.textContent = 'stopped';
          wrap.append(m);
        }
      }
    } else {
      mine?.remove();
      input.value = message; // put the question back so it can be retried
      toast(esc(e.message), true);
    }
  } finally {
    state.chatBusy = false;
    state.chatAbort = null;
    setSendBusy(false);
    $('#chat-input')?.focus();
  }
}

// While a reply streams, the Send button becomes Stop (danger-ghost), so one
// slot serves both; clicking it aborts the fetch, which cascades to the server.
function setSendBusy(busy) {
  const btn = $('[data-chat-send]') || $('[data-chat-stop]');
  if (!btn) return;
  if (busy) {
    btn.className = 'ghost';
    delete btn.dataset.chatSend;
    btn.dataset.chatStop = '1';
    btn.textContent = 'Stop';
  } else {
    btn.className = 'primary';
    delete btn.dataset.chatStop;
    btn.dataset.chatSend = '1';
    btn.textContent = 'Send';
  }
}

function stopChat() {
  state.chatAbort?.abort();
}

// Render one streamed reply: delta events grow the bubble live (shimmer until
// the first token, then a blinking caret), the done event adds the footer.
// The proxy's evidence byte (SEARCH_MARKER) rides the same stream: it never
// reaches the render — it lights the "Searched the web" chip instead, which can
// happen before the first text byte. Throws on an error event so the caller can
// restore the question.
async function streamReply(body) {
  const list = $('.chat-list');
  const wrap = document.createElement('div');
  wrap.className = 'msgwrap bot';
  const bubble = document.createElement('div');
  bubble.className = 'msg bot thinking';
  bubble.textContent = 'Thinking…';
  wrap.append(bubble);
  list?.appendChild(wrap);

  let text = '';
  let chip = null;
  const addChip = () => {
    if (!chip) { chip = searchChip(); wrap.append(chip); }
  };
  const decoder = new TextDecoder();
  let buf = '';
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      let ev;
      try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev.type === 'delta') {
        if (!text) { bubble.classList.remove('thinking'); bubble.classList.add('streaming'); }
        text += ev.text;
        if (text.includes(SEARCH_MARKER)) addChip();
        bubble.textContent = text.replaceAll(SEARCH_MARKER, '');
        // Stay pinned to the bottom unless the reader scrolled up.
        if (list && list.scrollHeight - list.scrollTop - list.clientHeight < 60) list.scrollTop = list.scrollHeight;
      } else if (ev.type === 'done') {
        bubble.classList.remove('streaming');
        if (ev.searched) addChip();
        const bits = [];
        if (ev.tok_s) bits.push(`${ev.tok_s} tok/s`);
        if (ev.model) bits.push(ev.model);
        if (ev.stopped) bits.push('stopped');
        if (bits.length) {
          const m = document.createElement('div');
          m.className = 'msg-meta';
          m.textContent = bits.join(' · ');
          wrap.append(m);
        }
        if (ev.mode === 'chunks') bubble.title = `Answered from ${ev.chunks} relevant excerpts`;
        scrollChat();
      } else if (ev.type === 'error') {
        wrap.remove();
        throw new Error(ev.message || 'Chat failed.');
      }
    }
  }
  if (!text.replaceAll(SEARCH_MARKER, '')) wrap.remove(); // stream ended with nothing: leave no empty bubble
}

// ---------------------------------------------------------------- queue

let pollTimer = null;
async function pollQueue(force = false) {
  try {
    const out = await api('/api/queue');
    const pending = out.pending || [];
    // A note that was pending last poll and is gone now has just finished filing: its card
    // gets the glow. Remember when, so the animation can resume across list re-renders.
    const nowPending = new Set(pending.map((p) => `${p.id}`));
    for (const id of state.wasPending || new Set()) if (!nowPending.has(id)) state.filedAt[id] = Date.now();
    state.wasPending = nowPending;
    const key = pending.map((p) => `${p.id}:${p.status}`).join(',');
    const q = $('#queue');
    if (pending.length) {
      q.classList.remove('hidden');
      q.textContent = `${pending.length} filing (${pending.filter((p) => p.status === 'failed').length} need a retry)`;
    } else {
      q.classList.add('hidden');
    }
    if (force || (state.lastPending && key !== state.lastPending)) {
      loadList();
      if (state.openId) openDetail(state.openId);
    }
    state.lastPending = key;
  } catch { /* app restarting */ }
}

// ---------------------------------------------------------------- settings

// The llm-connection-manager plugin ships with the app (served from plugins/ or
// plugins-dev/ by src/plugins.js) and is imported on demand. If the file is
// missing, the app still files with whatever connection the server has — the
// Settings panel just shows a hint instead of the element.
async function loadPlugin() {
  try {
    await import('/plugins/llm-connection-manager/llm-connection-manager.js');
    return true;
  } catch {
    return false;
  }
}

async function openSettings() {
  const settings = await api('/api/settings');
  state.settings = settings;
  state.llm = settings.llm || null;
  await maybeSeedConnection();
  $('#modal').innerHTML = settingsHtml(settings);
  $('#modal').classList.remove('hidden');
  // The readout under the Reasoning budget slider follows the slider as it is dragged.
  const sld = $('#modal #s-reason');
  const readout = $('#modal #reason-read');
  if (sld && readout) {
    const paint = () => { readout.textContent = `${sld.value} tokens — ${reasonNote(Number(sld.value))}`; };
    paint();
    sld.addEventListener('input', paint);
  }
  // The ↺ beside each numeric row restores the app default (server `defaults`);
  // the input event keeps dependents (like the reasoning readout) in sync.
  $$('#modal .row-reset').forEach((b) => b.addEventListener('click', () => {
    const inp = $(`#modal #${b.dataset.reset}`);
    if (!inp) return;
    inp.value = b.dataset.default;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }));
  // Font size: the slider and reset button apply live and persist to localStorage.
  const fsld = $('#modal #s-font');
  const fread = $('#modal #font-read');
  if (fsld && fread) {
    const paint = () => { fread.textContent = `${Math.round(Number(fsld.value) * 100)}%`; };
    const commit = (v) => { state.fontScale = v; localStorage.setItem(FONT_KEY, String(v)); applyFontScale(); paint(); };
    paint();
    fsld.addEventListener('input', () => commit(Number(fsld.value)));
    $('#modal [data-font-reset]')?.addEventListener('click', () => { fsld.value = String(FONT_DEFAULT); commit(FONT_DEFAULT); });
  }
}

/**
 * First-run migration: when the browser holds no profiles yet, seed one from
 * the connection the server already knows (old config providers, mirrored in
 * config.local.json), so the panel opens with the old setup instead of an
 * empty list. Writes the plugin's documented <prefix>.connections key
 * directly (the legacy single-value keys would lose the label), keeping name,
 * URL and key. Only writes when profiles are empty.
 */
async function maybeSeedConnection() {
  const L = globalThis.LlmConnectionManager;
  if (!L) return;
  if (L.readState(LCM_PREFIX).connections.length) return;
  const full = await api('/api/llm/active').catch(() => null);
  if (!full?.baseUrl) return;
  const conn = {
    id: 'seed-' + Date.now().toString(36),
    name: full.name || full.baseUrl.replace(/^https?:\/\/([^/]+).*/, '$1'),
    baseUrl: full.baseUrl,
    apiKey: full.apiKey || '',
  };
  localStorage.setItem(`${LCM_PREFIX}.connections`, JSON.stringify([conn]));
}

/** Header readout: which connection files the next note (click opens Settings). */
function renderLlm() {
  const btn = $('#llm-pick');
  const l = state.llm;
  btn.textContent = l?.name ? (l.model ? `${l.name} · ${l.model}` : l.name) : 'No LLM connection';
  btn.title = l?.baseUrl ? `${l.name} — ${l.baseUrl}\nOpen Settings → LLM connection to change it.` : 'Open Settings → LLM connection';
}

// The plugin fires one CustomEvent on every state change; the types that alter
// what the app files with (connections / active / model) are mirrored to the
// server, which keeps the active connection in the git-ignored config.local.json.
let lastPush = '';
async function pushActive(conn, model) {
  if (!conn?.baseUrl) return;
  const key = JSON.stringify([conn.name, conn.baseUrl, conn.apiKey, model || '']);
  if (key === lastPush) return;
  lastPush = key;
  try {
    const out = await api('/api/llm/active', {
      method: 'POST',
      body: JSON.stringify({ name: conn.name, baseUrl: conn.baseUrl, apiKey: conn.apiKey || '', model: model || '' }),
    });
    state.llm = out.llm;
    renderLlm();
  } catch (e) {
    toast(esc(e.message), true);
  }
}

document.addEventListener('llm-connection-manager', (e) => {
  const { type, activeConnection, model } = e.detail;
  if (type === 'connections' || type === 'active' || type === 'model') pushActive(activeConnection, model);
});

/** Intensity name for the Reasoning budget slider value. */
function reasonNote(n) {
  n = Number(n) || 0;
  if (n <= 0) return 'Disabled (Fastest / Direct Prose)';
  if (n <= 768) return 'Low (Quick Outline / Good for Dialogue)';
  if (n <= 2048) return 'Medium (Balanced / Standard Storytelling)';
  return 'High (Deep Analysis / Intricate Plotting)';
}

function settingsHtml(settings) {
  return `<div class="sheet">
    <button class="ghost modal-x" data-close title="Close">×</button>
    <h2>Settings</h2>
    <p class="lead">Connections are managed by the <span class="mono">llm-connection-manager</span> plugin. The active connection files every note; keys live in this browser and the active one is mirrored to the git-ignored <span class="mono">config.local.json</span>.</p>

    <div class="d-section">
      <div class="d-label">LLM connection</div>
      ${state.pluginReady
        ? `<llm-connection-manager proxy-url="/api/llm/models" storage-prefix="${LCM_PREFIX}" allow-custom-model show-model default-base-url="${esc(settings.llm?.baseUrl || 'http://localhost:11434')}"></llm-connection-manager>`
        : '<p class="hint">The llm-connection-manager plugin file is missing — filings still use the connection saved on the server.</p>'}
    </div>

    <div class="row"><label>Temperature</label><div class="ctl"><input class="line" id="s-temp" type="number" step="0.05" min="0" max="1.5" value="${settings.temperature}"><button class="ghost row-reset" data-reset="s-temp" data-default="${settings.defaults?.temperature}" title="Reset to default">↺</button></div></div>
    <div class="row"><label>Max tags</label><div class="ctl"><input class="line" id="s-maxtags" type="number" min="3" max="20" value="${settings.maxTags}"><button class="ghost row-reset" data-reset="s-maxtags" data-default="${settings.defaults?.maxTags}" title="Reset to default">↺</button></div></div>
    <div class="row"><label>Max page chars</label><div class="ctl"><input class="line" id="s-maxchars" type="number" min="2000" max="60000" step="1000" value="${settings.maxContentChars}"><button class="ghost row-reset" data-reset="s-maxchars" data-default="${settings.defaults?.maxContentChars}" title="Reset to default">↺</button></div></div>
    <div class="row"><label>Parallel jobs</label><div class="ctl"><input class="line" id="s-parallel" type="number" min="1" max="4" value="${settings.maxParallel}"><button class="ghost row-reset" data-reset="s-parallel" data-default="${settings.defaults?.maxParallel}" title="Reset to default">↺</button></div></div>
    <div class="row"><label>Reasoning budget</label><div class="ctl"><input class="slider" type="range" id="s-reason" min="0" max="4096" step="256" value="${settings.reasoningBudget ?? 0}"><button class="ghost row-reset" data-reset="s-reason" data-default="${settings.defaults?.reasoningBudget ?? 0}" title="Reset to default">↺</button></div></div>
    <div class="reason-read" id="reason-read">${settings.reasoningBudget ?? 0} tokens — ${esc(reasonNote(settings.reasoningBudget ?? 0))}</div>
    <div class="row"><label>Font size</label><input class="slider" type="range" id="s-font" min="${FONT_MIN}" max="${FONT_MAX}" step="0.05" value="${state.fontScale}"></div>
    <div class="font-read"><span id="font-read">${Math.round(state.fontScale * 100)}%</span><button class="ghost" data-font-reset title="Reset font size to default (100%)">↺</button><span class="hint">Applies instantly and stays in this browser only.</span></div>
    <div class="row"><label>Data folder</label><input class="line" id="s-data" value="${esc(settings.dataDir || 'data')}" placeholder="data"></div>

    <div class="d-section">
      <div class="d-label">Bookmarklet</div>
      <p class="hint">Copy this, then create a bookmark and paste it as the address. Drag it to your bookmarks bar for one-click saving of any page (with your selected text, if any).</p>
      <textarea class="line mono" id="bm-code" rows="3" readonly spellcheck="false">javascript:(function(){var u=location.href,t=document.title,s=document.getSelection().toString();var d=encodeURIComponent(t+'\\n'+u+(s?'\\n\\n'+s:''));location.href='http://localhost:${settings.port}/bookmarklet?d='+d;})()</textarea>
      <div class="spread"><button class="ghost" data-copy-bm>Copy bookmarklet</button><span class="hint">Chrome treats http://localhost as secure, so this works from https pages too.</span></div>
    </div>

    <div class="d-section">
      <div class="d-label">Reasoning monitor</div>
      <p class="hint">Opens a console window that asks the active connection the same puzzle twice: reasoning 0 and the current slider value, then prints both token counts and a verdict. Counts jump -> the backend honors the slider; identical counts -> it ignores the parameter (nothing breaks). The server window also logs one <span class="mono">[llm] budget=… reasoning_chars=…</span> line per filing: move the slider, re-file a note, watch the number change.</p>
      <div class="spread"><button class="ghost" data-probe-reason>Probe reasoning</button></div>
    </div>

    <div class="d-section">
      <div class="d-label">Vault</div>
      <div class="spread">
        <a class="ghost btn" href="/api/export">Export all as JSON</a>
        <label class="ghost btn" style="cursor:pointer">Import JSON<input type="file" id="import-file" accept=".json" style="display:none"></label>
        <span class="grow"></span>
        <button class="primary" data-save-settings>Save settings</button>
        <button class="ghost" data-close>Close</button>
      </div>
    </div>
  </div>`;
}

async function saveSettings() {
  const body = {
    temperature: Number($('#s-temp').value),
    maxTags: Number($('#s-maxtags').value),
    maxContentChars: Number($('#s-maxchars').value),
    maxParallel: Number($('#s-parallel').value),
    reasoningBudget: Number($('#s-reason').value),
    dataDir: $('#s-data').value.trim(),
  };
  try {
    const out = await api('/api/settings', { method: 'POST', body: JSON.stringify(body) });
    state.settings = out.settings;
    state.llm = out.settings.llm || null;
    renderLlm();
    toast(out.switched ? `Settings saved — vault switched to ${out.settings.dataDir} (created if new).` : 'Settings saved.');
    $('#modal').classList.add('hidden');
  } catch (e) { toast(esc(e.message), true, 7000); }
}

// ---------------------------------------------------------------- events

function toggleFilter(kind, value) {
  const bucket = kind === 'tag' ? state.tags : kind === 'cat' ? state.cats : state.kinds;
  const i = bucket.indexOf(value);
  if (i >= 0) bucket.splice(i, 1); else bucket.push(value);
  state.sort = 'relevance';
  $('#sort').value = state.sort;
  loadList();
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Delete confirm: the armed button plus the timeout that disarms it.
let delArmTimer = null;
function disarmDelete() {
  clearTimeout(delArmTimer);
  delArmTimer = null;
  const b = document.querySelector('[data-del][data-armed]');
  if (b) { delete b.dataset.armed; b.textContent = 'Delete'; }
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-id],[data-tag],[data-cat],[data-open],[data-close],[data-x],[data-clear],[data-del],[data-pin],[data-reprocess],[data-copy],[data-copy-bm],[data-save],[data-chat],[data-chat-close],[data-chat-send],[data-chat-stop],[data-chat-websearch],[data-src],[data-src-update],[data-src-cancel],[data-addtags],[data-rmtag],[data-save-settings],[data-probe-reason],[data-tab],[data-stop]');
  // Any click outside an armed Delete disarms it (and clears its timeout).
  if (!(t && t.dataset.del && t.dataset.armed)) disarmDelete();
  if (!t) return;

  if ('stop' in t.dataset) return; // source links inside a card: let the browser open them

  if (t.dataset.tag) { e.stopPropagation(); return toggleFilter('tag', t.dataset.tag); }
  if (t.dataset.cat) { e.stopPropagation(); return toggleFilter('cat', t.dataset.cat); }
  if (t.dataset.open) { e.preventDefault(); return openDetail(t.dataset.open); }
  if (t.dataset.id) { e.stopPropagation(); return openDetail(t.dataset.id); }
  if ('clear' in t.dataset) { state.tags = []; state.cats = []; state.kinds = []; return loadList(); }
  if (t.dataset.x) { return toggleFilter(t.dataset.x, t.dataset.v); }
  if ('close' in t.dataset) { $('#modal').classList.add('hidden'); return closeDetail(); }
  if (t.dataset.tab) { state.tab = t.dataset.tab; applyTab(); return; }

  if (t.dataset.del) {
    // Two-step inline confirm on the button itself: first click arms it
    // ("Confirm?"), the second deletes. Any other click, or four seconds of
    // nothing, disarms — no popup to walk the mouse up to.
    if (!t.dataset.armed) {
      disarmDelete();
      t.dataset.armed = '1';
      t.textContent = 'Confirm?';
      delArmTimer = setTimeout(disarmDelete, 4000);
      return;
    }
    clearTimeout(delArmTimer);
    delArmTimer = null;
    await api(`/api/notes/${t.dataset.del}`, { method: 'DELETE' });
    closeDetail();
    toast('Deleted.');
    return loadList();
  }
  if (t.dataset.pin) { await api(`/api/notes/${t.dataset.pin}/pin`, { method: 'POST', body: '{}' }); openDetail(t.dataset.pin); return loadList(); }
  if (t.dataset.reprocess) {
    await api(`/api/notes/${t.dataset.reprocess}/reprocess`, { method: 'POST', body: '{}' });
    toast(`Re-filing with ${esc(state.llm?.name || 'the LLM')}…`);
    pollQueue(true);
    return;
  }
  if ('copyBm' in t.dataset) {
    const code = $('#bm-code').value;
    await navigator.clipboard.writeText(code).catch(() => {});
    return toast('Bookmarklet copied. Create a bookmark and paste it as the address.');
  }
  if ('copy' in t.dataset) {
    if (!t.dataset.copy) return toast('This note has no link to copy.', true);
    await navigator.clipboard.writeText(t.dataset.copy).catch(() => {});
    return toast('Link copied.');
  }
  if ('addtags' in t.dataset) {
    const add = $('#addtags').value.split(/[,\s]+/).filter(Boolean);
    if (!add.length) return;
    await api(`/api/notes/${t.dataset.note}/tags`, { method: 'POST', body: JSON.stringify({ add }) });
    $('#addtags').value = '';
    openDetail(t.dataset.note);
    return loadList();
  }
  if (t.dataset.rmtag) {
    const note = await api(`/api/notes/${t.dataset.note}`);
    const tags = note.tags.filter((x) => x !== t.dataset.rmtag);
    await api(`/api/notes/${t.dataset.note}`, { method: 'PATCH', body: JSON.stringify({ tags }) });
    openDetail(t.dataset.note);
    return loadList();
  }
  if (t.dataset.save) {
    const id = t.dataset.save;
    const body = {
      title: $('[data-field=title]')?.value,
      summary: $('[data-field=summary]')?.value,
      category: $('[data-field=category]')?.value,
    };
    await api(`/api/notes/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
    toast('Saved edits.');
    openDetail(id);
    return loadList();
  }
  if (t.dataset.src) {
    const line = t.closest('.d-section')?.querySelector('.d-src');
    if (!line) return; // the box is already open
    const cur = t.dataset.srcUrl || '';
    const ed = document.createElement('div');
    ed.className = 'd-srcedit';
    ed.innerHTML = `<input class="line" data-src-input value="${esc(cur)}" placeholder="paste the link"><button class="ghost" data-src-update="${t.dataset.src}" ${cur ? 'data-src-has="1"' : ''}>Update</button><button class="ghost" data-src-cancel="${t.dataset.src}">Cancel</button>`;
    line.replaceWith(ed);
    return;
  }
  if (t.dataset.srcUpdate) {
    const id = t.dataset.srcUpdate;
    const raw = ($('[data-src-input]')?.value || '').trim();
    if (!raw && !t.dataset.srcHas) { toast('Nothing to clear — type the link you want to add.'); return; }
    const url = raw ? (/^https?:\/\//i.test(raw) ? raw : 'https://' + raw) : '';
    await api(`/api/notes/${id}`, { method: 'PATCH', body: JSON.stringify({ source_url: url, source_host: '', source_title: '', site_name: '' }) });
    toast(url ? 'Source saved.' : 'Source cleared.');
    openDetail(id);
    return loadList();
  }
  if (t.dataset.srcCancel) {
    openDetail(t.dataset.srcCancel); // re-render from the server: box gone, original link back
    return;
  }
  if ('probeReason' in t.dataset) {
    try {
      const out = await api('/api/probe-reason', { method: 'POST', body: '{}' });
      const on = out.provider ? ` on ${esc(out.provider)}` : '';
      toast(out.budget > 0
        ? `Console window opened: comparing reasoning 0 vs ${out.budget} tokens${on}.`
        : `Console window opened: slider is 0, so the probe compares 0 vs 2048 tokens${on}.`);
    } catch (e) { toast(esc(e.message), true, 7000); }
    return;
  }
  if ('saveSettings' in t.dataset) return saveSettings();
  if (t.dataset.chat) return toggleChat(Number(t.dataset.chat));
  if ('chatClose' in t.dataset) return closeChat();
  if ('chatSend' in t.dataset) return sendChat();
  if ('chatStop' in t.dataset) return stopChat();
  if ('chatWebsearch' in t.dataset) return toggleWebSearch();
});

$('#btn-save').addEventListener('click', save);
$('#btn-clip').addEventListener('click', pasteClipboard);
$('#btn-settings').addEventListener('click', openSettings);
$('#llm-pick').addEventListener('click', openSettings);
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; loadList(); });
$('#tagfilter').addEventListener('input', renderRails);
$('#input').addEventListener('input', debounce(markUrl, 120));
$('#input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
});
$('#search').addEventListener('input', debounce((e) => { state.q = e.target.value.trim(); loadList(); }, 220));
$('#search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; state.q = ''; loadList(); } });
$('#chat').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'chat-input') { e.preventDefault(); sendChat(); }
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'import-file' && e.target.files[0]) {
    const text = await e.target.files[0].text();
    try {
      const out = await api('/api/import', { method: 'POST', body: JSON.stringify(JSON.parse(text)) });
      toast(`Imported ${out.added} note(s), skipped ${out.skipped} duplicate(s).`);
      loadList();
    } catch (err) { toast('Import failed: ' + esc(err.message), true, 7000); }
  }
});

document.addEventListener('keydown', (e) => {
  // Plugin inputs live inside shadow roots, where document.activeElement is
  // the host element — check the full composed path instead.
  const typing = e.composedPath().some((el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''));
  if (e.key === 'Escape') { closeDetail(); $('#modal').classList.add('hidden'); return; }
  if (typing) return;
  if (e.key === 'i') { e.preventDefault(); $('#input').focus(); }
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'p') { e.preventDefault(); pasteClipboard(); }
});

// Editing in the detail panel saves as soon as you leave the field.
document.addEventListener('change', async (e) => {
  if (!e.target.matches('[data-field]') || !state.openId) return;
  const body = {
    title: $('[data-field=title]')?.value,
    summary: $('[data-field=summary]')?.value,
    category: $('[data-field=category]')?.value,
  };
  try {
    await api(`/api/notes/${state.openId}`, { method: 'PATCH', body: JSON.stringify(body) });
    toast('Saved edits.');
    loadList();
  } catch (err) { toast(esc(err.message), true); }
});

// Re-fit the summary box after any click, so an edit that changes its length
// settles straight away. The box is always as tall as its text: no internal scrollbar.
document.addEventListener('click', (e) => {
  for (const t of document.querySelectorAll('textarea[data-field=summary]')) fitSummary(t);
});

// ---------------------------------------------------------------- boot

async function boot() {
  applyFontScale();
  state.settings = await api('/api/settings');
  state.llm = state.settings.llm || null;
  renderLlm();
  state.pluginReady = await loadPlugin();
  await loadList();
  loadTags();
  pollQueue(true);
  pollTimer = setInterval(pollQueue, 2500);
  if (location.search.includes('saved=1')) toast('Saved from the bookmarklet. Filing…');
  const hash = location.hash.match(/^#(\d+)$/);
  if (hash) openDetail(hash[1]);
}

boot().catch((e) => {
  document.body.insertAdjacentHTML('afterbegin', `<div style="padding:16px;color:#ffb3b3">Cannot start: ${esc(e.message)}</div>`);
});
