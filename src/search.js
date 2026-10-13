import { getDb } from './db.js';
import { normalizeTag } from './util.js';

/** Tiny query language so retrieval feels like typing, not like SQL.
 *    #tag  tag:x        filter by tag
 *    cat:x              filter by category
 *    is:url | is:note   filter by kind
 *    -word              exclude
 *    anything else      full-text terms (last term is prefix-matched for live typing)
 */
export function parseQuery(q) {
  const tags = [], categories = [], kinds = [], exclude = [], terms = [];
  for (const tok of String(q || '').split(/\s+/)) {
    if (!tok) continue;
    if (tok.startsWith('#') || /^tag:/i.test(tok)) {
      const t = normalizeTag(tok.replace(/^#/, '').replace(/^tag:/i, ''));
      if (t) tags.push(t);
      continue;
    }
    if (/^(cat|category|in):/i.test(tok)) {
      const v = tok.replace(/^(cat|category|in):/i, '').toLowerCase().trim();
      if (v) categories.push(v);
      continue;
    }
    if (/^is:/i.test(tok)) {
      const v = tok.slice(3).toLowerCase();
      if (v === 'url' || v === 'link') kinds.push('url');
      else if (v === 'note' || v === 'text') kinds.push('note');
      continue;
    }
    if (tok.startsWith('-') && tok.length > 1) {
      const t = cleanTerm(tok.slice(1));
      if (t) exclude.push(t);
      continue;
    }
    const t = cleanTerm(tok);
    if (t) terms.push(t);
  }
  return { tags, categories, kinds, exclude, terms };
}

function cleanTerm(t) {
  return t.toLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '').replace(/^-+|-+$/g, '');
}

function quote(t) {
  return `"${t.replace(/"/g, '""')}"`;
}

function buildMatch(terms) {
  return terms.map((t, i) => (i === terms.length - 1 ? `${quote(t)}*` : quote(t))).join(' AND ');
}

const BM25 = 'bm25(notes_fts, 12.0, 6.0, 1.0, 8.0, 3.0)';

export function searchNotes({ q = '', tag, category, kind, limit = 40, offset = 0, sort = 'relevance' } = {}) {
  const parsed = parseQuery(q);
  const tags = [...parsed.tags, ...(tag ? (Array.isArray(tag) ? tag : [tag]) : [])].map(normalizeTag).filter(Boolean);
  const cats = [...parsed.categories, ...(category ? (Array.isArray(category) ? category : [category]) : [])].map((c) => c.toLowerCase()).filter(Boolean);
  const kinds = [...parsed.kinds, ...(kind ? (Array.isArray(kind) ? kind : [kind]) : [])].filter(Boolean);
  const { terms, exclude } = parsed;

  const where = [];
  const vals = [];

  const hasMatch = terms.length > 0;
  if (hasMatch) where.push('notes_fts MATCH ?'), vals.push(buildMatch(terms));

  if (tags.length) {
    where.push(`n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE t.name IN (${tags.map(() => '?').join(',')}))`);
    vals.push(...tags);
  }
  if (cats.length) {
    where.push(`lower(n.category) IN (${cats.map(() => '?').join(',')})`);
    vals.push(...cats);
  }
  if (kinds.length) {
    where.push(`n.kind IN (${kinds.map(() => '?').join(',')})`);
    vals.push(...kinds);
  }
  for (const ex of exclude) {
    where.push('n.id NOT IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)');
    vals.push(quote(ex));
  }

  const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const d = getDb();

  const total = d.prepare(`SELECT COUNT(*) c FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid ${sqlWhere}`).get(...vals).c;

  const order = {
    relevance: hasMatch ? 'n.pinned DESC, score ASC' : 'n.pinned DESC, n.created_at DESC',
    newest: 'n.pinned DESC, n.created_at DESC',
    oldest: 'n.pinned DESC, n.created_at ASC',
    saved: 'n.pinned DESC, n.saved_count DESC, n.created_at DESC',
    title: 'n.pinned DESC, n.title COLLATE NOCASE ASC',
  }[sort] || 'n.pinned DESC, score ASC';

  const selectScore = hasMatch
    ? `${BM25} + MIN((julianday('now') - julianday(n.created_at)) * 0.0015, 0.6) AS score,
       snippet(notes_fts, 2, '<mark>', '</mark>', ' … ', 16) AS snippet`
    : '0 AS score, NULL AS snippet';

  const rows = d.prepare(`
    SELECT n.id, n.kind, n.status, n.title, n.summary, n.category, n.tags, n.key_points,
           n.source_url, n.source_host, n.site_name, n.created_at, n.updated_at, n.saved_count,
           n.pinned, n.word_count, n.error, n.note, ${selectScore}
    FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
    ${sqlWhere}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `).all(...vals, Math.min(Number(limit) || 40, 500), Number(offset) || 0);

  const items = rows.map((r) => ({
    ...r,
    tags: safeJson(r.tags, []),
    key_points: safeJson(r.key_points, []),
    pinned: !!r.pinned,
    score: Number(r.score) || 0,
  }));

  return { total, items, parsed: { tags, categories: cats, kinds, terms, exclude } };
}

/** Notes that share tags or a category - "what is this connected to?" */
export function relatedNotes(noteId, limit = 8) {
  const d = getDb();
  const id = Number(noteId);
  const note = d.prepare('SELECT id, category FROM notes WHERE id = ?').get(id);
  if (!note) return [];
  const tagNames = d.prepare(
    "SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ? AND t.kind = 'tag'",
  ).all(id).map((r) => r.name);

  const conds = [];
  if (tagNames.length) conds.push(`nt.tag_id IN (SELECT id FROM tags WHERE name IN (${tagNames.map(() => '?').join(',')}))`);
  if (note.category) conds.push('n.category = ?');
  if (!conds.length) return [];

  // Bind order follows the order the ? appear in the SQL text below.
  const vals = [id, ...tagNames, ...(note.category ? [note.category] : []), limit];

  return d.prepare(`
    SELECT n.id, n.title, n.category, n.source_host, n.created_at, COUNT(nt.tag_id) AS shared
    FROM note_tags nt JOIN notes n ON n.id = nt.note_id
    WHERE n.id <> ? AND (${conds.join(' OR ')})
    GROUP BY n.id ORDER BY shared DESC, n.created_at DESC LIMIT ?
  `).all(...vals);
}

function safeJson(s, fb) {
  try { return s ? JSON.parse(s) : fb; } catch { return fb; }
}
