import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE_PATH = path.join(ROOT, 'config.json');
const LOCAL_PATH = path.join(ROOT, 'config.local.json');

let cfg = null;

function readJson(p) {
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    console.warn(`[config] could not parse ${p}: ${e.message}`);
    return null;
  }
}

export function loadConfig(force = false) {
  if (cfg && !force) return cfg;
  const base = readJson(BASE_PATH) || {};
  const local = readJson(LOCAL_PATH) || {};
  cfg = { ...base, ...local };
  cfg.providers = local.providers?.length ? local.providers : base.providers || [];
  cfg.root = ROOT;
  return cfg;
}

export function saveLocal(patch) {
  const local = readJson(LOCAL_PATH) || {};
  const merged = { ...local, ...patch };
  writeFileSync(LOCAL_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return loadConfig(true);
}

/**
 * The LLM connection the app files with: the one the Settings panel
 * (llm-connection-manager plugin) made active, mirrored here by
 * `POST /api/llm/active` into the git-ignored config.local.json.
 * Falls back to the old `providers` list (config.json / config.local.json)
 * so an existing setup keeps working until Settings is used once.
 * @returns {{ name: string, baseUrl: string, apiKey: string, model: string } | null}
 */
export function activeConnection() {
  const c = loadConfig();
  const llm = c.llm;
  if (llm && String(llm.baseUrl || '').trim()) {
    return {
      name: String(llm.name || '').trim() || 'LLM',
      baseUrl: String(llm.baseUrl).trim(),
      apiKey: String(llm.apiKey || ''),
      model: String(llm.model || ''),
    };
  }
  const list = c.providers || [];
  const p = list.find((x) => x.id === c.defaultProvider) || list[0];
  if (!p) return null;
  return {
    name: String(p.label || p.id || ''),
    baseUrl: String(p.baseUrl || ''),
    apiKey: String(p.apiKey || ''),
    model: String(p.model || ''),
  };
}

// The app's default values for the numeric Settings fields — the single source
// of truth publicSettings() falls back to, and what the Settings reset icons
// restore (exposed as `defaults` so the UI never hard-codes copies).
export const DEFAULTS = {
  temperature: 0.2,
  maxTags: 16,
  maxContentChars: 14000,
  maxParallel: 1,
  reasoningBudget: 0,
};

export function publicSettings() {
  const c = loadConfig();
  const a = activeConnection();
  return {
    port: c.port,
    temperature: c.temperature ?? DEFAULTS.temperature,
    maxTags: c.maxTags ?? DEFAULTS.maxTags,
    maxContentChars: c.maxContentChars ?? DEFAULTS.maxContentChars,
    maxParallel: c.maxParallel ?? DEFAULTS.maxParallel,
    reasoningBudget: Math.max(0, Math.min(4096, Math.round((c.reasoningBudget ?? DEFAULTS.reasoningBudget) / 256) * 256)),
    defaults: { ...DEFAULTS },
    dataDir: String(c.dataDir ?? '').trim() || path.dirname(String(c.db || 'data/notes.db')),
    // The key itself is never exposed here — only whether one is set.
    llm: a ? { name: a.name, baseUrl: a.baseUrl, model: a.model, hasKey: !!a.apiKey } : null,
  };
}
