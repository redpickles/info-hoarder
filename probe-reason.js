// probe-reason.js — "is the Reasoning budget slider actually doing anything?"
// Asks the SAME puzzle twice through the active LLM connection (Settings): once
// with reasoning budget 0 and once at the slider's value, temperature 0 both
// times, so the only variable is the budget. Prints both token counts and a
// verdict. Launched by probe-reason.bat (the Settings "Probe reasoning" button
// opens that window), or from a terminal: node probe-reason.js
import { chat } from './src/llm.js';
import { loadConfig, activeConnection } from './src/config.js';
import process from 'node:process';

const cfg = loadConfig();
const conn = activeConnection();
if (!conn) {
  console.log('PROBE INCONCLUSIVE: no LLM connection configured.');
  console.log('(add one in Settings → LLM connection, then run this again)');
  process.exit(1);
}
const slider = Math.max(0, Math.min(4096, Math.round((cfg.reasoningBudget ?? 0) / 256) * 256));
// Slider at 0: probe the ceiling instead, so a capable backend still shows it CAN think.
const budgets = slider > 0 ? [0, slider] : [0, 2048];

const SYSTEM = 'You are a careful problem solver. Reason as long as you need to be sure, then end with exactly one line: "ANSWER: <number>".';
const USER = 'Puzzle: how many integers between 1 and 500 inclusive are divisible by 3 or by 5, but not by 7? Verify with inclusion-exclusion before answering.';

const MAXTOKENS = 12000; // generous so thinking does not eat the whole answer; a run at this exact count was truncated

async function probe(budget) {
  const started = Date.now();
  const r = await chat(conn, [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: USER },
  ], { reasoningBudget: budget, temperature: 0, maxTokens: MAXTOKENS, timeoutMs: 300000 });
  return { budget, ms: Date.now() - started, tokens: r.usage?.completion_tokens, reasoningChars: r.reasoning_chars, sample: String(r.content).replace(/\s+/g, ' ').slice(0, 120) };
}

function line(r) {
  const capped = r.tokens === MAXTOKENS ? ' (capped: run truncated)' : '';
  return `budget ${String(r.budget).padStart(4)}  ${(r.ms / 1000).toFixed(1)}s  completion=${r.tokens ?? '?'}${capped}  reasoning_chars=${r.reasoningChars}  "${r.sample}"`;
}

async function main() {
  console.log('Info Hoarder - reasoning probe');
  console.log(`connection: ${conn.name} (${conn.baseUrl})`);
  console.log(`slider value: ${slider}${slider > 0 ? '' : '  (slider is 0 -> probing ceiling 2048 instead)'}`);
  console.log(`same puzzle, temperature 0, budgets ${budgets.join(' vs ')}:\n`);
  const runs = [];
  for (const b of budgets) {
    const r = await probe(b);
    console.log(`  ${line(r)}`);
    runs.push(r);
  }
  const [a, z] = runs;
  console.log();
  const delta = (z.tokens ?? 0) - (a.tokens ?? 0);
  if (a.reasoningChars > 0) {
    // The skip signal was ignored: it thought even at budget 0.
    console.log(`VERDICT: the budget-0 run ALSO thought (${a.reasoningChars} reasoning chars) -> this backend ignores reasoning_budget.`);
    console.log('The slider is wired and the payload is sent, but THIS backend thinks regardless of it.');
    console.log('(check the other run too: if its reasoning size differs, some knob is still reacting.)');
  } else if (z.reasoningChars > 0) {
    console.log(`VERDICT: budget 0 answered straight away, budget ${z.budget} thought (${z.reasoningChars} chars) -> the slider WORKS.`);
  } else if (a.tokens && z.tokens && delta > Math.max(80, (a.tokens + 1) / 2)) {
    console.log(`VERDICT: completion tokens jumped ${a.tokens} -> ${z.tokens} (+${delta}) with only the budget changed -> the backend honors reasoning_budget. The slider WORKS.`);
  } else if (a.tokens && z.tokens) {
    console.log(`VERDICT: token counts ${a.tokens} vs ${z.tokens} are near-identical -> this backend ignores reasoning_budget.`);
    console.log('(the parameter is still being sent; servers that do not know it just skip it. Nothing is broken.)');
  } else {
    console.log('VERDICT: the response carried no usage token counts -> cannot measure automatically.');
    console.log('Compare the two printed samples yourself, and check the docs for what your provider puts in "usage".');
  }
}

try {
  await main();
} catch (e) {
  console.log(`PROBE INCONCLUSIVE: ${e.message}`);
  console.log('(start the model server first, or switch the active connection in Settings)');
}
