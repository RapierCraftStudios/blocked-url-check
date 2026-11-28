import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const URL_RE = /https?:\/\/[^\s<>"'`\\]+/gi;
const SKIP_DIRS = new Set(['node_modules', '.git']);

function trimTrailing(url) {
  let u = url;
  for (;;) {
    const last = u[u.length - 1];
    if (/[.,;:!?*_]/.test(last)) u = u.slice(0, -1);
    else if (last === ')' && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
    else if (last === ']' && (u.match(/\[/g) || []).length < (u.match(/\]/g) || []).length) u = u.slice(0, -1);
    else return u;
  }
}

/** Extract unique http(s) links from Markdown or HTML text. Fragments are dropped. */
export function extractLinks(text) {
  const seen = new Set();
  for (const m of text.matchAll(URL_RE)) {
    let url = trimTrailing(m[0]).split('#')[0];
    if (/[{}$]/.test(url)) continue; // template placeholder
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    if (['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(parsed.hostname)) continue;
    seen.add(url);
  }
  return [...seen];
}

function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.isFile()) out.push(p);
  }
}

/** Expand newline-separated globs relative to cwd; returns sorted relative POSIX paths. */
export function expandGlobs(patterns, cwd = '.') {
  const list = patterns.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return [];
  const regs = list.map((g) => globToRegExp(g.replace(/^\.\//, '')));
  const all = [];
  walk(cwd, all);
  return all
    .map((f) => relative(cwd, f).split(sep).join('/'))
    .filter((f) => regs.some((r) => r.test(f)))
    .sort();
}

/** Links per file; returns Map<url, string[]> of the files that reference each URL. */
export function collectLinks(files, cwd = '.') {
  const sources = new Map();
  for (const f of files) {
    if (!statSync(join(cwd, f)).isFile()) continue;
    for (const url of extractLinks(readFileSync(join(cwd, f), 'utf8'))) {
      if (!sources.has(url)) sources.set(url, []);
      sources.get(url).push(f);
    }
  }
  return sources;
}
