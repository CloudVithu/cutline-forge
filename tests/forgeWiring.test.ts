import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const manifest = read('manifest.yml');

function files(dir: string, exts: string[]): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p, exts);
    return exts.some((e) => p.endsWith(e)) ? [p] : [];
  });
}

const srcFiles = files(join(root, 'src'), ['.ts', '.tsx']);

// ---------------------------------------------------------------------------
// Every product API call, by method and path template.
// ---------------------------------------------------------------------------

interface CallSite {
  file: string;
  product: 'jira' | 'confluence';
  method: string;
  path: string;
}

/** Finds api.jira / api.confluence calls and reads their route template and method. */
function callSites(): CallSite[] {
  const out: CallSite[] = [];
  for (const file of srcFiles) {
    const src = readFileSync(file, 'utf8');
    const re = /\bapi\.(jira|confluence)\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const rest = src.slice(m.index, m.index + 600);
      const tpl = /route`([^`]*)`/.exec(rest);
      if (!tpl) continue;
      const after = rest.slice(tpl.index + tpl[0].length);
      const end = after.search(/\bapi\.(jira|confluence)\b/);
      const window = end >= 0 ? after.slice(0, end) : after;
      const method = /method:\s*'(GET|POST|PUT|DELETE)'/.exec(window.slice(0, 220))?.[1] ?? 'GET';
      const path = tpl[1]!.split('?')[0]!.replace(/\$\{[^}]*\}/g, '{}');
      out.push({ file: file.slice(root.length), product: m[1] as 'jira' | 'confluence', method, path });
    }
  }
  return out;
}

/**
 * Classic OAuth scope required by each endpoint, from the Jira Cloud REST v3
 * and Confluence Cloud REST v2 reference pages. Confluence v2 page and space
 * reads need read:page:confluence and read:space:confluence;
 * read:confluence-content.summary is a v1-era scope that Cutline does not
 * use and does not request.
 */
const SCOPE_FOR: Record<string, string> = {
  'GET /rest/api/3/myself': 'read:jira-user',
  'GET /rest/api/3/serverInfo': 'read:jira-user',
  'GET /rest/api/3/mypermissions': 'read:jira-work',
  'GET /rest/api/3/project/search': 'read:jira-work',
  'GET /rest/api/3/field': 'read:jira-work',
  'POST /rest/api/3/search/jql': 'read:jira-work',
  'GET /rest/api/3/issue/{}': 'read:jira-work',
  'GET /rest/api/3/issue/createmeta/{}/issuetypes': 'write:jira-work',
  'POST /rest/api/3/issue': 'write:jira-work',
  'PUT /rest/api/3/issue/{}': 'write:jira-work',
  'POST /rest/api/3/issue/{}/comment': 'write:jira-work',
  'POST /rest/api/3/issueLink': 'write:jira-work',
  'DELETE /rest/api/3/issueLink/{}': 'write:jira-work',
  'GET /wiki/api/v2/spaces': 'read:space:confluence',
  'GET /wiki/api/v2/pages/{}': 'read:page:confluence',
  'POST /wiki/api/v2/pages': 'write:page:confluence',
  'PUT /wiki/api/v2/pages/{}': 'write:page:confluence',
};

/** Scopes needed by platform features rather than REST calls. */
const PLATFORM_SCOPES: Record<string, { reason: string; evidence: [string, RegExp] }> = {
  'storage:app': { reason: 'Forge KVS storage', evidence: ['src/services/forgeStore.ts', /from '@forge\/kvs'/] },
  'report:personal-data': { reason: 'weekly privacy.reportPersonalData', evidence: ['src/index.ts', /privacy\.reportPersonalData\(/] },
};

function manifestScopes(): string[] {
  return manifest
    .split('scopes:\n')[1]!
    .split('\n')
    .map((l) => /^\s*- ([a-z:.-]+)\s*$/.exec(l)?.[1])
    .filter((x): x is string => !!x);
}

describe('permissions: every call covered, every scope used', () => {
  const sites = callSites();
  const used = new Set(sites.map((s) => `${s.method} ${s.path}`));

  it('finds the product calls (control: there are more than 20)', () => {
    expect(sites.length).toBeGreaterThan(20);
    expect(sites.every((s) => s.path.startsWith(s.product === 'jira' ? '/rest/api/3/' : '/wiki/api/v2/'))).toBe(true);
  });

  it('every endpoint in the code has a known scope', () => {
    for (const s of sites) expect(SCOPE_FOR[`${s.method} ${s.path}`], `${s.file}: ${s.method} ${s.path}`).toBeDefined();
  });

  it('the scope table has no endpoints the code no longer calls', () => {
    expect(Object.keys(SCOPE_FOR).sort()).toEqual([...used].sort());
  });

  it('every needed scope is in manifest.yml', () => {
    const declared = new Set(manifestScopes());
    for (const s of sites) expect(declared.has(SCOPE_FOR[`${s.method} ${s.path}`]!), `${s.method} ${s.path}`).toBe(true);
  });

  it('every scope in manifest.yml is justified by code (the 8 committed scopes)', () => {
    const justified = new Set([...Object.values(SCOPE_FOR), ...Object.keys(PLATFORM_SCOPES)]);
    expect(manifestScopes().sort()).toEqual([...justified].sort());
    expect(manifestScopes()).toHaveLength(8);
    for (const [, { evidence }] of Object.entries(PLATFORM_SCOPES)) expect(read(evidence[0])).toMatch(evidence[1]);
  });

  it('asks for no broad or unrelated scopes and no outside network access', () => {
    const scopes = manifestScopes();
    for (const bad of ['manage:jira-configuration', 'read:confluence-content.summary', 'write:confluence-content']) expect(scopes).not.toContain(bad);
    expect(scopes.some((s) => s.startsWith('read:graph:'))).toBe(false);
    expect(manifest).not.toMatch(/^\s*external:/m);
  });
});

// ---------------------------------------------------------------------------
// Manifest shape and limits.
// ---------------------------------------------------------------------------

describe('manifest.yml limits', () => {
  const rovo = /^ {2}rovo:\n([\s\S]*?)\n {2}runtime:/m.exec(manifest)?.[1] ?? '';

  it('declares app.rovo with a short tag, description and keywords', () => {
    const tag = /^ {4}tag: (\S+)$/m.exec(rovo)?.[1];
    const desc = /^ {4}description: "(.*)"$/m.exec(rovo)?.[1];
    const keywords = [...rovo.matchAll(/^ {6}- (\S+)$/gm)].map((m) => m[1]!);
    expect(tag).toBe('cutln');
    expect(tag!.length).toBeLessThanOrEqual(8);
    expect(desc!.length).toBeLessThanOrEqual(100);
    expect(keywords.length).toBeGreaterThan(0);
    expect(keywords.length).toBeLessThanOrEqual(5);
    for (const k of keywords) expect(k).toMatch(/^[a-z]+$/);
  });

  it('keeps function keys at 23 characters or fewer', () => {
    const block = manifest.split('  function:\n')[1]!.split('\nresources:')[0]!;
    const keys = [...block.matchAll(/- key: (\S+)/g)].map((m) => m[1]!);
    expect(keys).toHaveLength(7);
    for (const k of keys) expect(k.length, k).toBeLessThanOrEqual(23);
  });

  it('keeps names at 30, descriptions at 255 and starters at 85 characters', () => {
    for (const m of manifest.matchAll(/^\s+name: "(.*)"$/gm)) expect(m[1]!.length, m[1]).toBeLessThanOrEqual(30);
    for (const m of manifest.matchAll(/^\s+description: "(.*)"$/gm)) expect(m[1]!.length).toBeLessThanOrEqual(255);
    const starters = manifest.split('conversationStarters:\n')[1]!.split('      actions:')[0]!;
    for (const s of starters.trim().split('\n')) expect(s.replace(/^\s*- "|"$/g, '').length).toBeLessThanOrEqual(85);
  });

  it('marks every action input required: true or false', () => {
    const inputs = [...manifest.matchAll(/^ {8}(\w+):\n((?: {10}.+\n)+)/gm)];
    expect(inputs).toHaveLength(8);
    for (const [, name, body] of inputs) expect(body, name).toMatch(/^ {10}required: (true|false)$/m);
  });

  it('has no Confluence macro and no compatibility block', () => {
    expect(manifest).not.toMatch(/^\s*macro:/m);
    expect(manifest).not.toMatch(/^\s*compatibility:/m);
  });
});

// ---------------------------------------------------------------------------
// No app-level access and no network calls of our own.
// ---------------------------------------------------------------------------

describe('no asApp and no outside network calls', () => {
  it('never calls asApp() in src/', () => {
    for (const f of srcFiles) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\basApp\s*\(/);
  });

  it('src/ makes no network calls of its own', () => {
    for (const f of srcFiles) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/);
    }
  });

  it.each(['board-ui', 'panel-ui'])('static/%s bundles contain no XHR, WebSocket, beacon or external fetch', (dir) => {
    const js = files(join(root, 'static', dir), ['.js']);
    expect(js.length).toBeGreaterThan(0);
    for (const f of js) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/XMLHttpRequest|new WebSocket|sendBeacon|new EventSource/);
      // Library fetch calls exist (own assets, Forge-provided URLs); none has a literal outside address.
      expect(src, f).not.toMatch(/fetch\(\s*["'`]https?:/);
    }
  });

  it('the scheduled privacy job logs counts only', () => {
    const idx = read('src/index.ts');
    const logs = [...idx.matchAll(/console\.(log|info|warn|error)\(([^)]*)\)/g)].map((m) => m[2]!.trim());
    expect(logs).toEqual(["'cutline privacy cycle', counts"]);
  });

  it('failed calls log only the call name, the error code and the error class (LT-23)', () => {
    const ws = read('src/services/workspace.ts');
    const logs = [...ws.matchAll(/console\.(log|info|warn|error)\(([^;]*?)\);/g)].map((m) => m[2]!.replace(/\s+/g, ' ').trim());
    expect(logs).toEqual([
      "'cutline call failed', { call: name, code, errorClass: e instanceof Error ? e.constructor.name : typeof e }",
      "'cutline call failed', { call: name, code: 'DEADLINE_EXCEEDED', errorClass: 'timeout' }",
    ]);
  });

  it('nothing else in the backend logs', () => {
    for (const f of srcFiles.filter((x) => !x.endsWith('index.ts') && !x.endsWith('services/workspace.ts'))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/console\.(log|info|warn|error)\(/);
    }
  });
});

// ---------------------------------------------------------------------------
// The judge guide only names labels that really exist.
// ---------------------------------------------------------------------------

/** UI text pieces from the frontend, with {expr} and ${expr} turned into wildcards. */
function uiTemplates(): RegExp[] {
  const out: RegExp[] = [];
  for (const f of files(join(root, 'src/frontend'), ['.tsx', '.ts'])) {
    const src = readFileSync(f, 'utf8');
    const pieces = [
      ...[...src.matchAll(/>([^<>]*)</g)].map((m) => m[1]!),
      ...[...src.matchAll(/'([^'\n]{3,})'/g)].map((m) => m[1]!),
      ...[...src.matchAll(/"([^"\n]{3,})"/g)].map((m) => m[1]!),
      ...[...src.matchAll(/`([^`]{3,})`/g)].map((m) => m[1]!),
    ];
    for (const raw of pieces) {
      const text = raw.replace(/\s+/g, ' ').trim();
      const literal = text.replace(/\$?\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '');
      if ((literal.match(/[A-Za-z]/g) ?? []).length < 4) continue;
      const parts = text.split(/\$?\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g).map((p) => p.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&'));
      out.push(new RegExp(`^${parts.join('.+?')}$`));
    }
  }
  return out;
}

describe('JUDGE_TESTING_GUIDE.md', () => {
  const guide = read('JUDGE_TESTING_GUIDE.md').replace(/\s*\n\s*/g, ' ');
  const labels = [...new Set([...guide.matchAll(/\*\*([^*]+?)\*\*/g)].map((m) => m[1]!))];
  const templates = uiTemplates();

  it('names at least 25 on-screen labels', () => {
    expect(labels.length).toBeGreaterThanOrEqual(25);
  });

  it.each(labels)('"%s" exists in the UI or manifest', (label) => {
    const inManifest = manifest.includes(label);
    const inUi = templates.some((t) => t.test(label));
    expect(inManifest || inUi, label).toBe(true);
  });

  it('the label check catches a made-up label (control)', () => {
    expect(templates.some((t) => t.test('Approve the whole budget instantly'))).toBe(false);
    expect(manifest.includes('Approve the whole budget instantly')).toBe(false);
  });

  it('quotes the real flagship numbers', () => {
    expect(guide).toContain('10 of 16 epics funded, $888,000 of $900,000 used.');
    expect(guide).toContain('Trim $46,251.00 (to $48,749.00) to make the cut');
  });

  it.each(['README.md', 'JUDGE_TESTING_GUIDE.md', 'SECURITY_AND_PRIVACY.md'])('%s is plain ASCII', (f) => {
    expect(read(f)).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
  });
});

// ---------------------------------------------------------------------------
// Third-party licences.
// ---------------------------------------------------------------------------

describe('third-party notices and licences', () => {
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { license?: string; dev?: boolean; devOptional?: boolean; version?: string }> };
  const production = Object.entries(lock.packages).filter(([k, p]) => k && !p.dev && !p.devOptional);

  it('no production dependency is GPL, LGPL or AGPL', () => {
    expect(production.length).toBeGreaterThan(50);
    for (const [k, p] of production) expect(p.license ?? '', k).not.toMatch(/GPL/i);
    expect(read('package.json')).not.toMatch(/GPL/i);
  });

  it('iframe-resizer stays on the MIT-licensed 4.x line', () => {
    expect(lock.packages['node_modules/iframe-resizer']!.version).toMatch(/^4\./);
    expect(lock.packages['node_modules/iframe-resizer']!.license).toBe('MIT');
  });

  it('the notices files are up to date with node_modules', () => {
    expect(() => execFileSync('node', [join(root, 'scripts/generate-notices.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  it.each(['THIRD_PARTY_NOTICES.txt', 'src/frontend/public/THIRD_PARTY_NOTICES.txt', 'static/board-ui/THIRD_PARTY_NOTICES.txt', 'static/panel-ui/THIRD_PARTY_NOTICES.txt'])(
    '%s lists the browser packages with their licences',
    (f) => {
      const text = read(f);
      for (const name of ['react 19.3.1 (MIT)', 'react-dom 19.3.1 (MIT)', 'iframe-resizer 4.4.5 (MIT)', '@forge/bridge 7.4.0 (Atlassian Developer Terms)']) {
        expect(text).toContain(name);
      }
      expect(text).toContain('Permission is hereby granted, free of charge');
      expect(text).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
    },
  );

  it('the root notices also cover the Forge function packages', () => {
    const text = read('THIRD_PARTY_NOTICES.txt');
    for (const name of ['@forge/api 8.5.1', '@forge/kvs 2.1.3', '@forge/resolver 2.0.2']) expect(text).toContain(name);
    expect(text).toContain('Atlassian Developer Terms');
  });
});
