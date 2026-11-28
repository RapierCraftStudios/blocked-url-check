import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getFresh, loadCache, parseIgnore, saveCache, store } from '../src/cache.js';
import { checkAll, checkUrl } from '../src/check.js';
import { classify, detectVendor } from '../src/classify.js';
import { collectLinks, expandGlobs, extractLinks } from '../src/extract.js';
import { countByStatus, exitCode, renderSummary, writeResults } from '../src/report.js';

const F = JSON.parse(readFileSync(new URL('./fixtures/responses.json', import.meta.url), 'utf8'));
const here = (p) => new URL(p, import.meta.url);
const noSleep = async () => {};

/** Build a fake fetch from a fixture (or a function), without any network. */
const fakeFetch = (fx) => async (url) => {
  const f = typeof fx === 'function' ? fx(url) : fx;
  if (f.throw) throw f.throw;
  return {
    status: f.status,
    redirected: Boolean(f.redirected),
    url: f.finalUrl || url,
    headers: new Map(Object.entries(f.headers || {})),
    text: async () => f.body || '',
  };
};

// --- extraction ---
test('extract: markdown inline, reference and autolinks', () => {
  const md = '[a](https://a.example/x) [b]: https://b.example/y <https://c.example/z>';
  assert.deepEqual(extractLinks(md), ['https://a.example/x', 'https://b.example/y', 'https://c.example/z']);
});
test('extract: html href and src, deduplicated', () => {
  const html = '<a href="https://a.example/p">x</a><img src="https://a.example/p"><a href=\'https://b.example/\'>';
  assert.deepEqual(extractLinks(html), ['https://a.example/p', 'https://b.example/']);
});
test('extract: trailing punctuation and unbalanced parens are trimmed, balanced kept', () => {
  assert.deepEqual(extractLinks('(see https://a.example/x).'), ['https://a.example/x']);
  assert.deepEqual(extractLinks('https://en.example/wiki/Foo_(bar)'), ['https://en.example/wiki/Foo_(bar)']);
});
test('extract: fragments dropped; localhost and templates skipped', () => {
  assert.deepEqual(extractLinks('https://a.example/p#frag http://localhost:3000/x https://a.example/${id}'), ['https://a.example/p']);
});
test('extract: non-http schemes ignored', () => {
  assert.deepEqual(extractLinks('mailto:a@b.example ftp://x.example/f'), []);
});
test('extract: globs expand ** and * and skip node_modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buc-'));
  mkdirSync(join(dir, 'docs/sub'), { recursive: true });
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'README.md'), 'https://a.example/');
  writeFileSync(join(dir, 'docs/a.md'), 'https://b.example/');
  writeFileSync(join(dir, 'docs/sub/b.md'), 'https://b.example/');
  writeFileSync(join(dir, 'node_modules/n.md'), 'https://n.example/');
  assert.deepEqual(expandGlobs('**/*.md', dir), ['README.md', 'docs/a.md', 'docs/sub/b.md']);
  assert.deepEqual(expandGlobs('docs/*.md', dir), ['docs/a.md']);
  const sources = collectLinks(['docs/a.md', 'docs/sub/b.md'], dir);
  assert.deepEqual(sources.get('https://b.example/'), ['docs/a.md', 'docs/sub/b.md']);
});

// --- classification ---
test('classify: 200 is ok, redirect is redirected', () => {
  assert.equal(classify(F.ok).status, 'ok');
  assert.equal(classify({ ...F.ok, redirected: true, finalUrl: 'https://n.example/' }).status, 'redirected');
});
test('classify: 404, 410 and 503 without markers are dead', () => {
  for (const k of ['notFound', 'gone', 'serverError']) assert.equal(classify(F[k]).status, 'dead', k);
});
test('classify: network error is dead', () => {
  assert.equal(classify({ error: 'DNS failure (ENOTFOUND)' }).status, 'dead');
});
test('classify: vendor fixtures are blocked with the right vendor', () => {
  const want = { cloudflare: 'cloudflare', cloudflareJs: 'cloudflare', akamai: 'akamai', datadome: 'datadome', perimeterx: 'perimeterx', kasada: 'kasada', imperva: 'imperva', awsWaf: 'aws-waf' };
  for (const [k, vendor] of Object.entries(want)) {
    const c = classify(F[k]);
    assert.equal(c.status, 'blocked', k);
    assert.equal(c.vendor, vendor, k);
  }
});
test('classify: plain 403 and 429 are blocked with no vendor', () => {
  for (const k of ['plain403', 'plain429']) {
    const c = classify(F[k]);
    assert.equal(c.status, 'blocked');
    assert.equal(c.vendor, null);
  }
});
test('classify negative: vendor names in prose on a 200 page are not blocked', () => {
  assert.equal(detectVendor(F.ok), null);
  assert.equal(classify(F.ok).status, 'ok');
});
test('classify negative: passive challenge-platform script on a 200 page is ok', () => {
  assert.equal(classify(F.cloudflarePassive).status, 'ok');
});
test('classify negative: weak marker on a 404 is not a vendor hit', () => {
  assert.equal(detectVendor({ status: 404, headers: { server: 'AkamaiGHost' }, body: '' }), null);
});
test('classify: header names are case-insensitive', () => {
  assert.equal(detectVendor({ status: 403, headers: { 'CF-Mitigated': 'challenge' }, body: '' }), 'cloudflare');
});

// --- checking ---
test('check: ok link needs one attempt', async () => {
  const r = await checkUrl('https://a.example/', { fetchImpl: fakeFetch(F.ok), sleepImpl: noSleep });
  assert.equal(r.status, 'ok');
  assert.equal(r.attempts, 1);
});
test('check: 5xx is retried then reported dead', async () => {
  let calls = 0;
  const fetchImpl = fakeFetch(() => (calls++, F.serverError));
  const r = await checkUrl('https://a.example/', { fetchImpl, retries: 2, sleepImpl: noSleep });
  assert.equal(r.status, 'dead');
  assert.equal(calls, 3);
});
test('check: recovers when a retry succeeds', async () => {
  let calls = 0;
  const fetchImpl = fakeFetch(() => (calls++ === 0 ? F.serverError : F.ok));
  const r = await checkUrl('https://a.example/', { fetchImpl, retries: 2, sleepImpl: noSleep });
  assert.equal(r.status, 'ok');
  assert.equal(r.attempts, 2);
});
test('check: DNS failure is dead with a DNS reason', async () => {
  const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  const r = await checkUrl('https://gone.example/', { fetchImpl: fakeFetch({ throw: err }), retries: 0, sleepImpl: noSleep });
  assert.equal(r.status, 'dead');
  assert.match(r.reason, /DNS/);
});
test('check: blocked response is not retried', async () => {
  let calls = 0;
  const r = await checkUrl('https://a.example/', { fetchImpl: fakeFetch(() => (calls++, F.cloudflare)), retries: 3, sleepImpl: noSleep });
  assert.equal(r.status, 'blocked');
  assert.equal(r.vendor, 'cloudflare');
  assert.equal(calls, 1);
});
test('check: 404 is dead without retries', async () => {
  let calls = 0;
  const r = await checkUrl('https://a.example/', { fetchImpl: fakeFetch(() => (calls++, F.notFound)), retries: 3, sleepImpl: noSleep });
  assert.equal(r.status, 'dead');
  assert.equal(calls, 1);
});
test('check: default concurrency per host is 1', async () => {
  let active = 0;
  let peak = 0;
  const fetchImpl = async (url) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return fakeFetch(F.ok)(url);
  };
  const urls = ['https://a.example/1', 'https://a.example/2', 'https://a.example/3'];
  const rs = await checkAll(urls, { fetchImpl, hostDelayMs: 0, sleepImpl: noSleep });
  assert.equal(peak, 1);
  assert.deepEqual(rs.map((r) => r.url), urls);
});
test('check: different hosts run in parallel and concurrency can be raised', async () => {
  let active = 0;
  let peak = 0;
  const fetchImpl = async (url) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return fakeFetch(F.ok)(url);
  };
  await checkAll(['https://a.example/1', 'https://b.example/1'], { fetchImpl, hostDelayMs: 0 });
  assert.equal(peak, 2);
  peak = 0;
  await checkAll(['https://a.example/1', 'https://a.example/2'], { fetchImpl, hostDelayMs: 0, concurrencyPerHost: 2 });
  assert.equal(peak, 2);
});
test('check: polite delay is applied between requests to one host only', async () => {
  const waits = [];
  const sleepImpl = async (ms) => waits.push(ms);
  await checkAll(['https://a.example/1', 'https://a.example/2', 'https://b.example/1'], {
    fetchImpl: fakeFetch(F.ok),
    hostDelayMs: 1000,
    sleepImpl,
  });
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 0 && waits[0] <= 1000);
});

// --- ignore + cache ---
test('ignore: prefix, wildcard, regex and comments', () => {
  const ignored = parseIgnore('# c\nhttps://skip.example/\nhttps://*.wild.example/x\nre:/private/\n\n');
  assert.ok(ignored('https://skip.example/page'));
  assert.ok(ignored('https://a.wild.example/x'));
  assert.ok(ignored('https://z.example/private/doc'));
  assert.ok(!ignored('https://keep.example/'));
});
test('cache: fresh entries are reused, stale ones are not, dead is never stored', () => {
  const cache = {};
  const ok = { url: 'https://a.example/', status: 'ok' };
  store(cache, ok, 1000);
  store(cache, { url: 'https://d.example/', status: 'dead' }, 1000);
  assert.deepEqual(getFresh(cache, 'https://a.example/', 1500, 1000), ok);
  assert.equal(getFresh(cache, 'https://a.example/', 5000, 1000), null);
  assert.equal(getFresh(cache, 'https://d.example/', 1001, 1000), null);
});
test('cache: round-trips through disk and tolerates a corrupt file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buc-'));
  const path = join(dir, 'c.json');
  const cache = {};
  store(cache, { url: 'https://a.example/', status: 'blocked', vendor: 'akamai' }, 1);
  saveCache(path, cache);
  assert.equal(loadCache(path)['https://a.example/'].result.vendor, 'akamai');
  writeFileSync(path, '{not json');
  assert.deepEqual(loadCache(path), {});
  assert.deepEqual(loadCache(join(dir, 'missing.json')), {});
});

// --- reporting ---
const sample = [
  { url: 'https://ok.example/', status: 'ok' },
  { url: 'https://dead.example/', status: 'dead', reason: 'HTTP 404' },
  { url: 'https://blk.example/', status: 'blocked', vendor: 'datadome', reason: 'datadome challenge (HTTP 403)' },
  { url: 'https://mv.example/', status: 'redirected', reason: 'moved' },
];
test('report: exit code fails only on dead by default, on blocked with the opt-in', () => {
  const blockedOnly = sample.filter((r) => r.status !== 'dead');
  assert.equal(exitCode(sample), 1);
  assert.equal(exitCode(blockedOnly), 0);
  assert.equal(exitCode(blockedOnly, { failOnBlocked: true }), 1);
  assert.equal(exitCode([sample[0]], { failOnBlocked: true }), 0);
});
test('report: summary table lists non-ok links with vendor and source file', () => {
  const md = renderSummary(sample, new Map([['https://blk.example/', ['docs/a.md']]]));
  assert.match(md, /\| 1 \| 1 \| 1 \| 1 \|/);
  assert.match(md, /\| blocked \| datadome \| https:\/\/blk\.example\/ .*docs\/a\.md/);
  assert.ok(!md.includes('https://ok.example/'));
  assert.ok(md.indexOf('dead.example') < md.indexOf('blk.example'));
});
test('report: JSON artifact carries counts and per-link results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buc-'));
  const path = join(dir, 'r.json');
  writeResults(path, sample, new Map([['https://dead.example/', ['README.md']]]));
  const out = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(out.counts, countByStatus(sample));
  assert.equal(out.results.find((r) => r.status === 'blocked').vendor, 'datadome');
  assert.deepEqual(out.results.find((r) => r.status === 'dead').files, ['README.md']);
});

// --- packaging and copy ---
test('action.yml: node20 runtime, fail-on-blocked defaults to false, concurrency defaults to 1', () => {
  const y = readFileSync(here('../action.yml'), 'utf8');
  assert.match(y, /using: node20/);
  assert.match(y, /fail-on-blocked:[\s\S]*?default: 'false'/);
  assert.match(y, /concurrency-per-host:[\s\S]*?default: '1'/);
  assert.match(y, /branding:/);
  assert.ok(!/alterlab-api-key/.test(y));
});
test('README: one UTM-tagged alterlab.io link, three examples, no prohibited copy', () => {
  const r = readFileSync(here('../README.md'), 'utf8');
  const links = r.match(/https?:\/\/[^\s)]*alterlab\.io[^\s)]*/g) || [];
  assert.equal(links.length, 1);
  assert.ok(links[0].includes('utm_source=github-marketplace&utm_medium=readme&utm_campaign=blocked-url-check'));
  assert.equal((r.match(/^### \d\./gm) || []).length, 3);
  assert.ok(!/\b(bypass|defeat|circumvent|evade|stealth|undetectable|unsolvable|unbypassable)\b/i.test(r));
});
test('LICENSE is MIT and signatures are valid', () => {
  assert.match(readFileSync(here('../LICENSE'), 'utf8'), /^MIT License/);
  const sig = JSON.parse(readFileSync(here('../src/signatures.json'), 'utf8'));
  for (const v of sig.vendors) for (const p of [...v.strong_body, ...v.challenge_body]) new RegExp(p, 'i');
});
