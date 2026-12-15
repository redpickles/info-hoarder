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
- v0.2.0.4 (inline delete confirm) implemented + verified, **uncommitted**. HEAD = stop-button commit; 0.2.0.3 batch committed by user.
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
v0.2.0.3 (committed by user): chat replies stream in live instead of appearing all at once.
- `src/llm.js`: `chatStream()` (SSE deltas via `onDelta`, `stream_options.include_usage`, `AbortSignal.any` with the Stop signal; JSON fallback if a server ignores the stream flag; reasoning-only fallback kept). `chat()` unchanged for capture/filing; body building shared via `chatBody()`.
- `src/chat.js`: `chatAboutNote(id, message, onDelta, signal)` streams; persists both sides on success, and a user-stopped partial as `stopped: true`.
- `server.js` `POST /api/notes/:id/chat` answers `text/event-stream` with `data:` events `{type:'delta'|'done'|'error'}`; validation errors stay plain JSON 400/404; `res.on('close')` aborts the upstream generation on Stop/hang-up (NOTE: `req.on('close')` fires only after the response completes — useless for early abort).
- UI: shimmer "Thinking…" until first token, caret while streaming, Send slot becomes Stop, `stopped` footer, auto-scroll pinned to bottom unless user scrolled up; closing the panel mid-reply aborts.
- Also in that commit: `.chat-list` bottom padding 26px; detail Chat button green (primary); verified live (deltas streamed, stop halts at the model, partial persisted). Test chat turns left in note 29's thread.

v0.2.0.4 (uncommitted): Delete confirm moved from the native popup to the button itself; Settings button is now an icon-only gear.
- Delete: first click arms it ("Confirm?", danger style); second click deletes; any click outside or a 4s timeout disarms. `disarmDelete()` + `delArmTimer` in `public/app.js`; the click handler disarms on non-armed clicks.
- Settings: `#btn-settings` in `index.html` is a ghost button with an inline SVG gear (Feather-style, stroke currentColor) + `title`/`aria-label`; `button.icon` CSS keeps it square. Click handler unchanged.
- Verified in browser: arm/disarm/timeout; gear renders (38x36), modal opens and closes. Delete path itself unchanged (not exercised on real notes).

## Immediate Next Actions
1. User commits v0.2.0.4 (inline delete confirm).
2. `POST /api/notes/5/reprocess` against a live model server: verify 10-bullet render + card flicker on a real transition.
3. Awaiting user decision (don't start unprompted): rail-clear widths, `maxKeyPoints` Settings row, dedupe on source edit, skip no-op PATCH, wrap long URLs, motion flicker gate, dead `promptForRetag`.