# AI Project State

## Project Overview
- Personal "info hoarder" vault (Windows, one user): paste a URL or a thought → an LLM files it (title, category, ≤10 tags, summary, 10 key points) into a local vault; you get it back by typing keywords.
- The vault is one SQLite file, `data/notes.db` (Settings "Data folder" switches vaults live). Server binds `127.0.0.1:8787` only — personal tool, never hosted. `data/` and `config.local.json` are git-ignored.

## Stack & Architecture
- Node ≥22.5 (running 24.21), zero npm deps: built-in `node:sqlite` (WAL, FTS5 + triggers) and global `fetch`. UI hand-rolled in `public/`; module map and capture flow are in README.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags over HTTP; `INFOHOARDER_URL` overrides base) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- Config: `config.json` (committed defaults) ← `config.local.json` (git-ignored real values; `saveLocal()` rewrites the whole file, so 4 scalars sit in both as byte-identical no-ops).

## Status & Constraints
- Vault has 19 notes (ids to 20); note #5 is `status: failed` (provider unreachable) — filing intact, UI offers "Re-file with LLM".
- Server is NOT running now (no listener on 8787) — relaunch `start-info-hoarder.bat` first.
- Never break: a capture is never lost (raw text stored before the LLM runs; LLM failure → `failed` + retry; page-fetch failure keeps the link `ready` with the error in the summary). Startup `db.requeueStale()` re-queues notes stuck `processing`.
- Caps live in `config.json` (values in README); `maxKeyPoints` and `maxBodyChars` are not exposed in Settings. Never edit `config.local.json` values (keys, baseUrls) without approval.
- Provider `unsloth` @ `http://10.0.0.61:8888/v1` was DOWN on 2026-10-14 (`fetch failed` on `/v1/models` = connection refused); an earlier session recorded `10.0.0.35` — re-confirm before trusting either.

## Decisions & Gotchas
- Dedupe: url notes hash `urlKey` (`src/util.js` L77 — strips `www.` and `utm_`/`fbclid` junk), prose hashes `textHash`; re-paste bumps `saved_count`.
- Key points: one LLM pass with the summary, from source text (never the summary). Budget mirrors `maxTags` — config key + prompt rule + `capture.js` slice cap, no display cap in `public/app.js`. "up to 10" was only a ceiling (the 4B model returned 7), so RULES now demand "10 bullets … never pad, never repeat another bullet" — still untested on a real filing.
- `maxBodyChars` is a ceiling, not a target: shorter text is stored verbatim with no ` […]`. It lives in `config.json`, never local (local has no such key).
- `loadConfig()` caches (`let cfg = null`) → restart for any config/code change: kill the port-8787 listener (`Get-NetTCPConnection -LocalPort 8787 -State Listen` → `Stop-Process`), then relaunch `start-info-hoarder.bat` (it self-skips while a listener exists).
- PATCH whitelist `server.js` L187-194 = title/summary/body/category/source_url/pinned/key_points/tags + `source_host`/`source_title`/`site_name` (added this session); no `status`/`error`, so a `failed` flag clears only on the next successful re-file.
- Source link: state read from `data-src-has="1"`, never the label (a bare attribute reads back as `''`, falsy). The box is absent from the DOM until clicked; clicking swaps the `.d-src` line in place for `.d-srcedit` (input prefilled from `data-src-url` + `Update`/`Cancel`). `Update` normalises a missing scheme to `https://` and clears `source_host`/`source_title`/`site_name`; empty box: `Edit` clears, `Add` refuses with a toast. `Cancel` sends no request and re-renders from the server.
- Filed-card celebration: trigger is a queue diff in `pollQueue` — an id in `/api/queue` last poll (`state.wasPending`) but absent now just finished (`findPending` selects `status IN ('processing','failed')`, so processing → failed never lights up). `cardHtml` adds class `filed` only while `status === 'ready'` AND `Date.now() - filedAt < 8000` (covers `findPending`'s `LIMIT 50`). The list is rebuilt with `innerHTML`, so an inline `animation-delay:-<elapsed>ms` resumes the same run. CSS `.card.filed { animation: filed-flicker 8s linear 1 }`: white `rgba(255,255,255,a)` stops at uneven offsets over 0→37.5% (3s), then one stop at 100% back to `--line` #2e333b; `border-color` only, no box-shadow.
- Detail panel: `.detail` width `min(920px, 96vw)` — don't add another auto-scale mechanism. Summary/Key points are a tab strip (one visible at a time); the summary textarea stays in the DOM while hidden so Edit and the `change` autosave still read `.value`. `fitSummary()` must run AFTER `#detail` loses `hidden`, else it measures `scrollHeight = 0` and pins the box to 2px.
- Version lockstep: README line 3 and `package.json` bump together. Commit convention: subject `v<version> <summary>`, body = bulleted file-level changes, ASCII `->`. HEAD `0e5dd14 v0.1.0.9 Filing-complete card glow`.
- API shapes: `GET /api/notes/<id>` returns the note directly (not wrapped); `GET /api/notes` returns `{total, items, parsed}` and omits `body`/`raw_input`. A hand-written PATCH must send `content-type: application/json` or `readBody` treats it as form data and silently no-ops with a 200.
- Browser tests: a tab does NOT hot-reload `style.css`/`app.js`; `boot()` is async (wait ~1300ms); `getComputedStyle` in the same frame as a height change returns the transition start value — wait ≥400ms.

## Latest Session Delta
- Detail panel widened `min(620px, 96vw)` → `min(920px, 96vw)`; Summary/Key points became a tab strip; summary box auto-fit scrollbar-free (`fitSummary`).
- `maxKeyPoints: 10` (`config.json` + `capture.js` slice + `prompts.js` RULES); `maxBodyChars` 4096 → 8192.
- `Edit` → `Save edits`; source line became `Source [Edit]`/`[Add]` with an on-demand box; `server.js` PATCH whitelist gained `source_host`/`source_title`/`site_name`.
- Filed-complete card animation: queue-diff trigger + `@keyframes filed-flicker` — white flicker, no glow (rainbow and glow dropped after feedback).
- Docs: README rewritten (tab strip, source box, key points, 8192 cap, "Filing done"); version 0.1.0.8 → 0.1.0.9 in README + `package.json`; the user committed it as `0e5dd14`.

## Immediate Next Actions
1. Provider is down: confirm the Unsloth Studio address (`10.0.0.61:8888` vs the `10.0.0.35` an earlier session recorded), then `POST /api/notes/5/reprocess` and verify 10 bullets render and the card flickers on a real pending→ready transition.
2. Only `ai_state.md` is dirty — `0e5dd14` shipped without it; commit it with the next release or now, per the user's call.
3. Awaiting user decision (do not start unprompted): rail-clearing width for 900–1148px viewports; Settings row for `maxKeyPoints`; re-derive the dedupe key on a source edit; skip the no-op PATCH in "Save edits"; wrap long URLs in the source box; reduced-motion gate for the flicker; dead `promptForRetag` branch (`capture.js` L159).
