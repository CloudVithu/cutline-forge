#!/usr/bin/env node
/**
 * Writes THIRD_PARTY_NOTICES.txt (everything Cutline ships) and
 * src/frontend/public/THIRD_PARTY_NOTICES.txt (what the browser UI ships),
 * using the licence files inside node_modules and the package-lock.json
 * dependency closure of every runtime import.
 *
 *   node scripts/generate-notices.mjs          write both files
 *   node scripts/generate-notices.mjs --check  exit 1 if either is out of date
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const pkgs = lock.packages;

/**
 * Packages that actually end up in the browser bundles, read from Vite source
 * maps of both UIs (2026-12-02). @forge/bridge's lockfile closure is much
 * larger, but the bundler only keeps what is imported. If the UI's imports
 * change, rebuild with sourcemaps and update this list.
 */
export const UI_PACKAGES = ['@forge/bridge', '@forge/egress', '@forge/i18n', 'iframe-resizer', 'lodash', 'react', 'react-dom', 'tslib'];
export const BACKEND_ROOTS = ['@forge/api', '@forge/kvs', '@forge/resolver'];

/** Resolves a dependency the way Node does: nearest node_modules first. */
function resolve(name, from) {
  let base = from;
  for (;;) {
    const key = `${base ? `${base}/` : ''}node_modules/${name}`;
    if (pkgs[key]) return key;
    if (!base) return null;
    const i = base.lastIndexOf('/node_modules/');
    base = i < 0 ? '' : base.slice(0, i);
  }
}

export function closure(roots) {
  const seen = new Map();
  const walk = (key) => {
    if (seen.has(key)) return;
    seen.set(key, pkgs[key]);
    for (const dep of Object.keys(pkgs[key].dependencies ?? {})) {
      const k = resolve(dep, key);
      if (k) walk(k);
    }
  };
  for (const r of roots) walk(`node_modules/${r}`);
  return [...seen.entries()]
    .map(([key, meta]) => ({ key, name: key.replace(/^.*node_modules\//, ''), version: meta.version, license: meta.license ?? 'UNKNOWN' }))
    .filter((p, i, all) => all.findIndex((q) => q.name === p.name && q.version === p.version) === i)
    .sort((a, b) => (a.name === b.name ? (a.version < b.version ? -1 : 1) : a.name < b.name ? -1 : 1));
}

/** The top-level installed copy of each named package (no dependency walk). */
export function exact(names) {
  return names.map((name) => {
    const key = `node_modules/${name}`;
    if (!pkgs[key]) throw new Error(`${name} is not installed`);
    return { key, name, version: pkgs[key].version, license: pkgs[key].license ?? 'UNKNOWN' };
  });
}

const MIT_TEMPLATE = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function licenceText(p) {
  const dir = join(root, p.key);
  const file = existsSync(dir) ? readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f)) : undefined;
  if (file) return { text: readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim(), source: file };
  const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const author = typeof meta.author === 'string' ? meta.author : (meta.author?.name ?? meta.name);
  if (p.license === 'ISC') {
    return {
      text: `ISC License\n\nCopyright (c) ${author.replace(/\s*[<(].*$/, '')}\n\nPermission to use, copy, modify, and/or distribute this software for any\npurpose with or without fee is hereby granted, provided that the above\ncopyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES\nWITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF\nMERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR\nANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES\nWHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN\nACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF\nOR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
      source: 'no licence file in the package; standard ISC text with the author named in its package.json',
    };
  }
  if (p.license === 'MIT') {
    return {
      text: MIT_TEMPLATE(author.replace(/\s*[<(].*$/, '')),
      source: 'no licence file in the package; standard MIT text with the author named in its package.json',
    };
  }
  return { text: `Licence: ${p.license} (no licence file in the package).`, source: 'package.json' };
}

function render(title, groups) {
  const out = [
    title,
    '='.repeat(title.length),
    '',
    'Cutline itself is not open-source licensed (see package.json). This file lists',
    'the third-party packages that may be included in the files Cutline ships,',
    'found from package-lock.json, with the licence text each package provides.',
    'Packages marked "Atlassian Developer Terms" are not open source; Atlassian',
    'grants their use under those terms.',
    '',
  ];
  for (const { heading, list } of groups) {
    out.push(heading, '-'.repeat(heading.length), '');
    for (const p of list) out.push(`  ${p.name} ${p.version} (${p.license.startsWith('SEE LICENSE') ? 'Atlassian Developer Terms' : p.license})`);
    out.push('');
  }
  const all = new Map();
  for (const { list } of groups) for (const p of list) all.set(`${p.name}@${p.version}`, p);
  out.push('Licence texts', '-------------', '');
  for (const p of [...all.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const { text, source } = licenceText(p);
    out.push('*'.repeat(72), `${p.name} ${p.version}`, `Source: ${source}`, '*'.repeat(72), '', text, '');
  }
  const ascii = out
    .join('\n')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u00a9/g, '(c)')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x09\x0a\x20-\x7e]/g, '?');
  return `${ascii}\n`;
}

const ui = exact(UI_PACKAGES);
const backend = closure(BACKEND_ROOTS);
const files = [
  [join(root, 'THIRD_PARTY_NOTICES.txt'), render('Cutline - third-party notices', [
    { heading: 'Browser UI (static/board-ui, static/panel-ui)', list: ui },
    { heading: 'Forge functions (src/index.ts bundle)', list: backend },
  ])],
  [join(root, 'src/frontend/public/THIRD_PARTY_NOTICES.txt'), render('Cutline browser UI - third-party notices', [
    { heading: 'Browser UI (static/board-ui, static/panel-ui)', list: ui },
  ])],
];

if (process.argv.includes('--check')) {
  const stale = files.filter(([f, text]) => !existsSync(f) || readFileSync(f, 'utf8') !== text).map(([f]) => f);
  if (stale.length > 0) {
    console.error(`Out of date: ${stale.join(', ')}. Run node scripts/generate-notices.mjs`);
    process.exit(1);
  }
  console.log('Third-party notices are up to date.');
} else {
  for (const [f, text] of files) writeFileSync(f, text);
  console.log(`Wrote notices for ${ui.length} UI and ${backend.length} backend packages.`);
}
