import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { loadConfig, saveLocal, publicSettings, activeConnection } from './src/config.js';
import * as db from './src/db.js';
import * as search from './src/search.js';
import * as capture from './src/capture.js';
import { chatAboutNote } from './src/chat.js';
import { listModels } from './src/llm.js';
import { resolvePluginDir } from './src/plugins.js';
import { nowIso, dedupeTags, wordCount, textHash, hostOf } from './src/util.js';
import { urlKey } from './src/util.js';

const ROOT = path.resolve(import.meta.dirname);
const PUBLIC = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const payload = type.startsWith('application/json') ? JSON.stringify(body) : body;
  res.writeHead(code, {
    'content-type': type,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(payload);
}

const ok = (res, data) => send(res, 200, data);
const bad = (res, msg, code = 400) => send(res, code, { error: String(msg) });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) { reject(new Error('Body too large (8 MB limit).')); req.destroy(); return; }
      data += c;
    });
    req.on('end', () => {
      if (!data) return resolve({});
      const ct = (req.headers['content-type'] || '').toLowerCase();
      try {
        resolve(ct.includes('json') ? JSON.parse(data) : Object.fromEntries(new URLSearchParams(data)));
      } catch {
        reject(new Error('Request body is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(pathname, res) {
  let file = pathname === '/' ? '/index.html' : pathname;
  const abs = path.join(PUBLIC, path.normalize(file).replace(/^([.]{2}[\\/])+/, ''));
  if (!abs.startsWith(PUBLIC)) return bad(res, 'Forbidden', 403);
  try {
    const info = await stat(abs);
    if (info.isDirectory()) return bad(res, 'Not found', 404);
    const buf = await readFile(abs);
    send(res, 200, buf, MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream');
  } catch {
    bad(res, 'Not found', 404);
  }
}

function notePayload(id) {
  const n = db.getNote(id);
  if (!n) return null;
  return {
    ...n,
    related: search.relatedNotes(n.id, 8),
  };
}

async function handle(req, res, url) {
  const route = url.pathname;
  const method = req.method;

  if (method === 'OPTIONS') return send(res, 204, '');

  // The bookmarklet lands on a page route, so it has to be handled before static files.
  const cfg = loadConfig();
  if (route === '/bookmarklet' && method === 'GET') {
    const d = decodeURIComponent(url.searchParams.get('d') || '');
    const html = `<!doctype html><meta charset="utf-8"><title>Save to Info Hoarder</title>
<body style="font:14px system-ui;background:#111;color:#eee;padding:24px">
<p>Saving this page to Info Hoarder…</p>
<script>fetch('/api/capture',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({input:${JSON.stringify(d).replace(/</g, '\\u003c')}})}).then(function(){location.replace('http://localhost:${cfg.port}/?saved=1')}).catch(function(){document.body.innerHTML='<p style="color:#f66">Save failed. Is Info Hoarder running?</p>'})</script>
</body>`;
    return send(res, 200, html, 'text/html; charset=utf-8');
  }

  if (!route.startsWith('/api/')) {
    // Plugin files are served from the highest-version copy found in plugins/
    // or plugins-dev/ (see src/plugins.js) — never copied into public/.
    const pm = route.match(/^\/plugins\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)$/);
    if (pm && method === 'GET') {
      const dir = resolvePluginDir(pm[1]);
      if (!dir) return bad(res, 'No such plugin', 404);
      const abs = path.resolve(dir, pm[2]);
      if (!abs.startsWith(dir + path.sep)) return bad(res, 'Forbidden', 403);
      try {
        const buf = await readFile(abs);
        return send(res, 200, buf, MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream');
      } catch {
        return bad(res, 'Not found', 404);
      }
    }
    return serveStatic(route, res);
  }

  // ---- capture -------------------------------------------------------------
  if (route === '/api/capture' && method === 'POST') {
    const body = await readBody(req);
    const input = body.input ?? body.text ?? body.url ?? body.q;
    try {
      const out = capture.capture({ input, hint: body.hint, sourceUrl: body.sourceUrl });
      return ok(res, {
        ...out,
        notes: out.ids.map((id) => db.getNote(id)),
        deduped: out.deduped.map((n) => ({ id: n.id, title: n.title, source_url: n.source_url, saved_count: n.saved_count })),
      });
    } catch (e) { return bad(res, e.message); }
  }

  if (route === '/api/queue' && method === 'GET') {
    return ok(res, { ...capture.queueStats(), pending: db.findPending() });
  }

  if (route === '/api/stats' && method === 'GET') {
    return ok(res, { ...db.stats(), queue: capture.queueStats(), settings: publicSettings() });
  }

  // ---- search --------------------------------------------------------------
  if ((route === '/api/search' || route === '/api/notes') && method === 'GET') {
    const p = url.searchParams;
    return ok(res, search.searchNotes({
      q: p.get('q') || '',
      tag: p.getAll('tag'),
      category: p.getAll('category'),
      kind: p.getAll('kind'),
      limit: p.get('limit'),
      offset: p.get('offset'),
      sort: p.get('sort') || (p.get('q') ? 'relevance' : 'newest'),
    }));
  }

  if (route === '/api/tags' && method === 'GET') {
    const q = url.searchParams.get('q');
    return ok(res, q ? db.searchTagsLike(q) : db.listTags(Number(url.searchParams.get('limit')) || 300));
  }

  if (route === '/api/categories' && method === 'GET') return ok(res, db.listCategories());

  // ---- single note ---------------------------------------------------------
  const m = route.match(/^\/api\/notes\/(\d+)(\/.*)?$/);
  if (m) {
    const id = Number(m[1]);
    const sub = m[2] || '';
    try {
      if (sub === '' && method === 'GET') {
        const n = notePayload(id);
        return n ? ok(res, n) : bad(res, 'No such note.', 404);
      }
      if (sub === '/related' && method === 'GET') return ok(res, search.relatedNotes(id));
      // Chat with the LLM about this note: GET loads the thread, POST asks a question.
      if (sub === '/chat' && method === 'GET') {
        const n = db.getNote(id);
        if (!n) return bad(res, 'No such note.', 404);
        return ok(res, { title: n.title || n.source_title || 'Untitled', messages: db.chatHistory(id) });
      }
      if (sub === '/chat' && method === 'POST') {
        const body = await readBody(req);
        const message = String(body.message ?? '').trim();
        if (!message) return bad(res, 'Type a message first.');
        if (!db.getNote(id)) return bad(res, 'No such note.', 404);
        // Web search is opt-in per turn; forceSearch is the per-request override.
        const webSearch = !!(body.webSearch || body.forceSearch);
        // Stream the answer as SSE events so the chat panel renders it live:
        // {type:'delta', text} chunks, then {type:'done', ...} or {type:'error'}.
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
          'connection': 'keep-alive',
        });
        res.on('error', () => {}); // client hung up mid-stream: writes are harmless
        const ac = new AbortController();
        // res 'close' fires on premature connection termination (Stop button /
        // hung up); req 'close' only fires after the response completes.
        res.on('close', () => ac.abort());
        const emit = (obj) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
        try {
          const out = await chatAboutNote(id, message, (text) => emit({ type: 'delta', text }), ac.signal, { webSearch });
          emit({ type: 'done', ...out });
        } catch (e) {
          emit({ type: 'error', message: String(e?.message || e) });
        }
        res.end();
        return;
      }
      if (sub === '/reprocess' && method === 'POST') {
        capture.reprocess(id);
        return ok(res, db.getNote(id));
      }
      if (sub === '/pin' && method === 'POST') {
        const n = db.getNote(id);
        if (!n) return bad(res, 'No such note.', 404);
        const body = await readBody(req);
        const pinned = body.pinned === undefined ? !n.pinned : !!body.pinned;
        db.updateNote(id, { pinned: pinned ? 1 : 0 });
        return ok(res, db.getNote(id));
      }
      if (sub === '/tags' && method === 'POST') {
        const body = await readBody(req);
        const n = db.getNote(id);
        if (!n) return bad(res, 'No such note.', 404);
        const tags = dedupeTags([...n.tags, ...(body.add || [])].filter(Boolean), cfg.maxTags ?? 16);
        db.setTags(id, tags);
        return ok(res, db.getNote(id));
      }
      if (sub === '' && method === 'PATCH') {
        const body = await readBody(req);
        const n = db.getNote(id);
        if (!n) return bad(res, 'No such note.', 404);
        const patch = {};
        for (const k of ['title', 'summary', 'body', 'category', 'source_url', 'source_host', 'source_title', 'site_name', 'pinned']) {
          if (body[k] !== undefined) patch[k] = k === 'pinned' ? !!body[k] : String(body[k]);
        }
        if (body.key_points !== undefined) patch.key_points = Array.isArray(body.key_points) ? body.key_points : [];
        if (body.discussion_points !== undefined) patch.discussion_points = body.discussion_points ?? null;
        if (body.category !== undefined) patch.category = dedupeTags([body.category], 1)[0] || 'reference';
        if (body.body !== undefined) patch.word_count = wordCount(body.body);
        const updated = db.updateNote(id, patch);
        if (body.tags !== undefined) db.setTags(id, Array.isArray(body.tags) ? body.tags : []);
        return ok(res, db.getNote(updated.id));
      }
      if (sub === '' && method === 'DELETE') {
        return ok(res, { deleted: db.deleteNote(id) });
      }
    } catch (e) { return bad(res, e.message); }
    return bad(res, 'Unsupported operation', 400);
  }

  // ---- LLM connection (llm-connection-manager plugin) -----------------------
  // The plugin's proxy contract: POST { baseUrl, apiKey? } -> { models: string[],
  // loaded: string|null } (`loaded` names the server's loaded model, for the
  // plugin's auto-pick on switch/test). It runs on this origin, so the browser
  // never needs CORS from the LLM server.
  // Any non-2xx reads as "not connected", so failures answer 502 with an empty list.
  if (route === '/api/llm/models' && method === 'POST') {
    const body = await readBody(req);
    const baseUrl = String(body.baseUrl || '').trim();
    if (!baseUrl) return bad(res, 'Missing base URL.');
    try {
      const { models, loaded } = await listModels(baseUrl, String(body.apiKey || ''));
      return ok(res, { models, loaded });
    } catch (e) {
      return send(res, 502, { models: [], loaded: null, error: e.message });
    }
  }

  // The active connection, mirrored from the browser plugin into the git-ignored
  // config.local.json so filings keep working across restarts and headless saves.
  // GET hands back the whole connection (the Settings panel seeds the browser's
  // first profile from it, key included); POST is what the panel pushes on change.
  if (route === '/api/llm/active' && method === 'GET') {
    const c = activeConnection();
    return ok(res, c || { name: '', baseUrl: '', apiKey: '', model: '' });
  }

  if (route === '/api/llm/active' && method === 'POST') {
    const body = await readBody(req);
    const baseUrl = String(body.baseUrl || '').trim();
    if (!baseUrl) return bad(res, 'A connection needs a base URL.');
    const conn = {
      name: String(body.name || '').trim() || hostOf(baseUrl),
      baseUrl,
      apiKey: String(body.apiKey || ''),
      model: String(body.model || ''),
    };
    saveLocal({ llm: conn });
    return ok(res, { llm: publicSettings().llm });
  }

  // ---- settings -------------------------------------------------------------

  // Reasoning monitor: opens a detached console window running probe-reason.bat,
  // which asks the same puzzle at budget 0 and at the slider value and prints both
  // token counts + a verdict. The window is the monitor; the API only reports it opened.
  if (route === '/api/probe-reason' && method === 'POST') {
    try {
      spawn('cmd.exe', ['/k', 'probe-reason.bat'], { cwd: ROOT, detached: true, stdio: 'ignore' });
      const conn = activeConnection();
      return ok(res, { provider: conn ? conn.name : '', budget: Math.max(0, Math.min(4096, loadConfig().reasoningBudget ?? 0)), window: 'opened' });
    } catch (e) { return bad(res, e.message, 502); }
  }

  if (route === '/api/settings' && method === 'GET') return ok(res, publicSettings());

  if (route === '/api/settings' && method === 'POST') {
    const body = await readBody(req);
    const patch = {};
    for (const k of ['temperature', 'maxTags', 'maxContentChars', 'maxParallel', 'port', 'dataDir', 'reasoningBudget']) {
      if (body[k] !== undefined) patch[k] = body[k];
    }
    // Reasoning budget: the Settings slider's grid — 0..4096 tokens in steps of 256.
    // API callers get clamped and snapped so the readout labels always match the value.
    if (patch.reasoningBudget !== undefined) {
      const n = Number(patch.reasoningBudget) || 0;
      patch.reasoningBudget = Math.max(0, Math.min(4096, Math.round(n / 256) * 256));
    }
    const beforeDb = dbPath();
    saveLocal(patch);
    const afterDb = dbPath();
    let switched = false;
    if (afterDb !== beforeDb) {
      db.init(afterDb); // vault hot-swap: folder + blank .db are created if missing
      switched = true;
    }
    return ok(res, { settings: publicSettings(), db: afterDb, switched });
  }

  // ---- import / export -----------------------------------------------------
  if (route === '/api/export' && method === 'GET') {
    const notes = db.allNotesForExport();
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="info-hoarder-${new Date().toISOString().slice(0, 10)}.json"`,
    });
    return res.end(JSON.stringify({ app: 'info-hoarder', version: 1, exported_at: nowIso(), notes }, null, 2));
  }

  if (route === '/api/import' && method === 'POST') {
    const body = await readBody(req);
    const list = Array.isArray(body) ? body : body.notes;
    if (!Array.isArray(list)) return bad(res, 'Expected { notes: [...] }.');
    let added = 0, skipped = 0;
    for (const n of list) {
      const body = String(n.body || n.summary || '');
      const hash = n.content_hash || (n.source_url ? urlKey(n.source_url) : (body ? textHash(body) : null));
      if (hash && db.findByHash(hash)) { skipped++; continue; }
      const id = db.createNote({
        kind: n.kind === 'url' ? 'url' : 'note',
        body,
        raw_input: n.raw_input || body,
        full_text: typeof n.full_text === 'string' && n.full_text ? n.full_text : null,
        source_url: n.source_url || null,
        source_host: n.source_host || '',
        source_title: n.source_title || '',
        site_name: n.site_name || '',
        content_hash: hash,
        provider: n.provider || '',
        status: 'ready',
      });
      db.updateNote(id, {
        title: n.title || 'Untitled', summary: n.summary || '', category: n.category || 'reference',
        key_points: n.key_points || [], discussion_points: n.discussion_points ?? null, model: n.model || '', pinned: !!n.pinned,
      });
      db.setTags(id, n.tags || []);
      added++;
    }
    return ok(res, { added, skipped });
  }

  if (route === '/api/bookmarklet' && method === 'GET') {
    const port = cfg.port;
    const code = `javascript:(function(){var u=location.href,t=document.title,s=document.getSelection().toString();var d=encodeURIComponent(t+'\\n'+u+(s?'\\n\\n'+s:''));location.href='http://localhost:${port}/bookmarklet?d='+d;})()`;
    return ok(res, { code, href: `http://localhost:${port}/bookmarklet` });
  }

  return bad(res, 'No such API route', 404);
}

const handler = (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  handle(req, res, url).catch((e) => {
    console.error('[server]', e);
    if (!res.headersSent) bad(res, e.message, 500);
  });
};

const port = Number(process.argv.find((a, i) => process.argv[i - 1] === '--port') || process.env.PORT || loadConfig().port || 8787);

// Vault location: the Settings "Data folder" (dataDir) wins over the raw db path.
// db.init creates the folder and a blank vault when they are missing.
function dbPath() {
  const c = loadConfig();
  const dir = String(c.dataDir ?? '').trim();
  return path.resolve(ROOT, dir ? path.join(dir, 'notes.db') : c.db || 'data/notes.db');
}

db.init(dbPath());
const stale = db.requeueStale();
for (const id of stale) capture.enqueue(id);

createServer(handler).listen(port, '127.0.0.1', () => {
  const conn = activeConnection();
  console.log('');
  console.log('  Info Hoarder');
  console.log(`  http://localhost:${port}`);
  console.log(conn
    ? `  LLM: ${conn.name}  ${conn.baseUrl}${conn.model ? '  model=' + conn.model : ''}${conn.apiKey ? '  (key set)' : ''}`
    : '  LLM: not configured — open Settings → LLM connection and add one.');
  console.log(`  DB:  ${dbPath()}`);
  if (stale.length) console.log(`  Re-queued ${stale.length} note(s) left mid-capture.`);
  console.log('');
});
