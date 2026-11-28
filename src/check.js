import { classify } from './classify.js';

const MAX_BODY = 200_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE = (status) => status === 429 || status >= 500;

const USER_AGENT = 'blocked-url-check/1 (+https://github.com/RapierCraftStudios/blocked-url-check)';

/** Describe a fetch failure: DNS failures and the rest are all dead. */
function describeError(err) {
  const code = err?.cause?.code || err?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `DNS failure (${code})`;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout';
  return code ? `network error (${code})` : `network error (${err?.message || err})`;
}

async function fetchOnce(url, { fetchImpl, timeoutMs }) {
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.text()).slice(0, MAX_BODY);
    return {
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      body,
      redirected: Boolean(res.redirected),
      finalUrl: res.url || url,
    };
  } catch (err) {
    return { error: describeError(err) };
  }
}

/** Check one URL with retries; blocked responses are not retried. */
export async function checkUrl(url, opts = {}) {
  const { fetchImpl = fetch, retries = 2, timeoutMs = 15_000, backoffMs = 500, sleepImpl = sleep } = opts;
  let attempt = 0;
  for (;;) {
    attempt++;
    const res = await fetchOnce(url, { fetchImpl, timeoutMs });
    const verdict = classify(res);
    const retryable = res.error ? true : verdict.status === 'dead' && RETRYABLE(res.status);
    if (!retryable || attempt > retries) {
      return { url, ...verdict, httpStatus: res.status ?? null, finalUrl: res.finalUrl ?? url, attempts: attempt };
    }
    await sleepImpl(backoffMs * 2 ** (attempt - 1));
  }
}

/**
 * Check many URLs. Hosts run in parallel; requests to one host are limited to
 * `concurrencyPerHost` (default 1) with `hostDelayMs` between request starts.
 */
export async function checkAll(urls, opts = {}) {
  const { concurrencyPerHost = 1, hostDelayMs = 1000, maxHosts = 8, sleepImpl = sleep } = opts;
  const byHost = new Map();
  urls.forEach((url, index) => {
    const host = new URL(url).host;
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push({ url, index });
  });
  const results = new Array(urls.length);
  const hosts = [...byHost.values()];
  let nextHost = 0;

  async function hostWorker(queue) {
    let last = 0;
    let started = false;
    while (queue.length) {
      const item = queue.shift();
      if (started && hostDelayMs > 0) {
        const wait = Math.max(0, last + hostDelayMs - Date.now());
        if (wait) await sleepImpl(wait);
      }
      started = true;
      last = Date.now();
      results[item.index] = await checkUrl(item.url, opts);
    }
  }

  async function lane() {
    while (nextHost < hosts.length) {
      const queue = hosts[nextHost++];
      const workers = Math.max(1, Math.min(concurrencyPerHost, queue.length));
      await Promise.all(Array.from({ length: workers }, () => hostWorker(queue)));
    }
  }

  await Promise.all(Array.from({ length: Math.min(maxHosts, hosts.length) }, lane));
  return results;
}
