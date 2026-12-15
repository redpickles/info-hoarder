# AI Project State

## Project Overview
- Personal "info hoarder" vault (Windows, one user): paste a URL or a thought → an LLM files it (title, category, ≤10 tags, summary, 10 key points); search it back by keywords.
- Vault is one SQLite file `data/notes.db` (Data folder setting switches vaults live). Server binds `127.0.0.1:8787` only. `data/` + `config.local.json` are git-ignored.

## Stack & Architecture
- Node ≥22.5, zero npm deps: `node:sqlite` (WAL, FTS5 + triggers), global `fetch`. UI hand-rolled in `public/` — classic script, no build step. Module map + capture flow in README.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags over HTTP) · `probe-reason.js`/`.bat` (reasoning probe) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- Plugins: `plugins/` (read-only) + optional `plugins-dev/`; `src/plugins.js` picks the highest version (tie -> dev), parses `@version` without executing, cached. app.js dynamic-imports the `llm-connection-manager` module.
- Config: `config.json` (committed defaults) ← `config.local.json` (git-ignored; `saveLocal()` merges patches and force-reloads config).

## Status & Constraints
- v0.2.0.0 (chat with the LLM about a note) implemented + verified, **uncommitted**. HEAD `e5df8d6` (v0.1.1.2; plugins now committed).
- Server restarted on 8787 with new code; config is cached -> restart after any change.
- Never break: raw text is stored before the LLM runs; LLM failure → `failed` + "Re-file with LLM"; page-fetch failure keeps the link `ready` with the error in the summary. `db.requeueStale()` at startup re-queues stuck notes.
- Caps live in `config.json`; `maxKeyPoints`/`maxBodyChars` not in Settings. Never edit `config.local.json` values without approval.
- Unsloth server measured 2026-10-18: slider 0 → thinking off; any nonzero slider → thinking on, size knobs ignored (~10–12k reasoning chars). baseUrl is `http://127.0.0.1:8888/v1`.
- Unsloth lists *downloaded* models with `loaded: true` / `status.value`; unloaded picks can be rejected unless "Switch model by request" is on. Active profile: RYZEN1700 at `http://10.0.0.35:8888`.

## Decisions & Gotchas
- LLM connection (v0.1.1.0): `activeConnection()` reads `{name, baseUrl, apiKey, model}` from the `llm` key (legacy `providers` fallback until Settings is used once). Settings mounts the plugin (`storage-prefix="infohoarder"`, `proxy-url="/api/llm/models"`); profiles live in browser localStorage; the plugin's event pushes the active connection to `POST /api/llm/active`, mirrored into config.local.json (merge preserves legacy providers). `maybeSeedConnection()` seeds `<prefix>.connections` from `GET /api/llm/active`. Non-2xx -> `/api/llm/models` answers 502 `{models:[]}`.
- `chat(conn, messages, opts)` takes the connection object; no jsonMode/response_format (prompts demand JSON-only, `extractJson` lenient); `ping()` removed. `capture({input, hint})` resolves the active connection at run time; on success stores `conn.name || conn.baseUrl` in the note's `provider` column.
- Dedupe: url notes hash `urlKey` (strips `www.`/utm_/fbclid), prose hashes `textHash`; re-paste bumps `saved_count`.
- Key points: one LLM pass from source text (never the summary); budget mirrors `maxTags`.
- PATCH whitelist = note fields + `source_host`/`source_title`/`site_name`; no `status`/`error`, so `failed` clears only on the next successful re-file.
- Source link: state reads `data-src-has="1"`, not the label.
- Detail panel `min(920px, 96vw)`; summary textarea stays in DOM while hidden; `fitSummary()` runs AFTER `#detail` un-hides.
- Version lockstep: README line 3 + `package.json` together. Commit subject `v<version> <summary>`, body = bulleted file-level changes, ASCII `->`.
- API shapes: `GET /api/notes/<id>` returns the note directly; `GET /api/notes` returns `{total, items, parsed}`; PATCH needs `content-type: application/json` or `readBody` no-ops with 200.
- Reasoning budget: 0–4096 step 256, server clamps/snaps; `chat()` injects `reasoning_budget` + `extra_body`, `enable_thinking = budget>0`. Probe-reason: puzzle at 0 vs slider (slider 0 → ceiling 2048), temp 0; unreachable → "PROBE INCONCLUSIVE".
- Browser tests: tabs don't hot-reload CSS/JS; `boot()` async (~1300ms); wait ≥400ms after height changes. PowerShell curl mangles JSON — POST via body file.

## Latest Session Delta
v0.2.0.0 (uncommitted): chat with the LLM about a note.
- `full_text` column (uncapped paste/fetch, `maxContentChars` cap for urls) + `chat_messages` table; ALTER + backfill migration in `db.js`; threaded through createNote/updateNote/import; export carries it via row spread.
- `src/chat.js`: budget `maxChatChars` (config.json, 16000); whole text if it fits, else keyword-scored ~1200-char chunks in reading order; history capped 24 msgs / 6000 chars; persists only on success.
- API `GET/POST /api/notes/:id/chat`. UI: Chat button between Save edits and Delete; `.chatpanel` slides out left of detail (style.css width formula; 24px margin clears the scrollbar); Esc/close/delete close it; opening another note closes the old thread.
- Verified: migration/backfill/cascade db test, HTTP 400 paths, browser UI paths (placement, slide + fit, history render, error path). LLM round-trip unverified - LAN Unsloth 404'd. 8787 restarted with new code.

## Immediate Next Actions
1. User commits v0.2.0.0 (chat with the LLM about a note).
2. Chat round-trip against a live model server (LAN Unsloth 404'd during tests): send a question, confirm reply renders + thread persists.
3. `POST /api/notes/5/reprocess` against a live model server: verify 10-bullet render + card flicker on a real transition.
3. Awaiting user decision (don't start unprompted): rail-clear width 900–1148px; Settings row `maxKeyPoints`; dedupe re-derive on source edit; skip no-op PATCH; wrap long URLs; reduced-motion flicker gate; dead `promptForRetag` branch.