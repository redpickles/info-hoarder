# AI Project State

## Project Overview
- Personal "info hoarder" tool (Windows, single user): paste a URL or a thought → an LLM files it (title, category, up to 10 tags, summary, key points) into a local vault; later you retrieve it by typing keywords.
- The vault is one file: `data/notes.db` (or Settings "Data folder" → `dataDir` config key; folder + blank vault auto-created, hot-swapped live). Server binds `127.0.0.1:8787` only — personal tool, never a hosted service. `data/` and `config.local.json` are git-ignored.

## Stack & Architecture
- Node ≥22.5 (running 24.21), zero npm deps: built-in `node:sqlite` (WAL journal, FTS5 + insert/update/delete triggers) and built-in global `fetch`. UI hand-rolled.
- Entrypoints: `server.js` (HTTP API + static UI, `npm start`) · `cli.js` (save/find/tags — talks to the server over HTTP; `INFOHOARDER_URL` overrides base) · `start-info-hoarder.bat` / `stop-info-hoarder.bat`.
- `src/`: `db.js` schema + FTS5 index/triggers + tags table · `search.js` query language (`kw1 kw2`, `#tag`/`tag:`, `cat:`/`in:`, `is:url`/`is:note`, `-exclude`), bm25 weights (12,6,1,8,3) + freshness boost, `relatedNotes` · `capture.js` queue + dedupe + LLM filing · `fetchpage.js` readable-text extraction (GitHub repo links fetch the README via API/raw) · `llm.js` OpenAI-compatible client + friendly errors · `prompts.js` filing prompts (14 seed categories, LLM may invent new ones) · `config.js` layering · `util.js` helpers.
- Data flow: paste → bare link? → fetch page → readable text → LLM → {title, category, tags, summary, key_points} → SQLite + FTS5, status `ready`. Only a bare-link paste (prose < 40 chars) fetches; text that merely contains URLs is filed as a `note` with the link kept as `source_url`, never retrieved.
- Config layering: `config.json` (committed defaults) ← `config.local.json` (git-ignored, real keys; Settings writes there).

## Status & Constraints
- Fully working end-to-end (verified 2026-10-13): vault has 5 notes, all `ready`, 0 `failed`/`processing`. No known bugs.
- Capture must never lose the paste: raw text is stored immediately; LLM failure → status `failed` + UI "Re-file with LLM" (re-runs with the provider selected in the top bar). Page-fetch failure keeps the link as `ready` with the error in the summary.
- On startup `db.requeueStale()` re-queues notes stuck in `processing` from a previous crash.
- Hard limits: `maxContentChars` 14000, `maxTags` 10 (was 16; raised in both `config.json` and `config.local.json`), `maxBodyChars` 4096, `maxParallel` clamped 1–4, LLM timeout 240 s, request body 8 MB, bind 127.0.0.1 only.

## Decisions & Gotchas
- Dedupe: bare links use `urlKey` (strips `utm_`/`fbclid`/`ref`/`si`… junk); prose uses `textHash`. Re-paste bumps `saved_count`, no clone. A paste that is mostly links (prose < 40 chars) becomes one note per link, max 6; after a redirect a bare-link note adopts the canonical URL's hash unless it collides (`canonicalHashFor`).
- Thinking models: 4000-token budget; if no usable JSON comes back, retry once with half the page text (only when prompt > 4000 chars). `extractJson` keeps the largest top-level object and repairs truncated tails.
- `jsonMode:true` sends `response_format` — only for servers that support it; otherwise the app parses JSON out of prose. Active config: defaultProvider `unsloth` @ `http://10.0.0.61:8888/v1` (disk value as of 2026-10-14; earlier sessions recorded `10.0.0.35` — the network address drifts, re-confirm before trusting either), model `bartowski/FrogNano-4B-2609-GGUF`, jsonMode false; lmstudio model `qwen3.5-4b`.
- `llm.js` falls back to `reasoning_content` when `content` is empty (some local servers).
- Tags normalized lowercase-hyphen ≤32 chars; categories freeform lowercase.
- `README.md` (v0.1.0.5, matching `package.json`) is the full user + architecture doc — link to it, don't duplicate. Keyboard: `i` capture · `/` search · `p` clipboard · `Ctrl+Enter` save · `Esc` close.

## Latest Session Delta
- Fixed zero-tag notes (note #5 filed with `tags: []`): the 4B model ignored the "8–15 tags" rule and the merged-list emptiness check never retried because the existing category masked the gap.
- `prompts.js`: added `promptForTags()` — narrow tags-only prompt, tiny `{"tags":[…]}` shape; small models comply where the full filing prompt fails.
- `capture.js`: dedupe LLM tags separately (`llmTags`); if the LLM itself returned no usable tags, retry once with `promptForTags` (keyed on `llmTags`, not the merged list); final merge unchanged; a failed retry never demotes a good filing.
- Restarted the server (kill port-8787 listener, relaunch via `start-info-hoarder.bat`) and re-filed note #5 via `POST /api/notes/5/reprocess` → 13 tags (`rpg-development`, `z-fighting`, `game-engine`…).
- Body cap: pastes/page text over `maxBodyChars` (config key, 4096) are stored near-verbatim condensed via `util.condense()` — sentence-boundary cut + ` […]` marker, never paraphrases; `raw_input` is condensed the same way (long pastes are overwritten by the condensed version, so raw input and filed text never diverge for pastes).
- Fetch rule: only bare-link pastes fetch a page now; mixed text-with-URLs is filed `kind: 'note'` (link kept as `source_url`, not retrieved) — one-line change in `capture.js` else-branch. Verified: mixed paste stayed `note` with empty `source_title`; bare `https://example.com` fetched (`Example Domain`). Test notes deleted.
- README: updated "One box" + flow diagram for the fetch rule, and the raw-input bullet for the 4096-char body condensation.
- Raw input no longer keeps full pastes: `capture.js` stores `condense(text)` in `raw_input` at both createNote sites, so for pastes `raw_input === body` and the UI collapses to one text section ("Raw text"); URL captures keep raw=URL + "Filed text" (page text) — not redundant. Existing vault notes #7/#11 migrated (`raw_input = body` where raw > 4096, kind=note).
- Dropped `apiKeyEnv` everywhere (UI field, config keys, resolveProvider env lookup, `needsKey`, error text, startup log) — keys now only live in git-ignored `config.local.json`; provider test passes with direct `apiKey`.
- Data folder setting: `dataDir` config key; `server.dbPath()` resolves it (falls back to `db` key), used at startup and in Settings POST which hot-swaps the vault (`db.init` re-open; now closes the old `DatabaseSync` handle — Windows kept the file locked otherwise). UI row `s-data` + switched-toast. Verified: switched to `data-test` (blank vault created, 0 notes), switched back (9 notes), test folder deleted. `data/` git-ignored + untracked.
- Tag budget: up to 10 per note now — `maxTags` 16→10 in both configs (local overrides committed), prompt RULES + `promptForTags` say "up to 10, most relevant first, drop marginal". Verified: fresh capture filed exactly 10 relevant tags (test note deleted).
- UI tag rail decluttered (`public/app.js renderRails`): shows top 16 tags by count (40 when the filter box has text), always includes active filter tags, rest summarized as `+N more — type above to filter`. Verified in browser (177 tags → 16 shown + hint).
- Docs aligned (2026-10-14): `package.json` version `1.0.0` → `0.1.0.4` to match README "Version 0.1.0.4" (README had already been bumped from `0.1.0.0.1`); README terminal instructions `cd` path corrected to the real workspace root `D:\_Apps\info-hoarder` (was `D:\Han\Apps\Office\info-hoarder`). `start-info-hoarder.bat` needed no change — it uses `%~dp0`. `package.json` still parses (`node -p` check).
- README stale lines fixed: removed the `UNSLOTH_API_KEY` export clause (grep showed that string exists only in README — no code reads it, `apiKeyEnv` was dropped), and "8–15 tags" → "up to 10 tags, most relevant first" to match `maxTags` 10 + prompt RULES. Provider config deliberately untouched.
- Version bumped to 0.1.0.5 in README + `package.json` together (kept in lockstep; last release `f6769bc` = v0.1.0.4). Commit convention in this repo: subject `v<version> <summary>`, body = bulleted file-level changes.

## Immediate Next Actions
1. No open feature requests — await a new task before touching code.
2. If provider config drifts, test via `POST /api/providers/test {"provider":"unsloth"}` or UI Settings "Test"; confirm baseUrl `http://10.0.0.61:8888/v1` (the current disk value) still matches the running Unsloth Studio instance — not re-tested this session, provider config untouched.
3. Version strings aligned at 0.1.0.5 (`package.json` == README, bumped 2026-10-14 alongside the summary-box feature). Bump both together on the next release; commit subject convention is `v<version> <summary>`.
