import { writeFileSync } from 'node:fs';

const ORDER = ['dead', 'blocked', 'redirected', 'ok'];

export function countByStatus(results) {
  const counts = { ok: 0, dead: 0, blocked: 0, redirected: 0 };
  for (const r of results) counts[r.status]++;
  return counts;
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Job summary: counts, then a table of every non-ok link (ok links only counted). */
export function renderSummary(results, sources = new Map()) {
  const c = countByStatus(results);
  const lines = [
    '## Blocked URL Check',
    '',
    `| ok | dead | blocked | redirected |`,
    `| --- | --- | --- | --- |`,
    `| ${c.ok} | ${c.dead} | ${c.blocked} | ${c.redirected} |`,
    '',
  ];
  const rows = results
    .filter((r) => r.status !== 'ok')
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.url.localeCompare(b.url));
  if (rows.length) {
    lines.push('| Status | Vendor | URL | Detail | Found in |', '| --- | --- | --- | --- | --- |');
    for (const r of rows) {
      lines.push(
        `| ${r.status} | ${cell(r.vendor || '')} | ${cell(r.url)} | ${cell(r.reason)} | ${cell((sources.get(r.url) || []).join(', '))} |`,
      );
    }
  } else lines.push('All links are reachable.');
  return lines.join('\n') + '\n';
}

/** Exit code: dead links fail the job; blocked links fail it only with failOnBlocked. */
export function exitCode(results, { failOnBlocked = false } = {}) {
  const c = countByStatus(results);
  return c.dead > 0 || (failOnBlocked && c.blocked > 0) ? 1 : 0;
}

export function writeResults(path, results, sources = new Map()) {
  const out = results.map((r) => ({ ...r, files: sources.get(r.url) || [] }));
  writeFileSync(path, JSON.stringify({ counts: countByStatus(results), results: out }, null, 2));
}
