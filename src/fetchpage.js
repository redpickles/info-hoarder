// Readable-text extraction from a web page, with no dependencies.
// Good enough for articles, blog posts, docs and threads; not a full browser.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 InfoHoarder/1.0';

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', middot: '·', bull: '•', copy: '©', reg: '®',
  trade: '™', laquo: '«', raquo: '»', times: '×', deg: '°',
};

function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

function safeChar(n) {
  if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return '';
  try { return String.fromCodePoint(n); } catch { return ''; }
}

function meta(html, ...names) {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`,
      'i',
    );
    const m = html.match(re);
    const v = m && decode(m[1] || m[2] || '').trim();
    if (v) return v;
  }
  return '';
}

function tagContent(html, tag) {
  const m = html.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? decode(m[1]).replace(/\s+/g, ' ').trim() : '';
}

/** Balanced scan for <article>/<main> style containers. */
function extractBlock(html, tag) {
  const open = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
  const close = new RegExp(`</${tag}\\s*>`, 'gi');
  let best = '';
  let m;
  while ((m = open.exec(html))) {
    const start = m.index;
    let depth = 1, from = open.lastIndex, mm;
    close.lastIndex = from;
    let end = -1;
    const scan = new RegExp(`</?${tag}\\b[^>]*>`, 'gi');
    scan.lastIndex = from;
    while ((mm = scan.exec(html))) {
      if (mm[0].startsWith('</')) depth--;
      else depth++;
      if (depth === 0) { end = scan.lastIndex; break; }
    }
    if (end === -1) end = html.length;
    const chunk = html.slice(start, end);
    if (chunk.length > best.length) best = chunk;
    open.lastIndex = start + 1;
  }
  return best;
}

const BOILER = /(cookie|privacy policy|terms of use|all rights reserved|subscribe to our|sign up|sign in|log in|log out|create an account|newsletter|follow us on|share on (facebook|twitter|x|linkedin)|add to bookmarks|skip to (main )?(content|navigation)|javascript is disabled|you must be logged in|comments?\s*\(?\d*\)?|read more|related articles?|advertisement|sponsored content|table of contents|key takeaways|was this page helpful)/i;

function textify(html) {
  let h = html;
  h = h.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  h = h.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  h = h.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  h = h.replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
  h = h.replace(/<form[\s\S]*?<\/form>/gi, ' ');
  h = h.replace(/<(nav|header|footer|aside|iframe|video|audio|picture|figure)\b[\s\S]*?<\/\1>/gi, ' ');
  h = h.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<(h[1-6])\b[^>]*>/gi, '\n\n## ');
  h = h.replace(/<\/(h[1-6]|p|div|li|ul|ol|tr|section|article|blockquote|pre|table)>/gi, '\n');
  h = h.replace(/<br\s*\/?>/gi, '\n');
  h = h.replace(/<\/li>/gi, '\n');
  h = h.replace(/<li[^>]*>/gi, '\n- ');
  h = h.replace(/<\/(td|th)>/gi, ' | ');
  h = h.replace(/<[^>]*>/g, ' ');
  h = decode(h);
  h = h.replace(/\r/g, '').replace(/\t/g, ' ');

  const seen = new Set();
  const lines = [];
  for (let raw of h.split('\n')) {
    let line = raw.replace(/ {2,}/g, ' ').trim();
    if (!line) continue;
    const letters = line.replace(/[^A-Za-z0-9\u00C0-\uFFFD]/g, '').length;
    if (letters < 3) continue;
    if (letters / line.length < 0.45) continue;
    if (line.length < 90 && BOILER.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }
  return lines.join('\n');
}

/** GitHub repo pages render the README apart from the file-tree chrome; fetch it directly. */
function ghRepoOf(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (host !== 'github.com') return null;
    const seg = u.pathname.split('/').filter(Boolean);
    if (seg.length < 2) return null;
    const owner = seg[0].toLowerCase();
    const repo = seg[1].replace(/\.git$/, '');
    const reserved = new Set(['org', 'sponsors', 'features', 'topics', 'about', 'login', 'join', 'signup',
      'marketplace', 'collections', 'explore', 'trending', 'issues', 'pulls', 'discussions', 'codespaces',
      'settings', 'new', 'home', 'desktop', 'mobile', 'enterprise', 'security', 'resources', 'site',
      'privacy', 'terms', 'contact', 'feedback', 'media', 'downloads', 'customer_info']);
    if (reserved.has(owner) || !repo) return null;
    return { owner, repo };
  } catch {
    return null;
  }
}

async function githubReadme(owner, repo) {
  const tries = [
    [`https://api.github.com/repos/${owner}/${repo}/readme`, 'application/vnd.github.v3.raw'],
    [`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`, 'text/plain'],
    [`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/readme.md`, 'text/plain'],
  ];
  for (const [href, accept] of tries) {
    try {
      const r = await fetch(href, {
        headers: { 'user-agent': UA, accept },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) continue;
      const md = (await r.text()).trim();
      if (md.length > 80) return cleanMarkdown(md);
    } catch { /* try the next candidate */ }
  }
  return '';
}

function cleanMarkdown(md) {
  let t = md;
  t = t.replace(/<!--[\s\S]*?-->/g, ' ');
  t = t.replace(/\[[^\]]*!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  t = t.replace(/\[[ \t]*\]\([^)]*\)/g, ' ');
  t = t.replace(/<img\b[^>]*>/gi, ' ');
  t = t.replace(/<(?!\/?(kbd|br)\b)[a-z\/][^>]*>/gi, ' ');
  t = t.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

export async function fetchPage(url, maxChars = 14000) {
  const res = await fetch(url, {
    headers: {
      'user-agent': UA,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });

  const ct = (res.headers.get('content-type') || '').toLowerCase();

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(`That site blocked automated fetching (HTTP ${res.status}). Paste the text you want to keep and the link will be attached to it.`);
    }
    if (res.status === 404) throw new Error('That page returned 404 Not Found. The link may be broken, or it needs a login.');
    throw new Error(`That page returned HTTP ${res.status}.`);
  }

  const finalUrl = res.url || url;

  if (/application\/pdf/.test(ct)) {
    return { kind: 'pdf', url: finalUrl, title: '', siteName: '', text: '', note: 'PDF link saved. The text of the PDF is not summarized.' };
  }
  if (/^image\//.test(ct)) {
    return { kind: 'image', url: finalUrl, title: '', siteName: '', text: '', note: 'Image link saved. No text to summarize.' };
  }
  if (/^video\/|^audio\//.test(ct)) {
    return { kind: 'media', url: finalUrl, title: '', siteName: '', text: '', note: 'Media file link saved. No text to summarize.' };
  }

  let html = await res.text();

  if (/application\/json/.test(ct) || /^text\//.test(ct) && !/html|xml/.test(ct)) {
    const text = decode(html).replace(/\s*\n\s*/g, '\n').trim();
    return {
      kind: 'text', url: finalUrl, title: meta(html, 'og:title') || finalUrl,
      siteName: '', text: text.slice(0, maxChars), note: '',
    };
  }

  const title =
    meta(html, 'og:title', 'twitter:title') ||
    tagContent(html, 'title') ||
    tagContent(html, 'h1') || '';
  const siteName = meta(html, 'og:site_name') || '';
  const description = meta(html, 'og:description', 'twitter:description', 'description') || '';
  const publishedAt =
    meta(html, 'article:published_time', 'pubdate', 'date') ||
    (html.match(/<time[^>]+datetime=["']([^"']+)["']/i) || [])[1] || '';
  const author = meta(html, 'author', 'article:author', 'twitter:data1') || '';
  const canonical = (html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || [])[1] || '';

  let text = '';
  const gh = ghRepoOf(finalUrl);
  const readme = gh ? await githubReadme(gh.owner, gh.repo) : '';
  if (readme) {
    text = description && !readme.includes(description) ? description + '\n\n' + readme : readme;
  } else {
    let body = html.replace(/<head[\s\S]*?<\/head>/gi, ' ').replace(/<!doctype[^>]*>/i, ' ');
    for (const tag of ['article', 'main']) {
      const block = extractBlock(body, tag);
      if (block) {
        const t = textify(block);
        if (t.length > text.length) text = t;
      }
    }
    if (text.length < 500) {
      const t = textify(body);
      if (t.length > text.length) text = t;
    }
  }

  // Threads and JS-heavy pages often leave only chrome behind; keep the description as a floor.
  if (text.length < 200 && description) text = description;

  return {
    kind: 'html',
    url: finalUrl,
    canonical: canonical || '',
    title,
    siteName,
    description,
    publishedAt,
    author,
    text: text.slice(0, maxChars),
    note: text.length < 200 ? 'The page gave very little readable text (it may be a login wall, a paywall, or a JavaScript app).' : '',
  };
}
