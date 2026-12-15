import { getNote, addChatMessage, chatHistory } from './db.js';
import { chatStream } from './llm.js';
import { loadConfig, activeConnection } from './config.js';

// Chat with the LLM about one note's full text. The text handed to the model is
// capped by maxChatChars (config.json): the whole text when it fits, otherwise
// the chunks most relevant to the question (keyword-overlap scoring — no index
// changes, no embeddings). Threads live in chat_messages, one per note.

const CHUNK_CHARS = 1200;
const HISTORY_MESSAGES = 24;
const HISTORY_CHARS = 6000;

// Common words that carry no signal when scoring chunks against a question.
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'is', 'are', 'was', 'were', 'be', 'been',
  'of', 'to', 'in', 'on', 'at', 'for', 'with', 'it', 'its', 'this', 'that', 'these', 'those',
  'what', 'which', 'who', 'how', 'why', 'when', 'where', 'does', 'do', 'did', 'can', 'could',
  'would', 'should', 'you', 'your', 'i', 'me', 'my', 'we', 'our', 'about', 'from', 'as',
  'not', 'no', 'yes', 'tell', 'give', 'explain', 'note']);

function terms(message) {
  return [...new Set(String(message).toLowerCase().match(/[a-z0-9]+/g) || [])]
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

/** Split text into ~CHUNK_CHARS pieces, preferring paragraph and sentence boundaries. */
function chunkText(text) {
  const chunks = [];
  let cur = '';
  const push = () => { if (cur.trim()) chunks.push(cur.trim()); cur = ''; };
  for (const para of String(text).split(/\n\s*\n/)) {
    if (para.length > CHUNK_CHARS * 1.5) {
      // One very long paragraph: cut at sentence-ish boundaries.
      let piece = '';
      for (const part of para.split(/(?<=[.!?])\s+/)) {
        if (piece && piece.length + part.length + 1 > CHUNK_CHARS) { chunks.push(piece.trim()); piece = ''; }
        piece += (piece ? ' ' : '') + part;
      }
      cur = piece;
      continue;
    }
    if (cur && cur.length + para.length + 1 > CHUNK_CHARS) push();
    cur += (cur ? '\n' : '') + para;
  }
  push();
  return chunks;
}

/** The note text for the prompt: everything when it fits the budget, otherwise
 *  the highest-scoring chunks, kept in reading order. */
function chatContext(note, message, budget) {
  const text = String(note.full_text || note.body || '');
  if (text.length <= budget) return { text, mode: 'full', chunks: 1 };

  const t = terms(message);
  const scored = chunkText(text).map((c, i) => {
    const lower = c.toLowerCase();
    let s = 0;
    for (const w of t) if (lower.includes(w)) s++;
    return { i, s, c };
  }).sort((a, b) => b.s - a.s || a.i - b.i);

  const picked = [];
  let total = 0;
  for (const p of scored) {
    if (picked.length && total + p.c.length + 2 > budget) continue; // skip; a smaller chunk may still fit
    picked.push(p);
    total += p.c.length + 2;
    if (total >= budget) break;
  }
  picked.sort((a, b) => a.i - b.i);
  return { text: picked.map((p) => p.c).join('\n\n'), mode: 'chunks', chunks: picked.length };
}

/** Most recent history within the char budget, oldest first, for the prompt. */
function historyMessages(noteId) {
  const rows = chatHistory(noteId, HISTORY_MESSAGES);
  const out = [];
  let chars = 0;
  for (const m of [...rows].reverse()) {
    out.unshift({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
    chars += m.content.length;
    if (chars > HISTORY_CHARS) break;
  }
  return out;
}

/** Answer one chat turn about a note and persist both sides of it. The reply is
 *  streamed: every content chunk is forwarded through `onDelta` as it arrives;
 *  both sides are persisted once the answer finished — including a partial one
 *  the user stopped with the Stop button (`signal`), which is kept as-is.
 *  `opts.webSearch: true` opts the turn into server-side web search; when the
 *  search verifiably ran, `searched` rides the reply's meta and the return. */
export async function chatAboutNote(id, message, onDelta = () => {}, signal, opts = {}) {
  const note = getNote(id);
  if (!note) throw new Error('No such note.');
  const conn = activeConnection();
  if (!conn || !conn.baseUrl) {
    throw new Error('No LLM connection configured. Open Settings → LLM connection, add one, then try again.');
  }
  const cfg = loadConfig();
  const budget = Math.max(2000, Number(cfg.maxChatChars) || 16000);
  const { text, mode, chunks } = chatContext(note, message, budget);
  if (!text.trim()) throw new Error('This note has no text to chat about.');

  const meta = [
    `Title: ${note.title || note.source_title || 'Untitled'}`,
    note.source_url ? `Source: ${note.source_url}` : '',
    mode === 'chunks' ? 'The note is longer than what fits in one answer; below are the excerpts most relevant to the question, in order. If the answer is not in them, say so.' : '',
  ].filter(Boolean).join('\n');

  const out = await chatStream(conn, [
    { role: 'system', content: `You are chatting with the user about a note saved in their personal knowledge base (Info Hoarder).\n${meta}\nAnswer from the note text below. If the answer is not in the text, say you cannot find it there — never invent. Be concise and direct.\n\nNote text:\n"""\n${text}\n"""` },
    ...historyMessages(note.id),
    { role: 'user', content: message },
  ], {
    temperature: cfg.temperature ?? 0.2,
    maxTokens: 2000,
    timeoutMs: 180000,
    signal,
    webSearch: opts.webSearch === true,
  }, onDelta);

  addChatMessage(note.id, 'user', message);
  const secs = out.ms > 0 ? out.ms / 1000 : 0;
  const tokS = out.usage?.completion_tokens && secs ? Math.round((out.usage.completion_tokens / secs) * 10) / 10 : null;
  const replyMeta = { model: out.model, tok_s: tokS, completion_tokens: out.usage?.completion_tokens ?? null, stopped: out.stopped };
  if (out.searched) replyMeta.searched = true; // optional field: old chats stay loadable untouched
  addChatMessage(note.id, 'assistant', out.content, JSON.stringify(replyMeta));
  return { reply: out.content, mode, chunks, model: out.model, tok_s: tokS, stopped: out.stopped, searched: !!out.searched };
}
