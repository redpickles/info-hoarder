# Info Hoarder

**Version 0.1.0.10**

Paste a URL, paste a thought, hit save. An LLM reads it, titles it, categorizes it, tags it,
and files it. Later you type a keyword and it comes back.

Runs on your own machine. No npm packages — Node's built-in SQLite (with full-text search) and
built-in `fetch` do the work.

## Start it

**Double-click `start-info-hoarder.bat`** — it starts the server in its own window and opens the
page. `stop-info-hoarder.bat` shuts it down. (Closing the server window stops it too.)

Or from a terminal:

```powershell
cd D:\_Apps\info-hoarder
npm start
# → http://localhost:8787
```

Port taken? `node server.js --port 9000`, or change `port` in `config.json`.

Then have an LLM server ready:

- **LM Studio** → Developer tab → Start Server (default `http://localhost:1234/v1`).
- **Unsloth Studio** → load a model → Settings → API for the port and the `sk-unsloth-…` key
  (default `http://localhost:8888/v1`). Set the key in Settings inside this app — keys live
  only in git-ignored `config.local.json`, never in the environment.
- Any other OpenAI-compatible endpoint works too — add a provider in Settings.

## Using it

- **One box.** Paste a bare `https://...` and it fetches the page, extracts the readable text, and
  writes a summary with source link. Paste prose and it becomes a tagged note — links inside
  prose stay attached but are never fetched; the text you pasted is summarized as-is.
- **Filing done.** While the LLM works the card shows a `filing…` badge; the moment a note finishes
  filing, that card's outline lights up white and flickers like a failing ceiling light for 3
  seconds, then fades slowly back to the normal outline over the next 5. Re-filing lights it up
  again.
- **Paste the same link twice** and it does not create a clone — it bumps a "saved N×" counter.
  Tracking junk (`utm_`, `fbclid`, …) is stripped before comparing.
- **Search** is a small language:
  | you type | meaning |
  | --- | --- |
  | `postgres sizing` | full-text, ranked, live prefix matching |
  | `#bandwidth` | has tag |
  | `cat:engineering` | in category |
  | `is:url` / `is:note` | only links / only notes |
  | `-cookie` | must not match |
  Combine them: `postgres #bandwidth is:url -cookie`
- **Tags and categories** in the left rail are clickable filters. The LLM invents up to 10 tags per
  capture (entities, topics, subtopics, content type, likely search words), most relevant first; you
  can add, remove, rename, pin, and re-file any note.
- **Key points.** The same filing pass also writes 10 bullets per note (most relevant first, each
  ≤ 140 characters): what the thing is, what it does, versions and dates, numbers, commands, links
  worth keeping. Site chrome and navigation text are skipped. Tunable with `maxKeyPoints` in
  `config.json`; the bullets are generated from the source text, never from the summary.
- **Raw input.** The paste — URL or text — is kept in a `raw_input` field, shown in the detail view
  whenever it differs from the filed text (e.g. a link whose page text was fetched). Text longer
  than 8192 characters is stored near-verbatim condensed (cut at a sentence boundary, marked
  ` […]`), and that applies to `raw_input` too: a long paste is overwritten by its condensed
  version, so raw input and filed text never diverge for pastes.
- **Detail panel** slides in on the right, up to 920 px wide (capped at 96% of the window, so it
  narrows on smaller screens). Summary and Key points sit side by side as tabs: click one to read
  it, the other hides, and the tab you were last reading is kept for the next note you open. The
  summary box is always as tall as its text, so it never scrolls inside.
- **Source link.** The detail panel labels the source line `SOURCE [Edit]` when the note has a URL
  and `SOURCE [Add]` when it doesn't. Click it and the URL line turns into an editable box, already
  holding the current link, with `Update` and `Cancel` beside it: `Update` saves what is in the box
  (a missing `https://` is added for you, and an empty box removes the link), `Cancel` closes the box
  and changes nothing. The page title and site name the note showed are cleared on a save, because
  they described the old page — the filed text is never re-fetched, and the dedupe key still holds
  the previous URL, so an edit moves where the link points without changing what was filed.
- **Keyboard:** `i` capture · `/` search · `p` clipboard · `Ctrl+Enter` save · `Esc` close.
- **Bookmarklet** (Settings) saves the current page title + URL + selection in one click.
- **Terminal:** `npm run save -- "the link"`, `echo "thought" | node cli.js`,
  `node cli.js find postgres`, `node cli.js tags`; add `--provider lmstudio` to pick a provider.
- **Export/Import** JSON in Settings. The vault is one file: `data/notes.db` — or your chosen
  data folder (Settings "Data folder"): any path, created with a blank vault if missing, switched
  live. Multiple folders = multiple vaults you can swap between.

## How a capture flows

```
input ─► only a link? ─► fetch page ─► readable text ─► LLM ─► {title, category, tags, summary, key points}
                 └────────────────────────────────────────────► LLM ─► same shape for plain notes
                                                    └► SQLite + FTS5 index, status: ready
```

A capture is never lost if the LLM or the site fails: the raw text is stored immediately, the
note is marked `needs a retry`, and **Re-file with LLM** runs it again — using the model you have
selected in the top bar, so fixing your provider settings is enough to unstick it.

## Files

| path | what |
| --- | --- |
| `server.js` | HTTP API + static UI, no framework |
| `cli.js` | terminal save / find / tags (talks to the server) |
| `src/db.js` | schema, FTS5 index + triggers, tags |
| `src/search.js` | query language, bm25 ranking, related notes |
| `src/capture.js` | queue, page fetch, LLM filing, dedupe |
| `src/fetchpage.js` | readable-text extraction |
| `src/llm.js` | OpenAI-compatible client + friendly errors |
| `src/prompts.js` | the filing prompts |
| `public/` | the UI |
| `config.json` | providers and defaults |
| `config.local.json` | your keys — created by Settings, git-ignored |
| `start-info-hoarder.bat` | double-click launcher: starts the server, opens the page |
| `stop-info-hoarder.bat` | stops the server |

## Config

`config.json` lists providers (`baseUrl`, `model`, `jsonMode`). Settings writes
overrides to `config.local.json`. Leave `model` empty to use whatever the server has loaded.
Turn on **strict JSON mode** only for servers that support `response_format` (LM Studio ≥ 0.5,
OpenAI-compatible clouds); the app parses JSON out of plain prose otherwise.

Caps live here too: `maxTags` (10 tags per note), `maxKeyPoints` (10 bullets), `maxBodyChars`
(8192 — longer pastes are stored condensed), `maxContentChars` (14 000 — page text handed to the
model), `reasoningBudget` (0 — thinking tokens the model may spend before its answer). `config
.local.json` overrides any of them. Restart the server after changing a cap: the config is read
once at startup.

**Reasoning budget** is the one cap with its own Settings row: a slider, 0–4096 tokens in steps
of 256, default 0 = disabled ("Disabled (Fastest / Direct Prose)" → Low → Medium → "High (Deep
Analysis / Intricate Plotting)"). Its value is sent with every provider request as `reasoning_budget`
at the JSON body's root and inside an `extra_body` block (the OpenAI SDK unwraps `extra_body` to
root, so both spellings keep working when a client migrates to it). A 0 is sent explicitly, which
tells backends that know the parameter to skip the thinking phase and answer with prose straight
away; backends that don't know it ignore it, like every OpenAI-compatible server ignores unknown
fields. Changing it in Settings saves to `config.local.json` and takes effect immediately — no
restart.
The slider additionally drives the knob llama.cpp-family servers actually honor today: `enable_thinking`
(false/true, root + `extra_body`) with the slider's on/off state, plus `thinking_budget` when up for
templates that support a cap. Measured 2026-10-18 on `bartowski/FrogNano-4B-2609-GGUF` @ Unsloth Studio:
`enable_thinking:false` → zero reasoning chars and ~3× faster; every thinking-size knob (slider's own
budget, `thinking_budget`, `reasoning_effort` low/high) made zero difference — thinking there is on/off
only, so a raised slider means "thinking on", not "exactly N tokens of thinking".

**How do I know it works?** Settings "Probe reasoning" opens a console window
(`probe-reason.bat` → `probe-reason.js`) that asks the provider the same puzzle twice — reasoning
0 and the current slider value, temperature 0 — and prints completion tokens, reasoning characters
and a verdict: counts jump = the backend honors the slider; counts identical = it ignores the
parameter. Every LLM call also prints a `[llm] … budget=… completion=… reasoning_chars=…` line in
the server window, so moving the slider and re-filing a note shows the number changing.

## Limits worth knowing

- Sites behind a login, a paywall, or heavy JavaScript give little text. The app says so and
  keeps your paste; paste the article text yourself and the link is still attached.
- Local models need a context window big enough for the page (default cap: 14 000 chars).
- **Thinking models** get a 4 000-token answer budget; if their answer never yields usable
  JSON, the capture retries once with half the page text (thinking scales with input length).
- **GitHub repo links** fetch the README directly instead of scraping the page chrome.
- The app binds to `127.0.0.1` only. It is a personal tool, not a hosted service.
