// Plugin resolution. Each plugin is looked up in BOTH `plugins/` and
// `plugins-dev/`; the copy with the highest version is the one the app loads
// (an equal version prefers `plugins-dev/`). Version metadata is read from the
// plugin's main script's `@version W.X.Y.Z` tag WITHOUT executing any plugin
// code; missing or unparseable metadata counts as 0.0.0.0, so any versioned
// copy beats an unversioned one. `plugins-dev/` is skipped when it does not
// exist. The lookup runs once per plugin name and the result is cached.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIRS = [path.join(ROOT, 'plugins'), path.join(ROOT, 'plugins-dev')];

const cache = new Map();

/** Read `@version W.X.Y.Z` from the plugin's main script, or 0.0.0.0. */
function versionOf(pluginDir, name) {
  try {
    const src = readFileSync(path.join(pluginDir, `${name}.js`), 'utf8');
    const m = src.match(/@version\s+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)/);
    if (m) return m[1];
  } catch { /* no readable main script */ }
  return '0.0.0.0';
}

/** Numeric four-part compare; <0 if a<b, >0 if a>b, 0 if equal. */
function cmpVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/**
 * The directory holding the winning copy of `name` (or null when neither
 * folder has it). DIRS order matters: plugins-dev comes last, so `>=` lets an
 * equal version prefer it.
 */
export function resolvePluginDir(name) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return null;
  if (cache.has(name)) return cache.get(name);
  let best = null;
  let bestVersion = null;
  for (const dir of DIRS) {
    if (!existsSync(dir)) continue; // e.g. plugins-dev absent
    const pluginDir = path.join(dir, name);
    if (!existsSync(pluginDir)) continue;
    const version = versionOf(pluginDir, name);
    if (!best || cmpVersion(version, bestVersion) >= 0) {
      best = pluginDir;
      bestVersion = version;
    }
  }
  cache.set(name, best);
  return best;
}