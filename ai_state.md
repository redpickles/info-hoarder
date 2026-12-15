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
- v0.2.0.5 (source URL only for bare links) implemented + verified, **uncommitted**. v0.2.0.4 batch committed by user.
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
v0.2.0.5 (uncommitted): SOURCE URL is only claimed for bare-link pastes.
- `src/capture.js` text branch: `source_url: null`, `source_host: ''`, dedupe key = `textHash(text)` (the old `urls[0]` attach and the dead `urlKey` fallback removed). Links stay in the body; no page fetch for prose notes (unchanged).
- Bare-link branch unchanged: essentially-URL pastes (prose < 40 chars) still get `source_url`, fetch the page, dedupe by `urlKey`.
- Verified live: prose+URL paste -> note 34 `source_url` null, UI shows "SOURCE [Add]", LLM filed fine; bare link -> note 35 keeps source. Test notes deleted via the inline-confirm Delete (first real exercise of the delete path). README one-box bullet updated; version 0.2.0.5.

v0.2.0.4 (committed by user): inline delete confirm + gear-icon Settings button.
- Delete: first click arms it ("Confirm?", danger style); second click deletes; any click outside or a 4s timeout disarms. `disarmDelete()` + `delArmTimer` in `public/app.js`; the click handler disarms on non-armed clicks.
- Settings: `#btn-settings` in `index.html` is a ghost button with an inline SVG gear (Feather-style, stroke currentColor) + `title`/`aria-label`; `button.icon` CSS keeps it square. Click handler unchanged.
- Verified in browser: arm/disarm/timeout; gear renders (38x36), modal opens and closes.
- Capture rule tightened: only a paste that is essentially a bare link gets `source_url`; prose + URL no longer claims the first URL as SOURCE (both go empty, URL stays in the body). `src/capture.js` text branch sets `source_url: null`, dedupes by `textHash`. Verified: prose+URL note has null source + "SOURCE [Add]"; bare link keeps source; delete path exercised on real notes (test notes 34/35 removed).

## Immediate Next Actions
1. User commits v0.2.0.5 (bare-link-only SOURCE URL).
2. `POST /api/notes/5/reprocess` against a live model server: verify 10-bullet render + card flicker on a real transition.
3. Awaiting user decision (don't start unprompted): rail-clear widths, `maxKeyPoints` Settings row, dedupe on source edit, skip no-op PATCH, wrap long URLs, motion flicker gate, dead `promptForRetag`.