// Prompt templates. Every one of them demands a strict JSON object, because the
// whole app depends on parsing the model's answer reliably.

export const CATEGORIES = [
  'engineering', 'research', 'product', 'design', 'data', 'tools',
  'learning', 'business', 'finance', 'news', 'writing', 'ideas',
  'reference', 'personal',
];

const SCHEMA = `{
  "title": string,          // <= 80 chars, a headline you compose yourself (see rules)
  "category": string,       // one short lowercase word, e.g. ${CATEGORIES.slice(0, 8).join(', ')}; invent a new one only if none fit
  "tags": string[],         // up to 10 lowercase hyphenated keywords, most relevant first, 1-3 words each
  "summary": string,        // 4-10 sentences, up to ~1200 chars (see rules)
  "key_points": string[]    // 10 short bullets, most relevant first, each <= 140 chars
}`;

const RULES = `Rules:
- Reply with ONLY the JSON object. No markdown fences, no commentary.
- Write the same language as the source text.
- Title: compose your own headline that says what this is really about — name the thing itself and what about it. Never copy the first sentence of the text, never a bare domain or site name, never "Untitled" or "Article". A reader glancing at a list of titles must recognize this one.
- Tags: up to 10, ordered most relevant first — keep only the tags that best represent the text and drop marginal ones. Include concrete entities (people, projects, tools, companies, places), the topic and its subtopics, the kind of thing it is (tutorial, announcement, opinion, spec, release, paper), words a reader would likely type to find it, and closely related concepts. No generic tags like "info" or "important".
- Summary: a true summary, not excerpts. Write it for a reader who never saw the page: plain language, no unexplained jargon or bare acronyms, say what the thing is and why it matters. Cover the whole text: its main point, the key facts and numbers, the conclusion or takeaway. 4-10 sentences (up to ~1200 characters) — longer when the source is rich, never padding.
- Key points: 10 bullets, most relevant first — what it is, what it does, versions/dates, numbers, commands, links worth keeping. Skip site chrome and navigation text. Give fewer only when the text genuinely has less to say; never pad, never repeat another bullet.`;

export function promptForNote(text) {
  return {
    system: `You file notes into a personal knowledge base. You classify, title and tag them so the owner can find them later by keyword. ${RULES}
Output shape:
${SCHEMA}`,
    user: `File this note:\n"""\n${text}\n"""`,
  };
}

export function promptForUrl(url, page) {
  const meta = [
    `URL: ${url}`,
    page.title ? `Page title: ${page.title}` : '',
    page.siteName ? `Site: ${page.siteName}` : '',
    page.publishedAt ? `Published: ${page.publishedAt}` : '',
  ].filter(Boolean).join('\n');
  return {
    system: `You read a web page and file it into a personal knowledge base as a summary note. Be faithful to the page: never invent facts, numbers or claims that are not in the text. ${RULES}
Output shape:
${SCHEMA}`,
    user: `${meta}\n\nPage text:\n"""\n${page.text}\n"""`,
  };
}

// Narrow "tags only" prompt: small models that ignore the 8-15 tags rule in the
// full filing prompt usually comply when asked for tags alone, with a tiny shape.
export function promptForTags(note) {
  const text = [note.title, note.category, note.summary, note.body].filter(Boolean).join('\n\n');
  return {
    system: `You add tags to a note in a personal knowledge base so the owner can find it later by keyword. Reply with ONLY this JSON object, nothing else:
{"tags": ["keyword", "keyword"]}
Rules for the tags array:
- Up to 10 tags, most relevant first, each lowercase and hyphenated, 1-3 words.
- Name what the note is about: people, projects, tools, topics, subtopics, related concepts.
- Never use generic tags like "info", "important", "misc".`,
    user: `Give the tags for this note:\n"""\n${text.slice(0, 6000)}\n"""`,
  };
}

export function promptForRetag(note) {
  const body = [note.title, note.category, note.summary, note.body].filter(Boolean).join('\n\n');
  return {
    system: `You re-file a note in a personal knowledge base. Return the same JSON shape you were given, improved. ${RULES}
Output shape:
${SCHEMA}`,
    user: `Re-file this note:\n"""\n${body.slice(0, 12000)}\n"""`,
  };
}

// Narrow "discussion analysis" pass: read the source text for multi-user
// conversations, debates or comment threads, and return the themes the
// participants raised with exact supporting quotes, plus the overall consensus.
// Kept separate from the filing prompt so the two tasks don't dilute each other.
export function promptForDiscussion(text) {
  return {
    system: `You read a text and report the multi-user discussion it contains, for a personal knowledge base. Reply with ONLY this JSON object, nothing else:
{"present": boolean, "themes": [{"theme": string, "quotes": string[]}], "consensus": string}
Rules:
- "present" is true only when the text contains a genuine multi-user conversation, debate or comment thread — two or more distinct participants exchanging views. A single author's article, essay, post or documentation is NOT a discussion: answer exactly {"present": false, "themes": [], "consensus": ""}.
- When present: list the main themes and arguments the participants raised. For each theme, "theme" is a short label of the point being made or debated, and "quotes" holds the exact supporting words copied verbatim from the participants — quote them word for word, never paraphrase and never invent. Use the participants' own language.
- "consensus" is a brief Overall Consensus / General Impression: the main takeaway or the sentiment shared by most participants.
- Keep each theme focused on something actually discussed; do not pad.`,
    user: `Analyze this text for a discussion:\n"""\n${text}\n"""`,
  };
}
