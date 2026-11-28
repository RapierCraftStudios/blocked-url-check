import { appendFileSync } from 'node:fs';
import { getFresh, loadCache, loadIgnore, saveCache, store } from './cache.js';
import { checkAll } from './check.js';
import { collectLinks, expandGlobs } from './extract.js';
import { countByStatus, exitCode, renderSummary, writeResults } from './report.js';

const input = (name, fallback = '') => {
  const key = `INPUT_${name.toUpperCase()}`;
  const v = process.env[key] ?? process.env[key.replace(/-/g, '_')];
  return v === undefined || v === '' ? fallback : v;
};

async function main() {
  const files = expandGlobs(input('files'));
  const sources = collectLinks(files);
  for (const u of input('urls').split('\n').map((s) => s.trim()).filter(Boolean)) {
    if (!sources.has(u)) sources.set(u, ['(urls input)']);
  }
  const ignored = loadIgnore(input('ignore-file'));
  const urls = [...sources.keys()].filter((u) => !ignored(u));

  const now = Date.now();
  const cachePath = input('cache-path');
  const ttlMs = Number(input('cache-ttl-hours', '168')) * 3_600_000;
  const cache = loadCache(cachePath);
  const results = new Array(urls.length);
  const pending = [];
  urls.forEach((u, i) => {
    const hit = getFresh(cache, u, now, ttlMs);
    if (hit) results[i] = hit;
    else pending.push(i);
  });

  const fresh = await checkAll(pending.map((i) => urls[i]), {
    concurrencyPerHost: Number(input('concurrency-per-host', '1')),
    hostDelayMs: Number(input('host-delay-ms', '1000')),
    retries: Number(input('retries', '2')),
    timeoutMs: Number(input('timeout-ms', '15000')),
  });
  pending.forEach((i, k) => {
    results[i] = fresh[k];
    store(cache, fresh[k], now);
  });
  saveCache(cachePath, cache);

  const resultsPath = input('results-path', 'blocked-url-check-results.json');
  writeResults(resultsPath, results, sources);
  const summary = renderSummary(results, sources);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);

  const counts = countByStatus(results);
  if (process.env.GITHUB_OUTPUT) {
    const out = Object.entries({ ...counts, 'results-path': resultsPath }).map(([k, v]) => `${k}=${v}`);
    appendFileSync(process.env.GITHUB_OUTPUT, out.join('\n') + '\n');
  }
  process.exitCode = exitCode(results, { failOnBlocked: input('fail-on-blocked', 'false') === 'true' });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
