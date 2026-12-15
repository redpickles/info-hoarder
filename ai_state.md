# AI Project State

## Project Overview
- Personal "info hoarder" vault (Windows, one user): paste a URL or a thought → an LLM files it (title, category, ≤10 tags, summary, 10 key points); search it back by keywords.
- Vault is one SQLite file `data/notes.db` (Data folder setting switches vaults live). Server binds `127.0.0.1:8787`. `data/` + `config.local.json` are git-ignored.

## Stack & Architecture
- Node ≥22.5, zero npm deps: `node:sqlite` (WAL, FTS5 + triggers), global `fetch`. UI hand-rolled in `public/` — classic script, no build step. Module map + capture flow in README.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags over HTTP) · `probe-reason.js`/`.bat` (reasoning probe) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- Plugins: `plugins/` (read-only) + optional `plugins-dev/`; `src/plugins.js` picks the highest version (tie -> dev), parses `@version` without executing, cached. app.js dynamic-imports the `llm-connection-manager` module.
- Config: `config.json` (committed defaults) ← `config.local.json` (git-ignored; `saveLocal()` merges patches and force-reloads config).

## Status & Constraints
- v0.2.0.3 (streaming chat replies) implemented + verified live, **uncommitted**. HEAD `6aaed0e`.
- Config is cached -> restart after any change.
- Never break: raw text is stored before the LLM runs; LLM failure → `failed` + "Re-file with LLM"; page-fetch failure keeps the link `ready` with the error in the summary. `db.requeueStale()` re-queues stuck notes.
- Caps live in `config.json`; `maxKeyPoints`/`maxBodyChars` not in Settings. Never edit `config.local.json` values without approval.
- Unsloth (measured 2026-10-18): slider 0 -> thinking off; nonzero slider -> thinking on, size knobs ignored. baseUrl `http://127.0.0.1:8888/v1`.
- Unsloth lists *downloaded* models with `loaded: true` / `status.value`; unloaded picks can be rejected unless "Switch model by request" is on. Active profile: RYZEN1700 at `http://10.0.0.35:8888`.

## Decisions & Gotchas
- LLM connection (v0.1.1.0): `activeConnection()` reads `{name, baseUrl, apiKey, model}` from the `llm` key. Settings mounts the plugin (`storage-prefix="infohoarder"`, `proxy-url="/api/llm/models"`); profiles live in browser localStorage; the plugin's event pushes the active connection to `POST /api/llm/active`, mirrored into config.local.json. `maybeSeedConnection()` seeds `<prefix>.connections` from `GET /api/llm/active`. Non-2xx -> `/api/llm/models` answers 502 `{models:[]}`.
- `chat(conn, messages, opts)` takes the connection object; no jsonMode/response_format (prompts demand JSON-only, `extractJson` lenient); `ping()` removed. `capture({input, hint})` resolves the active connection at run time; on success stores `conn.name || conn.baseUrl` in the note's `provider` column.
- Dedupe: url notes hash `urlKey` (strips `www.`/utm_/fbclid), prose hashes `textHash`; re-paste bumps `saved_count`.
- Key points: one LLM pass from source text (never the summary); budget mirrors `maxTags`.
- PATCH whitelist = note fields + `source_host`/`source_title`/`site_name`; no `status`/`error`, so `failed` clears only on the next successful re-file.
- Source link: state reads `data-src-has="1"`, not the label.
- Detail panel `min(920px, 96vw)`; summary textarea stays in DOM while hidden; `fitSummary()` runs AFTER `#detail` un-hides.
- Version lockstep: README line 3 + `package.json` together. Commit subject `v<version> <summary>`, body = bulleted file-level changes, ASCII `->`.
- API shapes: `GET /api/notes/<id>` returns the note directly; `GET /api/notes` returns `{total, items, parsed}`; PATCH needs `content-type: application/json` or `readBody` no-ops with 200.
- Reasoning budget: 0–4096 step 256, clamped; `chat()` injects `reasoning_budget` + `extra_body`. Probe-reason: puzzle at 0 vs slider; unreachable -> "PROBE INCONCLUSIVE".
- Browser tests: tabs don't hot-reload CSS/JS; `boot()` async (~1300ms); wait >=400ms after height changes. PowerShell curl mangles JSON - POST via body file; `Invoke-WebRequest` fails in non-interactive mode — use `node -e "fetch(...)"` for SSE/POST checks.

## Latest Session Delta
v0.2.0.3 (uncommitted): chat replies stream in live instead of appearing all at once.
- `src/llm.js`: `chatStream()` (SSE deltas via `onDelta`, `stream_options.include_usage`; JSON fallback if a server ignores the stream flag; reasoning-only fallback kept). `chat()` unchanged for capture/filing; body building shared via `chatBody()`.
- `src/chat.js`: `chatAboutNote(id, message, onDelta)` now streams; still persists both sides only on success.
- `server.js` `POST /api/notes/:id/chat` answers `text/event-stream` with `data:` events `{type:'delta'|'done'|'error'}`; validation errors stay plain JSON 400/404 before the stream starts; `res.on('error')` guard for client hang-ups.
- UI `sendChat()` reads the SSE stream: shimmer "Thinking…" until first token, then caret (`.msg.streaming::after`) while growing; auto-scroll stays pinned to bottom unless user scrolled up; `done` adds the tok/s · model footer. Error event removes bubble + restores the question. Non-SSE JSON answer still renders in one go.
- Verified: mock-server unit test (stream/JSON-fallback/reasoning-fallback), live LAN model round-trip (85 tok/s deltas + done), browser render + persistence after reopen. Test chat turns left in note 29's thread.
- Also (same uncommitted batch, no extra version bump): `.chat-list` bottom padding 12px -> 26px so the last message keeps clear of the input box; detail-panel Chat button switched ghost -> primary (green); Stop button halts a reply mid-stream (Send slot becomes Stop; client abort -> server `res.on('close')` -> `AbortSignal.any` upstream; partial kept + persisted with `stopped:true`, footer shows `stopped`). NOTE: `req.on('close')` fires only after the response completes — use `res.on('close')` for client-disconnect aborts.

## Immediate Next Actions
1. User commits v0.2.0.3 (streaming chat).
2. `POST /api/notes/5/reprocess` against a live model server: verify 10-bullet render + card flicker on a real transition.
3. Awaiting user decision (don't start unprompted): rail-clear widths, `maxKeyPoints` Settings row, dedupe on source edit, skip no-op PATCH, wrap long URLs, motion flicker gate, dead `promptForRetag`.