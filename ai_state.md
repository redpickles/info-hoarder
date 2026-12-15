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
- v0.2.0.12 uncommitted (alternating quote border colors). v0.2.0.10/v0.2.0.11 committed by user.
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
- Discussion Points: a second focused pass (`promptForDiscussion`) over `full_text` stores `{present, themes[{theme,quotes[]}], consensus}` in the `discussion_points` JSON column; failure never breaks the filing. The note stays `processing` until the pass finishes (single final patch sets `ready` + disc), so the tab shows an animated "Analyzing…" (`.d-analyzing`, reuses `msg-shimmer`) while filing. Detail tabs: Summary / Key points / Discussion points.
- PATCH whitelist = note fields + `source_host`/`source_title`/`site_name`; no `status`/`error`, so `failed` clears only on the next successful re-file.
- Source link: state reads `data-src-has="1"`, not the label.
- Detail panel `min(920px, 96vw)`; summary textarea stays in DOM while hidden; `fitSummary()` runs AFTER `#detail` un-hides.
- Version lockstep: README line 3 + `package.json` together. Commit subject `v<version> <summary>`, body = bulleted file-level changes, ASCII `->`.
- API shapes: `GET /api/notes/<id>` returns the note directly; `GET /api/notes` returns `{total, items, parsed}`; PATCH needs `content-type: application/json` or `readBody` no-ops with 200.
- Reasoning budget: 0–4096 step 256, clamped; `chat()` injects `reasoning_budget` + `extra_body`. Probe-reason: puzzle at 0 vs slider; unreachable -> "PROBE INCONCLUSIVE".
- Browser tests: tabs don't hot-reload CSS/JS; `boot()` async (~1300ms); wait >=400ms after height changes. PowerShell curl mangles JSON - POST via body file; `Invoke-WebRequest` fails in non-interactive mode — use `node -e "fetch(...)"` for SSE/POST checks.

## Latest Session Delta
v0.2.0.6 (superseded in v0.2.0.11): `Source:` header claim. Current rule: a paste's first non-empty line being a single bare URL claims it as source (`bareUrlLine` in `src/util.js`); no `Source:` prefix; a URL after text claims nothing. Kind stays `note`, dedupe stays `textHash`.

v0.2.0.7 (this session): Discussion Points tab in the detail panel, right after Key points.
- `src/prompts.js`: `promptForDiscussion(text)` -> strict `{present, themes[{theme,quotes[]}], consensus}`; single-author text -> `present:false`.
- `src/db.js`: `discussion_points` column (ALTER migration + parse in `rowToNote` + stringify in `updateNote`).
- `src/capture.js`: after filing, second pass `analyzeDiscussion(note.full_text)` -> `normalizeDiscussion` -> stored; wrapped in try/catch so a failure never marks the note failed.
- `server.js`: PATCH accepts `discussion_points`; import carries it.
- `public/app.js` + `style.css`: third tab "Discussion points" renders themes + blockquote quotes + consensus, else "No discussions were detected." (null -> "Not analyzed yet.").
- Verified: `node --check` clean; DB round-trip + render-branch tests pass. Live pass verified end-to-end (test note #41 -> present:true, 4 themes with verbatim quotes, consensus; deleted). Server restarted via launcher to run the migration; connection RYZEN1700 reachable.

v0.2.0.8 (this session): animated "Analyzing…" in the Discussion tab while a note files.
- `src/capture.js`: filing fields saved without `status:'ready'`; note stays `processing` through the discussion pass, final patch sets `ready` (+ disc when found). Failure -> `ready`, disc NULL.
- `public/app.js`: `n.status === 'processing'` -> `<span class="d-analyzing">Analyzing…</span>` instead of "Not analyzed yet.".
- `public/style.css`: `.d-analyzing` = chat "Thinking…" shimmer (same gradient + `msg-shimmer` keyframes).
- Queue/badge now counts discussion time as filing (note is pending until the whole pass finishes) — intended.

v0.2.0.9/v0.2.0.10 (this session): `.d-quote` border-left thinned 3px -> 2px -> 1px (user: still "loud" at 2px); corner radius kept.

v0.2.0.11 (this session): source detection revised — `Source:` prefix removed; a paste whose first non-empty line is a single bare URL claims it (`src/util.js` `bareUrlLine`, `src/capture.js` lead-line check). Verified via node one-liner: URL-first claims (www normalized to https), URL-after-text/`Source:`-prefix/mixed-line -> null.

v0.2.0.12 (this session): Discussion quotes alternate border colors — `--accent-3: #83c0df` + `.d-quote.alt` in style.css; app.js counter runs across all themes so alternation never resets per theme.

## Immediate Next Actions
1. User commits v0.2.0.12 (alternating quote border colors).
2. The 16 existing notes predate the feature, so Discussion Points reads "Not analyzed yet" until each is re-filed (new filings populate automatically).
3. Awaiting user decision (don't start unprompted): rail-clear widths, `maxKeyPoints` Settings row, dedupe on source edit, skip no-op PATCH, wrap long URLs, motion flicker gate, dead `promptForRetag`.