import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Load the result cache; a missing or corrupt file yields an empty cache. */
export function loadCache(path) {
  try {
    if (!existsSync(path)) return {};
    const data = JSON.parse(readFileSync(path, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

export function saveCache(path, cache) {
  writeFileSync(path, JSON.stringify(cache, null, 2));
}

/** Cached result for url if fresh, else null. */
export function getFresh(cache, url, now, ttlMs) {
  const entry = cache[url];
  if (!entry || typeof entry.checkedAt !== 'number' || now - entry.checkedAt > ttlMs) return null;
  return entry.result;
}

/** Store a result. Dead links are never cached so a fix is seen on the next run. */
export function store(cache, result, now) {
  if (result.status === 'dead') return;
  cache[result.url] = { checkedAt: now, result };
}

/**
 * Parse an ignore file: one entry per line. `#` comments, `re:<regex>` regular
 * expression, a line containing `*` is a wildcard pattern, anything else a URL prefix.
 */
export function parseIgnore(text) {
  const rules = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('re:')) rules.push((u) => new RegExp(line.slice(3)).test(u));
    else if (line.includes('*')) {
      const re = new RegExp(`^${line.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
      rules.push((u) => re.test(u));
    } else rules.push((u) => u.startsWith(line));
  }
  return (url) => rules.some((r) => r(url));
}

export function loadIgnore(path) {
  return parseIgnore(path && existsSync(path) ? readFileSync(path, 'utf8') : '');
}
