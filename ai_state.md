# AI Project State

## Project Overview
- Personal "info hoarder" tool (Windows, single user): paste a URL or a thought → an LLM files it (title, category, 8–15 tags, summary, key points) into a local vault; later you retrieve it by typing keywords.
- The vault is one file: `data/notes.db`. Server binds `127.0.0.1:8787` only — personal tool, never a hosted service.

## Stack & Architecture
- Node ≥22.5 (running 24.21), zero npm deps: built-in `node:sqlite` (WAL journal, FTS5 + insert/update/delete triggers) and built-in global `fetch`. UI hand-rolled.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags — talks to the server over HTTP; `INFOHOARDER_URL` overrides base) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- `src/`: `db.js` schema + FTS5 index/triggers + tags table · `search.js` query language (`kw1 kw2`, `#tag`/`tag:`, `cat:`/`in:`, `is:url`/`is:note`, `-exclude`), bm25 weights (12,6,1,8,3) + freshness boost, `relatedNotes` · `capture.js` queue + dedupe + LLM filing · `fetchpage.js` readable-text extraction (GitHub repo links fetch the README via API/raw) · `llm.js` OpenAI-compatible client + friendly errors · `prompts.js` filing prompts (14 seed categories, LLM may invent new ones) · `config.js` layering · `util.js` helpers.
- Data flow: paste → link? → fetch page → readable text → LLM → {title, category, tags, summary, key_points} → SQLite + FTS5, status `ready`. Plain notes skip the fetch.
- Config layering: `config.json` (committed defaults) ← `config.local.json` (git-ignored, real keys; Settings writes there).

## Status & Constraints
- Fully working end-to-end (verified 2026-10-13): vault has 5 notes, all `ready`, 0 `failed`/`processing`. No known bugs.
- Capture must never lose the paste: raw text is stored immediately; LLM failure → status `failed` + UI "Re-file with LLM" (re-runs with the provider selected in the top bar). Page-fetch failure keeps the link as `ready` with the error in the summary.
- On startup `db.requeueStale()` re-queues notes stuck in `processing` from a previous crash.
- Hard limits: `maxContentChars` 14000, `maxTags` 16, `maxParallel` clamped 1–4, LLM timeout 240 s, request body 8 MB, bind 127.0.0.1 only.

## Decisions & Gotchas
- Dedupe: bare links use `urlKey` (strips `utm_`/`fbclid`/`ref`/`si`… junk); prose uses `textHash`. Re-paste bumps `saved_count`, no clone. A paste that is mostly links (prose < 40 chars) becomes one note per link, max 6; after a redirect a bare-link note adopts the canonical URL's hash unless it collides (`canonicalHashFor`).
- Thinking models: 4000-token budget; if no usable JSON comes back, retry once with half the page text (only when prompt > 4000 chars). `extractJson` keeps the largest top-level object and repairs truncated tails.
- `jsonMode:true` sends `response_format` — only for servers that support it; otherwise the app parses JSON out of prose. Active config: defaultProvider `unsloth` @ `http://10.0.0.35:8888/v1`, model `bartowski/FrogNano-4B-2609-GGUF`, jsonMode false; lmstudio model `qwen3.5-4b`.
- `llm.js` falls back to `reasoning_content` when `content` is empty (some local servers).
- Tags normalized lowercase-hyphen ≤32 chars; categories freeform lowercase.
- `README.md` (v0.1.0.0.1) is the full user + architecture doc — link to it, don't duplicate. Keyboard: `i` capture · `/` search · `p` clipboard · `Ctrl+Enter` save · `Esc` close.

## Latest Session Delta
- Doc-only session: verified every claim in `README.md` and `ai_state.md` against the code; no app code changed.
- Rewrote `ai_state.md` from the old 4-section layout into the standard 6-section template.
- README: added the missing `cli.js` row to the Files table and documented `node cli.js tags` + `--provider` flag (verified in `cli.js`).
- Queried the vault: 5 notes, all `ready` — dropped the stale "re-file failed notes" next action.
- Recorded new gotchas: `requeueStale()` on startup, `reasoning_content` fallback, fetch-fail (`ready`) vs LLM-fail (`failed`) split.

## Immediate Next Actions
1. No open feature requests — await a new task before touching code.
2. If provider config drifts, test via `POST /api/providers/test {"provider":"unsloth"}` or UI Settings "Test"; confirm baseUrl `http://10.0.0.35:8888/v1` still matches the running Unsloth Studio instance.
3. Version strings differ (`package.json` "1.0.0" vs README "Version 0.1.0.0.1") — harmless; align only if the user bumps the version.
