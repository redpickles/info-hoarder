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

/** API keys live in the environment when apiKeyEnv is set, so secrets stay out of config.json. */
export function resolveProvider(id) {
  const c = loadConfig();
  const list = c.providers || [];
  const p = list.find((x) => x.id === id) || list.find((x) => x.id === c.defaultProvider) || list[0];
  if (!p) throw new Error('No LLM provider configured. Add one in Settings.');
  const key = (p.apiKeyEnv && process.env[p.apiKeyEnv]) || p.apiKey || '';
  return { ...p, apiKey: key };
}

export function publicProviders() {
  const c = loadConfig();
  return (c.providers || []).map((p) => ({
    id: p.id,
    label: p.label,
    baseUrl: p.baseUrl,
    model: p.model || '',
    jsonMode: !!p.jsonMode,
    apiKeyEnv: p.apiKeyEnv || '',
    hasKey: !!(p.apiKeyEnv ? process.env[p.apiKeyEnv] : p.apiKey),
    needsKey: !!p.apiKeyEnv && !(p.apiKeyEnv ? process.env[p.apiKeyEnv] : p.apiKey),
  }));
}

export function publicSettings() {
  const c = loadConfig();
  return {
    port: c.port,
    defaultProvider: c.defaultProvider,
    temperature: c.temperature ?? 0.2,
    maxTags: c.maxTags ?? 16,
    maxContentChars: c.maxContentChars ?? 14000,
    maxParallel: c.maxParallel ?? 1,
  };
}
