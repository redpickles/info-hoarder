// Terminal capture: pipe anything into your vault.
//   node cli.js "the text or link"
//   echo "some thought" | node cli.js
//   node cli.js find postgres sizing
//   node cli.js save https://example.com/article --provider lmstudio

import { loadConfig } from './src/config.js';

const BASE = process.env.INFOHOARDER_URL || `http://localhost:${loadConfig().port || 4321}`;

const args = process.argv.slice(2);
const cmd = ['save', 'find', 'tags'].includes(args[0]) ? args.shift() : 'save';

const providerFlag = args.indexOf('--provider');
const provider = providerFlag >= 0 ? args.splice(providerFlag, 2)[1] : undefined;
const text = args.join(' ').trim();

async function readStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.trim();
}

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function get(path) {
  const res = await fetch(BASE + path, { signal: AbortSignal.timeout(30000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function main() {
  const input = text || await readStdin();

  if (cmd === 'save') {
    if (!input) { console.log('Nothing to save. Use: node cli.js "text or link"'); return; }
    const out = await post('/api/capture', { input, provider });
    for (const n of out.notes || []) console.log(`saved #${n.id}  ${n.kind}  ${n.title || n.source_url}`);
    for (const d of out.deduped || []) console.log(`already saved #${d.id} (${d.saved_count}×)  ${d.title || d.source_url}`);
    if (out.queued) console.log(`filing ${out.queued} with the LLM…  ${BASE}`);
    return;
  }

  if (cmd === 'find') {
    const q = input || args.join(' ');
    const out = await get('/api/notes?q=' + encodeURIComponent(q) + '&limit=20&sort=relevance');
    console.log(`${out.total} match(es)\n`);
    for (const n of out.items) {
      console.log(`#${n.id}  [${n.category || '-'}]  ${n.title || n.source_url}`);
      if (n.summary) console.log(`      ${n.summary.replace(/\s+/g, ' ').slice(0, 150)}`);
      if (n.tags?.length) console.log(`      #${n.tags.join(' #')}`);
      if (n.source_url) console.log(`      ${n.source_url}`);
    }
    return;
  }

  if (cmd === 'tags') {
    const out = await get('/api/tags?limit=200');
    console.log(out.map((t) => `#${t.name} (${t.count})`).join('\n'));
  }
}

main().catch((e) => {
  console.error(`${e.message}`);
  console.error(`Is Info Hoarder running at ${BASE}?  Start it with: npm start`);
  process.exit(1);
});
