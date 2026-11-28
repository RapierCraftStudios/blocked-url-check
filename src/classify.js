import { readFileSync } from 'node:fs';

const SIGNATURES = JSON.parse(
  readFileSync(new URL('./signatures.json', import.meta.url), 'utf8'),
);
const CHALLENGE_STATUSES = new Set(SIGNATURES.challenge_statuses);

const compile = (list) => list.map((p) => new RegExp(p, 'i'));
const VENDORS = SIGNATURES.vendors.map((v) => ({
  vendor: v.vendor,
  strongBody: compile(v.strong_body),
  challengeBody: compile(v.challenge_body),
  strongHeaders: v.strong_headers.map((h) => ({ name: h.name, value: h.value ? new RegExp(h.value, 'i') : null })),
  challengeHeaders: v.challenge_headers.map((h) => ({ name: h.name, value: h.value ? new RegExp(h.value, 'i') : null })),
}));

const headerHit = (headers, rules) =>
  rules.some((r) => {
    const value = headers[r.name];
    return value !== undefined && (r.value === null || r.value.test(value));
  });

/** Lowercase header names. */
export function lowerHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = String(v);
  return out;
}

/**
 * Detect the anti-bot vendor behind a response, or null.
 * Strong markers classify at any status; weaker markers only on challenge statuses.
 */
export function detectVendor({ status, headers = {}, body = '' }) {
  const h = lowerHeaders(headers);
  const challengeStatus = CHALLENGE_STATUSES.has(status);
  for (const v of VENDORS) {
    if (headerHit(h, v.strongHeaders) || v.strongBody.some((re) => re.test(body))) return v.vendor;
    if (challengeStatus && (headerHit(h, v.challengeHeaders) || v.challengeBody.some((re) => re.test(body)))) {
      return v.vendor;
    }
  }
  return null;
}

/**
 * Classify a fetch outcome as ok / dead / blocked / redirected.
 * `res` is {status, headers, body, redirected, finalUrl} or {error}.
 */
export function classify(res) {
  if (res.error) return { status: 'dead', vendor: null, reason: res.error };
  const { status } = res;
  const vendor = detectVendor(res);
  if (vendor) return { status: 'blocked', vendor, reason: `${vendor} challenge (HTTP ${status})` };
  if (status === 401 || status === 403 || status === 429) {
    return { status: 'blocked', vendor: null, reason: `HTTP ${status} without a known vendor` };
  }
  if (status >= 200 && status < 300) {
    return res.redirected
      ? { status: 'redirected', vendor: null, reason: `redirected to ${res.finalUrl}` }
      : { status: 'ok', vendor: null, reason: `HTTP ${status}` };
  }
  if (status >= 300 && status < 400) return { status: 'redirected', vendor: null, reason: `HTTP ${status}` };
  return { status: 'dead', vendor: null, reason: `HTTP ${status}` };
}
