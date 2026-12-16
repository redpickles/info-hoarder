# AI Project State

## Project Overview
- Personal "info hoarder" vault (Windows, one user): paste a URL or a thought → an LLM files it (title, category, ≤10 tags, summary, 10 key points); search it back by keywords.
- Vault is one SQLite file `data/notes.db` (Data folder setting switches vaults live). Server binds `127.0.0.1:8787`. `data/` + `config.local.json` are git-ignored.

## Stack & Architecture
- Node ≥22.5, zero npm deps: `node:sqlite` (WAL, FTS5 + triggers), global `fetch`. UI hand-rolled in `public/` — classic script, no build step. Module map + capture flow in README.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags over HTTP) · `probe-reason.js`/`.bat` (reasoning probe) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- Plugins: `plugins/` (read-only) + optional `plugins-dev/`; `src/plugins.js` picks the highest version (tie -> dev), parses `@version` without executing, cached.
- Config: `config.json` (committed defaults) ← `config.local.json` (git-ignored; `saveLocal()` merges patches and force-reloads config).

## Status & Constraints
- v0.2.4.2 uncommitted (scroll-to-top pill + one-click retry badge); last commit `remove bookmarklet feature`.
- Config is cached -> restart after any change.
- Never break: raw text stored before the LLM runs; LLM failure -> `failed` + clickable "needs a retry" badge / "Re-file with LLM"; page-fetch failure keeps the link `ready` with the error in the summary. `db.requeueStale()` re-queues stuck notes.
- Caps live in `config.json`; `maxKeyPoints`/`maxBodyChars` aren't in Settings. Never edit `config.local.json` without approval.
- Unsloth: slider 0 -> thinking off; nonzero slider -> thinking on, size knobs ignored. Lists downloaded models; unloaded picks rejected unless "Switch model by request" is on. Active profile: RYZEN1700 at `http://10.0.0.35:8888/v1`.

## Decisions & Gotchas
- LLM connection: `activeConnection()` reads `{name, baseUrl, apiKey, model}` from the `llm` key. The plugin keeps profiles in browser localStorage and pushes the active connection to `POST /api/llm/active`, mirrored into config.local.json; `maybeSeedConnection()` seeds from `GET /api/llm/active`. Non-2xx -> 502 `{models:[]}`.
- `chat(conn, messages, opts)` takes the connection object; no jsonMode/response_format (prompts demand JSON-only, `extractJson` lenient). `capture({input, hint})` resolves the active connection at run time; success stores `conn.name || conn.baseUrl` in the note's `provider`.
- Dedupe: url notes hash `urlKey` (strips `www.`/utm_/fbclid), prose hashes `textHash`; re-paste bumps `saved_count`. Key points: one LLM pass from source text (never the summary).
- Discussion Points: second focused pass (`promptForDiscussion`) over `full_text` stores `{present, themes[{theme,quotes[]}], consensus}` in the `discussion_points` JSON column; failure never breaks filing. Note stays `processing` until the pass ends (single final patch sets `ready` + disc) -> animated "Analyzing…" (`.d-analyzing`) while filing.
- PATCH whitelist = note fields + `source_host`/`source_title`/`site_name`; no `status`/`error`, so `failed` clears only on the next successful re-file.
- Source link: state reads `data-src-has="1"`, not the label.
- Detail panel `min(920px, 96vw)`; summary textarea stays in DOM while hidden; `fitSummary()` runs AFTER `#detail` un-hides.
- Version lockstep: README line 3 + `package.json` together.
- Suggested commit messages: ONE plain imperative line, no `v<version>` prefix, no body (user's format, e.g. `add font size slider that scales text only`).
- API shapes: `GET /api/notes/<id>` returns the note directly; `GET /api/notes` returns `{total, items, parsed}`; PATCH requires `content-type: application/json`.
- Reasoning budget: 0–4096 step 256, clamped; `chat()` injects `reasoning_budget` + `extra_body`. Probe-reason.js compares puzzle answers at 0 vs slider.
- Browser tests: tabs don't hot-reload CSS/JS; `boot()` async (~1300ms); wait >=400ms after height changes. PowerShell curl mangles JSON — use `node -e "fetch(...)"` for SSE/POST checks.

## Latest Session Delta
v0.2.1.0 (committed b6c420a): web search in chat.
- `src/websearch.js` (new): probe cache per (baseUrl, model), dialect A/B field sets (never both), dated system note, `\u0001` marker + evidence helpers. `src/llm.js`: `chatStream` = probe -> search attempt -> 400-replay cascade (memoized) -> toolless replay of empty searched turns.
- Evidence = only server-authored signals: dialect-A `event:`/`:`-comment lines matching /tool/ (Unsloth emits `: tool-heartbeat`), dialect-B `event:"result",ok`, prompt-token jump. Model claims never count. Marker rides the SSE delta text, stripped in `public/app.js`; `searched` persists in reply meta JSON (old chats load untouched).
- UI: globe toggle (`localStorage` `infohoarder.webSearch`, default off); `.search-chip` on proven searches. `server.js` passes `webSearch`/`forceSearch`; SSE headers `no-cache, no-transform` + `x-accel-buffering: no`.
- Gotchas: token-jump detector is diluted by big note context — the comment/event-line detector is what fires on Unsloth. The 4B model sometimes answers from memory anyway; searched:false then is correct, not a bug. No API deletes chat messages — e2e tests leave a message pair in note 49's thread.
- Verified: 29/29 unit checks (`%TEMP%\opencode\ws-test.mjs`); live Unsloth -> searched:true, real results. UI globe/chip not browser-verified yet.
- v0.2.1.1 (committed): borderless chip (no 🌐), borderless/smaller/gray globe — emoji graying needs `filter: grayscale(1)`; plain `<button>` keeps the UA border unless `border: none`.
- v0.2.1.2 (uncommitted): global keydown handler checks `e.composedPath()` for INPUT/TEXTAREA/SELECT, not `document.activeElement` — plugin inputs sit in an open shadow root where activeElement is the host, so "/" used to hijack focus to `#search` (verified in browser).
- v0.2.1.3 (uncommitted): `apiBase()` in `src/llm.js` strips trailing slashes and appends missing `/v1`; `chatUrl` + `modelsUrl` share it, so base URLs with or without `/v1` both work (verified: stubbed fetch -> `/v1/chat/completions`; live `listModels` -> 13 models both forms). Needs server restart.
- v0.2.2.0 (uncommitted): Settings font-size slider (80-150%, step 5%) scales TEXT ONLY via `:root --fs` — all style.css font sizes are `calc(px * var(--fs))` (incl. the two `font:` shorthands); spacing/controls stay fixed (zoom was rejected: it scaled the whole UI). Applied live, persisted in localStorage `infohoarder.fontScale` (browser-only; absent/invalid = 100%), ↺ resets. Plugin inputs keep their own sizes (plugins/ read-only). Verified in browser.
- v0.2.2.0 cont. (uncommitted): ↺ reset icons beside Temperature/Max tags/Max page chars/Parallel jobs/Reasoning budget (same line, after the input). Defaults live in `DEFAULTS` in `src/config.js` (single source), exposed as `defaults` in `GET /api/settings`; buttons carry `data-default`. Verified in browser (server restarted).
- v0.2.3.0 (uncommitted): Source URL box above the main capture input (`#source-url`). `POST /api/capture` accepts `sourceUrl`; `capture()` normalizes it (scheme-less -> `https://`, spaces rejected) via `normalizeSource` in `src/capture.js`. Top-line bare-URL source parsing removed (`bareUrlLine`/`LINE_URL_RE` deleted from `src/util.js`). Text note takes `source_url` from the box; source-only = url-note path (fetch + dedupe by urlKey). At least one box required. 13/13 scratch tests (`%TEMP%\opencode\source-url-test.mjs`, temp db).
- v0.2.4.0 (uncommitted): bookmarklet feature removed entirely — `/bookmarklet` page, `/api/bookmarklet`, Settings section + copy handler, `saved=1` toast, README line. Any saved browser bookmark pointing at `/bookmarklet` is now dead (user told to delete it). Verified: grep clean, `node --check` ok, live 404 on `/api/bookmarklet`.
- v0.2.4.1 (uncommitted): scroll-to-top pill (`#to-top`, fixed bottom-center, ghost style, radius 999px, wide chevron SVG — no text). Shows when `scrollY >= innerHeight` (passive scroll listener in `public/app.js`); smooth-scrolls to top on click. Static files -> no server restart needed, just refresh.
- v0.2.4.2 (uncommitted): failed card badge is now `<button class="badge failed retry" data-reprocess>` — one-click re-file from the list via the existing global handler; `processing` stays a plain span. `.badge.retry` gets cursor + hover tint. Browser-verified on note 55: click -> processing -> attempt ran -> failed again (Unsloth at 10.0.0.35:8888 unreachable, connection issue not UI) -> badge back.

## Immediate Next Actions
1. Browser check: Source URL box capture flow (restart server first).
2. Browser check: globe toggle persistence + chip rendering on a searched turn.
2. Old notes read "Not analyzed yet" for Discussion Points until re-filed.
4. Awaiting user decision (don't start unprompted): rail-clear widths, `maxKeyPoints` Settings row, dedupe on source edit, skip no-op PATCH, wrap long URLs, motion flicker gate, dead `promptForRetag`.