// Small shared helpers. No dependencies.

import { createHash } from 'node:crypto';

export function nowIso() {
  return new Date().toISOString();
}

/** Fingerprint of pasted text, so the same thought pasted twice is one note, not two. */
export function textHash(text) {
  const norm = String(text).toLowerCase().replace(/\s+/g, ' ').trim();
  return 'text:' + createHash('sha1').update(norm).digest('hex');
}

export function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Tags are stored lowercase, hyphen-separated, short. Keeps retrieval predictable. */
export function normalizeTag(raw) {
  let t = String(raw ?? '').toLowerCase().trim();
  t = t.replace(/[‘’'"]/g, '');
  t = t.replace(/[^\p{L}\p{N}\s_-]/gu, ' ');
  t = t.replace(/[\s_]+/gu, '-');
  t = t.replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (t.length > 32) t = t.slice(0, 32).replace(/-$/, '');
  return t;
}

export function dedupeTags(list, max = 16) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const t = normalizeTag(raw);
    if (!t || t.length < 2 || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/** Near-verbatim condensation for storage: keep as much of the original as fits,
 * cut at a sentence boundary, mark the omission. Never paraphrases. */
export function condense(text, max = 4096) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const room = max - 5; // room for " […]" marker
  const head = s.slice(0, room);
  const cut = Math.max(head.lastIndexOf('.'), head.lastIndexOf('!'), head.lastIndexOf('?'));
  if (cut >= room * 0.5) return head.slice(0, cut + 1) + ' […]';
  const ws = head.lastIndexOf(' ');
  return (ws >= room * 0.5 ? head.slice(0, ws) : head) + ' […]';
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'()\[\]]+|\bwww\.[^\s<>"'()\[\]]+/gi;

export function detectUrls(text) {
  const found = String(text).match(URL_RE) || [];
  return found.map((u) => {
    let out = u.trim().replace(/[.,;:!?]+$/g, '');
    if (/^www\./i.test(out)) out = 'https://' + out;
    return out;
  });
}

const LINE_URL_RE = /^\s*(https?:\/\/[^\s<>"'()\[\]]+|www\.[^\s<>"'()\[\]]+)\s*$/i;

/** If the whole line is a single bare URL, return its normalized form; else null. */
export function bareUrlLine(line) {
  const m = LINE_URL_RE.exec(String(line ?? ''));
  return m ? (detectUrls(m[1])[0] ?? null) : null;
}

/** Canonical form used for dedupe so the same page pasted with tracking junk is one note. */
export function urlKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const params = new URLSearchParams();
    for (const [k, v] of u.searchParams) {
      if (/^(utm_|ref|ref_src|gclid|fbclid|mc_cid|mc_eid|igshid|si|source|feature|share|spm|scn|cmp)/i.test(k)) continue;
      params.set(k, v);
    }
    const q = params.toString();
    let p = u.pathname.replace(/\/+$/g, '');
    return `${u.protocol.replace(':', '').toLowerCase()}://${host}${p}${q ? '?' + q : ''}`;
  } catch {
    return String(rawUrl).trim();
  }
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Pull the filing JSON out of a chatty model reply. Thinking models ramble first
 * and put the real object last, so scan every top-level object and keep the biggest
 * one that parses (ties go to the later one). A truncated tail gets its open strings
 * and brackets closed so a token-cutoff answer still yields fields. */
export function extractJson(text) {
  const s = String(text ?? '');
  let best = null;
  let depth = 0, inStr = false, esc = false, start = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0) {
          const parsed = tryParse(s.slice(start, i + 1));
          if (parsed && (best === null || JSON.stringify(parsed).length >= JSON.stringify(best).length)) best = parsed;
        }
      }
    }
  }
  // Truncated tail: the object opened but never closed (token limit hit mid-answer).
  if (best === null && start !== -1) best = tryParse(closeTail(s.slice(start)));
  return best;
}

/** Close whatever strings and brackets are still open at a truncation point. */
function closeTail(tail) {
  let inStr = false, esc = false;
  const stack = [];
  for (let i = 0; i < tail.length; i++) {
    const c = tail[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') { if (stack.length) stack.pop(); }
  }
  let out = tail.replace(/,\s*$/, '');
  if (inStr) out += '"';
  for (let i = stack.length - 1; i >= 0; i--) out += stack[i] === '{' ? '}' : ']';
  return out;
}

function tryParse(body) {
  try {
    return JSON.parse(body);
  } catch {
    try {
      return JSON.parse(body.replace(/,\s*([}\]])/g, '$1').replace(/[\u201c\u201d]/g, '"'));
    } catch {
      return null;
    }
  }
}

export function titleFromUrl(url) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop();
    const base = seg ? decodeURIComponent(seg).replace(/\.(html?|php|aspx?|jsp)$/i, '') : '';
    const clean = base.replace(/[-_]+/g, ' ').replace(/\d{5,}/g, '').trim();
    return clean.length > 3 ? clean : u.hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export function truncate(s, n) {
  s = String(s ?? '');
  return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…';
}

export function wordCount(s) {
  const m = String(s ?? '').trim().match(/\S+/g);
  return m ? m.length : 0;
}
