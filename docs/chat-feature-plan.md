# Chat-with-LLM feature plan

Status: **implemented** in v0.2.0.0 (decisions locked 2026-12-15, built same day). See "As built" below for the two deviations from the original plan.

## Goal
Chat with the LLM about a stored note's full text: paste a long Reddit post, then ask questions about specific details anywhere in it.

## Locked decisions
1. **Storage:** new `full_text` column on `notes` holds the complete paste/fetch (migration via `ALTER TABLE` pattern in `db.js:86`). `body` stays capped at `maxBodyChars` (8192) for filing/display. Chat reads `full_text`.
2. **Context handling:** under the context budget → send whole text each turn; over → chunk retrieval using the existing FTS5 index (keyword-match chunks, send top-k + history). Budget cap `maxChatChars` in `config.json` (caps live there, not Settings).
3. **History:** DB table `chat_messages(id, note_id, role, content, created_at)` — one thread per note, survives restarts.
4. **UI:** new "Chat" tab in the detail panel (alongside Summary / Key points).

## Why storage must change
Today `condense()` truncates pastes to ~8192 chars at save time (`src/capture.js:64-65`) and the tail is discarded — the LLM can only ever answer about what's stored. For URL notes the fetched page (capped at `maxContentChars`=14000) is condensed into `body` and the full fetch is thrown away (`src/capture.js:138`). Chat over stored text alone would miss the tail of long posts.

## Server work
- `db.js`: `full_text` column + `chat_messages` table (both `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE` guarded).
- `capture.js`: store full paste in `full_text` (pastes); for URL notes store the fetched page text (pre-condense, capped at `maxContentChars`).
- New endpoint `POST /api/notes/:id/chat` `{ message }`: load note `full_text` + history, build prompt (system + note text/chunks + prior turns + question), reuse `chat()` from `src/llm.js`, persist both turns, return reply. Non-streaming first; SSE streaming is a later add.
- Chunk retrieval helper: split `full_text` into chunks, score against FTS5 (or simple keyword overlap), send top-k.

## Frontend work
- `public/app.js`: Chat tab in the detail panel render; message list + input; POST to `/api/notes/:id/chat`; render replies.
- `public/style.css`: chat pane styling consistent with existing tabs.

## Scope notes
- Per-note chat only (not cross-vault).
- Doesn't touch the "raw text stored before LLM runs" invariant — strengthens it.
- Dedupe/re-paste (`saved_count`) unaffected; thread is keyed by note id.

## Out of scope (later)
Streaming responses, cross-vault chat, chat over multiple notes at once.

## As built (deviations)
- **UI:** not a tab — a slide-out panel (`#chat`, `.chatpanel`) to the left of the detail panel, opened by a `Chat` button between "Save edits" and "Delete". Closing the detail (Esc/Close/Delete) closes the chat too; opening a different note closes the old thread.
- **Retrieval:** keyword-overlap scoring over ~1200-char chunks (`src/chat.js`), not the FTS5 index — avoids rebuilding the `notes_fts` virtual table (FTS5 can't ALTER). Same outcome: relevant excerpts in reading order.
- **Extras:** `GET /api/notes/:id/chat` returns `{title, messages}` so the panel reopens with history; import carries `full_text` when present; export includes it automatically (spread of the row).
