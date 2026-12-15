import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { nowIso, dedupeTags } from './util.js';

let db = null;

export function init(dbPath) {
  const abs = path.resolve(dbPath);
  mkdirSync(path.dirname(abs), { recursive: true });
  if (db) try { db.close(); } catch { /* already closed */ } // release the old vault's file handle on hot-swap
  db = new DatabaseSync(abs);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id           INTEGER PRIMARY KEY,
      kind         TEXT NOT NULL,            -- url | note
      status       TEXT NOT NULL,            -- processing | ready | failed
      title        TEXT,
      summary      TEXT,
      body         TEXT NOT NULL,            -- raw input, or the page text we summarized
      raw_input    TEXT,                     -- the paste as entered, condensed when over the body cap
      category     TEXT,
      tags         TEXT,                     -- JSON array
      key_points   TEXT,                     -- JSON array
      source_url   TEXT,
      source_host  TEXT,
      source_title TEXT,
      site_name    TEXT,
      content_hash TEXT,                     -- normalized url, for dedupe
      provider     TEXT,
      model        TEXT,
      error        TEXT,
      note         TEXT,
      word_count   INTEGER DEFAULT 0,
      saved_count  INTEGER DEFAULT 1,
      pinned       INTEGER DEFAULT 0,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tags (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'tag',
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS note_tags (
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
      PRIMARY KEY (note_id, tag_id)
    );

    CREATE INDEX IF NOT EXISTS idx_notes_kind    ON notes(kind);
    CREATE INDEX IF NOT EXISTS idx_notes_status  ON notes(status);
    CREATE INDEX IF NOT EXISTS idx_notes_cat     ON notes(category);
    CREATE INDEX IF NOT EXISTS idx_notes_created ON notes(created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_hash ON notes(content_hash) WHERE content_hash IS NOT NULL;

    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
      title, summary, body, tags, source,
      tokenize = "porter unicode61"
    );

    CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
      INSERT INTO notes_fts(rowid, title, summary, body, tags, source)
      VALUES (new.id, coalesce(new.title,''), coalesce(new.summary,''), coalesce(new.body,''), coalesce(new.tags,''), coalesce(new.source_url,''));
    END;

    CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
      DELETE FROM notes_fts WHERE rowid = old.id;
    END;

    CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
      DELETE FROM notes_fts WHERE rowid = old.id;
      INSERT INTO notes_fts(rowid, title, summary, body, tags, source)
      VALUES (new.id, coalesce(new.title,''), coalesce(new.summary,''), coalesce(new.body,''), coalesce(new.tags,''), coalesce(new.source_url,''));
    END;
  `);

  // Vaults created before raw_input existed get the column added in place.
  try { db.exec('ALTER TABLE notes ADD COLUMN raw_input TEXT'); } catch { /* column already present */ }
  // For old plain notes the filed text is exactly the paste, so it doubles as the raw input.
  db.exec(`UPDATE notes SET raw_input = body WHERE raw_input IS NULL AND kind = 'note'`);

  // full_text: the complete paste / fetched page, for chatting with the LLM about a note.
  try { db.exec('ALTER TABLE notes ADD COLUMN full_text TEXT'); } catch { /* column already present */ }
  // Backfill old notes with the best text they have: url notes keep their filed page text,
  // plain notes their raw paste.
  db.exec(`UPDATE notes SET full_text = CASE WHEN kind = 'url' THEN body ELSE raw_input END WHERE full_text IS NULL`);

  // discussion_points: {present, themes[], consensus} extracted from multi-user
  // discussions in the source text (JSON object). Added after the first release;
  // old notes keep NULL until a re-file fills it.
  try { db.exec('ALTER TABLE notes ADD COLUMN discussion_points TEXT'); } catch { /* column already present */ }

  // One chat thread per note (Chat button in the detail panel).
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id         INTEGER PRIMARY KEY,
      note_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      role       TEXT NOT NULL,             -- user | assistant
      content    TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_note ON chat_messages(note_id, id);
  `);
  // Per-message meta (assistant replies: model + tok/s), added after first release.
  const chatCols = db.prepare('PRAGMA table_info(chat_messages)').all().map((c) => c.name);
  if (!chatCols.includes('meta')) db.exec('ALTER TABLE chat_messages ADD COLUMN meta TEXT');

  return db;
}

export function getDb() {
  if (!db) throw new Error('db.init() has not been called');
  return db;
}

function rowToNote(row) {
  if (!row) return null;
  const parse = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
  return {
    ...row,
    tags: parse(row.tags, []),
    key_points: parse(row.key_points, []),
    discussion_points: parse(row.discussion_points, null),
    pinned: !!row.pinned,
  };
}

export function tagsFor(noteId) {
  const rows = getDb().prepare(
    "SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ? AND t.kind = 'tag' ORDER BY t.name",
  ).all(noteId);
  return rows.map((r) => r.name);
}

export function setTags(noteId, list) {
  const d = getDb();
  const tags = dedupeTags(list);
  d.exec('BEGIN');
  try {
    d.prepare('DELETE FROM note_tags WHERE note_id = ?').run(noteId);
    const insTag = d.prepare('INSERT INTO tags (name, kind, created_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET name = name RETURNING id');
    const insLink = d.prepare('INSERT INTO note_tags (note_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING');
    for (const name of tags) {
      const row = insTag.get(name, 'tag', nowIso());
      insLink.run(noteId, row.id);
    }
    d.prepare('UPDATE notes SET tags = ? WHERE id = ?').run(JSON.stringify(tags), noteId);
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  return tags;
}

export function createNote({ kind, body, raw_input = null, full_text = null, source_url = null, source_host = '', source_title = '', site_name = '', content_hash = null, provider = '', model = '', status = 'processing', note = '' }) {
  const now = nowIso();
  const info = getDb().prepare(`
    INSERT INTO notes (kind, status, body, raw_input, full_text, source_url, source_host, source_title, site_name,
                       content_hash, provider, model, note, word_count, created_at, updated_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(kind, status, body, raw_input ?? body, full_text, source_url, source_host, source_title, site_name, content_hash,
    provider, model, note, body.trim().split(/\S+/).length, now, now, now);
  return Number(info.lastInsertRowid);
}

export function addChatMessage(noteId, role, content, meta = null) {
  const at = nowIso();
  const info = getDb().prepare('INSERT INTO chat_messages (note_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(Number(noteId), role, content, meta, at);
  return { id: Number(info.lastInsertRowid), note_id: Number(noteId), role, content, meta, created_at: at };
}

export function chatHistory(noteId, limit = 200) {
  return getDb().prepare('SELECT id, role, content, meta, created_at FROM chat_messages WHERE note_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(noteId), limit).reverse();
}

export function bumpSeen(id) {
  getDb().prepare('UPDATE notes SET saved_count = saved_count + 1, last_seen_at = ? WHERE id = ?').run(nowIso(), id);
}

export function updateNote(id, patch) {
  const allowed = ['kind', 'status', 'title', 'summary', 'body', 'full_text', 'category', 'key_points', 'discussion_points', 'source_url',
    'source_host', 'source_title', 'site_name', 'content_hash', 'provider', 'model', 'error', 'note',
    'word_count', 'pinned', 'last_seen_at'];
  const sets = [], vals = [];
  for (const k of allowed) {
    if (patch[k] !== undefined) {
      sets.push(`${k} = ?`);
      vals.push(k === 'pinned' ? (patch[k] ? 1 : 0)
        : k === 'key_points' ? JSON.stringify(patch[k] ?? [])
        : k === 'discussion_points' ? JSON.stringify(patch[k] ?? null)
        : patch[k]);
    }
  }
  if (!sets.length) return getNote(id);
  sets.push('updated_at = ?');
  vals.push(nowIso());
  vals.push(id);
  getDb().prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return getNote(id);
}

export function getNote(id) {
  const row = getDb().prepare('SELECT * FROM notes WHERE id = ?').get(Number(id));
  const n = rowToNote(row);
  if (n) n.tags = tagsFor(n.id);
  return n;
}

export function deleteNote(id) {
  getDb().prepare('DELETE FROM note_tags WHERE note_id = ?').run(Number(id));
  const info = getDb().prepare('DELETE FROM notes WHERE id = ?').run(Number(id));
  return Number(info.changes) > 0;
}

export function findByHash(hash) {
  if (!hash) return null;
  return getNote(getDb().prepare('SELECT id FROM notes WHERE content_hash = ?').get(hash)?.id);
}

export function findPending() {
  return getDb().prepare(
    "SELECT id, kind, status, title, source_url, source_host, error, created_at FROM notes WHERE status IN ('processing','failed') ORDER BY id DESC LIMIT 50",
  ).all().map((r) => ({ ...r }));
}

export function requeueStale() {
  // A crash mid-capture leaves notes stuck in 'processing'. Return them so the server can re-queue.
  return getDb().prepare("SELECT id FROM notes WHERE status = 'processing' ORDER BY id").all().map((r) => Number(r.id));
}

export function listTags(limit = 300) {
  return getDb().prepare(`
    SELECT t.name, t.kind, COUNT(nt.note_id) AS count
    FROM tags t LEFT JOIN note_tags nt ON nt.tag_id = t.id
    GROUP BY t.id HAVING count > 0
    ORDER BY count DESC, t.name ASC LIMIT ?
  `).all(limit);
}

export function listCategories() {
  return getDb().prepare(`
    SELECT category AS name, COUNT(*) AS count FROM notes
    WHERE category IS NOT NULL AND category <> '' GROUP BY category ORDER BY count DESC
  `).all();
}

export function stats() {
  const d = getDb();
  const g = (sql) => d.prepare(sql).get();
  return {
    notes: g("SELECT COUNT(*) c FROM notes").c,
    urls: g("SELECT COUNT(*) c FROM notes WHERE kind = 'url'").c,
    notesOnly: g("SELECT COUNT(*) c FROM notes WHERE kind = 'note'").c,
    tags: g("SELECT COUNT(*) c FROM tags WHERE kind = 'tag'").c,
    categories: g("SELECT COUNT(*) c FROM notes WHERE category IS NOT NULL AND category <> ''").c,
    pending: g("SELECT COUNT(*) c FROM notes WHERE status = 'processing'").c,
    failed: g("SELECT COUNT(*) c FROM notes WHERE status = 'failed'").c,
    oldest: g('SELECT MIN(created_at) m FROM notes').m,
    newest: g('SELECT MAX(created_at) m FROM notes').m,
  };
}

export function allNotesForExport() {
  const rows = getDb().prepare('SELECT * FROM notes ORDER BY id ASC').all();
  return rows.map((row) => ({ ...rowToNote(row), tags: tagsFor(row.id) }));
}

export function searchTagsLike(term, limit = 12) {
  return getDb().prepare(
    "SELECT t.name, COUNT(nt.note_id) AS count FROM tags t LEFT JOIN note_tags nt ON nt.tag_id = t.id WHERE t.name LIKE ? GROUP BY t.id ORDER BY count DESC LIMIT ?",
  ).all(`%${term}%`, limit);
}
