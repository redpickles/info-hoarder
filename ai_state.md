# AI Project State

## Project Overview
- Personal "info hoarder" vault (Windows, one user): paste a URL or a thought → an LLM files it (title, category, ≤10 tags, summary, 10 key points); search it back by keywords.
- Vault is one SQLite file `data/notes.db` (Settings "Data folder" switches vaults live). Server binds `127.0.0.1:8787` only. `data/` + `config.local.json` are git-ignored.

## Stack & Architecture
- Node ≥22.5, zero npm deps: `node:sqlite` (WAL, FTS5 + triggers), global `fetch`. UI hand-rolled in `public/` — classic script, no build step. Module map + capture flow in README.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags over HTTP) · `probe-reason.js`/`.bat` (reasoning probe) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- Plugins: `plugins/` (read-only) + optional `plugins-dev/`; `src/plugins.js` picks the highest version (tie → dev), parses `@version` without executing, cached. Server serves `GET /plugins/<name>/<file>`; app.js dynamic-imports the `llm-connection-manager` ES module.
- Config: `config.json` (committed defaults) ← `config.local.json` (git-ignored; `saveLocal()` merges patches and force-reloads config).

## Status & Constraints
- v0.1.1.1 (LLM connection manager + Settings X-close) implemented + verified, **uncommitted**. HEAD `f5e25f4`. `plugins/` + `src/plugins.js` untracked.
- Server restarted on 8787 with the new code; config is cached → restart after any change.
- Never break: raw text is stored before the LLM runs; LLM failure → `failed` + "Re-file with LLM"; page-fetch failure keeps the link `ready` with the error in the summary. `db.requeueStale()` at startup re-queues stuck notes.
- Caps live in `config.json`; `maxKeyPoints`/`maxBodyChars` not in Settings. Never edit `config.local.json` values without approval.
- Unsloth server measured 2026-10-18: slider 0 → thinking off; any nonzero slider → thinking on, size knobs ignored (~10–12k reasoning chars). baseUrl is `http://127.0.0.1:8888/v1`.

## Decisions & Gotchas
- LLM connection (v0.1.1.0): no provider list. `activeConnection()` returns `{name, baseUrl, apiKey, model}` from the `llm` key, falling back to legacy `providers` until Settings is used once. Settings mounts the plugin (`storage-prefix="infohoarder"`, `proxy-url="/api/llm/models"`, `allow-custom-model`, `show-model`); profiles live in browser localStorage; the plugin's `llm-connection-manager` event pushes the active connection to `POST /api/llm/active`, mirrored into config.local.json (merge preserves legacy providers).
- First-run seeding: `maybeSeedConnection()` writes `<prefix>.connections` directly (one profile from `GET /api/llm/active`), keeping the old label; legacy `base_url`/`api_key` keys are read only when `connections` is absent. Non-2xx reads as "not connected" → `/api/llm/models` answers 502 `{models:[]}` on failure.
- `chat(conn, messages, opts)` takes the connection object; no jsonMode/response_format (prompts demand JSON-only, `extractJson` lenient); `ping()` removed. `capture({input, hint})` resolves the active connection at run time; on success stores `conn.name || conn.baseUrl` in the note's `provider` column.
- Removed: `/api/providers`, `/api/models`, `/api/providers/test`; settings POST lost `defaultProvider`/`providers`; cli `--provider`; probe-reason uses `activeConnection()`.
- Dedupe: url notes hash `urlKey` (strips `www.`/utm_/fbclid), prose hashes `textHash`; re-paste bumps `saved_count`.
- Key points: one LLM pass from source text (never the summary); budget mirrors `maxTags`. `maxBodyChars` is a ceiling, in `config.json` only.
- PATCH whitelist = note fields + `source_host`/`source_title`/`site_name`; no `status`/`error`, so `failed` clears only on the next successful re-file.
- Source link: state reads `data-src-has="1"`, not the label.
- Detail panel `min(920px, 96vw)`; Summary/Key points are tabs; summary textarea stays in DOM while hidden; `fitSummary()` runs AFTER `#detail` un-hides.
- Version lockstep: README line 3 + `package.json` together. Commit subject `v<version> <summary>`, body = bulleted file-level changes, ASCII `->`.
- API shapes: `GET /api/notes/<id>` returns the note directly; `GET /api/notes` returns `{total, items, parsed}`; PATCH needs `content-type: application/json` or `readBody` no-ops with 200.
- Reasoning budget: 0–4096 step 256 (`#s-reason`/`#reason-read`); server clamps/snaps; `chat()` injects `reasoning_budget` + `extra_body`, `enable_thinking = budget>0`, `thinking_budget` when >0; logs `[llm] budget=…` per call.
- Probe-reason: same puzzle at 0 vs slider (slider 0 → ceiling 2048), temp 0, prints verdict; unreachable → "PROBE INCONCLUSIVE". `/api/probe-reason` spawns the bat detached.
- Browser tests: tabs don't hot-reload CSS/JS; `boot()` async (~1300ms); wait ≥400ms after height changes. PowerShell curl mangles JSON — POST via body file.

## Latest Session Delta
v0.1.1.0 (uncommitted): built-in LLM connection system replaced by `plugins/llm-connection-manager`.
- New: `src/plugins.js` + `GET /plugins/<name>/<file>` + `POST /api/llm/models` + `GET/POST /api/llm/active`; reworked `src/config.js`/`src/llm.js`/`src/capture.js`; frontend: `#llm-pick` button, Settings mounts the plugin, event listener mirrors the active connection, seeding keeps the label, CSS theme vars map the plugin onto the app palette; cli/probe/config/README cleaned of provider ids; version → 0.1.1.0.
- Verified: `node --check` all; live API tests (llm block, active merge, proxy 502, plugin 200); browser test — panel mounts, seeds "Unsloth Studio (local)" with key, active; only error is the expected 502 (model server down).
- Favicon: `public/favicon.svg` removed, `public/favicon.ico` added; `index.html` icon link updated to `/favicon.ico` (server MIME map already covers `.ico`). Folded into the uncommitted 0.1.1.0 batch — no version bump.
- Settings modal: X button (`.modal-x`, `data-close`) pinned top-right of the sheet; the `#modal` backdrop click-to-close listener was removed — only X / footer Close / Escape / Save dismiss it. Version → 0.1.1.1.

## Immediate Next Actions
1. User commits v0.1.1.1 (LLM connection manager + Settings X-close); add untracked `plugins/` + `src/plugins.js`.
2. `POST /api/notes/5/reprocess` against a live model server: verify 10-bullet render + card flicker on a real transition.
3. Awaiting user decision (don't start unprompted): rail-clear width 900–1148px; Settings row `maxKeyPoints`; dedupe re-derive on source edit; skip no-op PATCH; wrap long URLs; reduced-motion flicker gate; dead `promptForRetag` branch.