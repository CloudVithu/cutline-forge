import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { benefitCheck, capacityUse, coaching, fmt, fmtPoints, goalCoverage, headline, naivePayer, nowShowing, originLabel, SCAN_HELP } from '../src/frontend/board/derive';
import { trimSentence } from '../src/frontend/shared/trim';
import { teamClass } from '../src/frontend/shared/teams';
import { replyText } from '../src/frontend/shared/types';
import { computeEpicCounterfactuals } from '../src/engine/counterfactuals';
import { solveCutline } from '../src/engine/mesDag';
import { getPreset } from '../src/presets';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import type { CutlineAllocationResult } from '../src/types/cutline';

const root = new URL('..', import.meta.url).pathname;
const css = readFileSync(join(root, 'src/frontend/shared/styles.css'), 'utf8');

// ---------------------------------------------------------------------------
// WCAG contrast, read straight from the CSS tokens.
// ---------------------------------------------------------------------------

function tokens(section: 'light' | 'dark'): Record<string, string> {
  const m = new RegExp(`/\\* @tokens ${section} \\*/([\\s\\S]*?)/\\* @end \\*/`).exec(css);
  if (!m) throw new Error(`No ${section} token block in styles.css`);
  return Object.fromEntries([...m[1]!.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/gi)].map((x) => [x[1]!, x[2]!.toLowerCase()]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const THEMES = ['light', 'dark'] as const;
const SURFACES = ['surface', 'raised', 'sunk'];
const TEXT = ['ink', 'soft', 'faint', 'accent', 'good', 'warn', 'bad', 'cut'];
const TEXT_ON_FILL: [string, string][] = [
  ['good', 'goodbg'],
  ['warn', 'warnbg'],
  ['bad', 'badbg'],
  ['ink', 'goodbg'],
  ['ink', 'warnbg'],
  ['ink', 'badbg'],
  ['accent-ink', 'accent'],
  ['surface', 'ink'],
];

describe.each(THEMES)('%s theme contrast (WCAG AA)', (theme) => {
  const t = tokens(theme);

  it('defines every token it needs, including 12 team colours', () => {
    for (const k of [...SURFACES, ...TEXT, 'goodbg', 'warnbg', 'badbg', 'accent-ink']) expect(t[k], k).toMatch(/^#[0-9a-f]{6}$/);
    for (let i = 0; i < 12; i++) expect(t[`team-${i}`], `team-${i}`).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each(TEXT.flatMap((fg) => SURFACES.map((bg) => [fg, bg] as const)))('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(TEXT_ON_FILL)('pill and button text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(Array.from({ length: 12 }, (_, i) => i))('team colour %i stands out from every surface by at least 3:1', (i) => {
    for (const bg of SURFACES) expect(contrast(t[`team-${i}`]!, t[bg]!)).toBeGreaterThanOrEqual(3);
  });

  it('team colours are all different', () => {
    const colours = Array.from({ length: 12 }, (_, i) => t[`team-${i}`]);
    expect(new Set(colours).size).toBe(12);
  });
});

describe('theme wiring', () => {
  it('the system dark-mode fallback uses exactly the dark tokens', () => {
    const block = /@media \(prefers-color-scheme: dark\) \{\s*html:not\(\[data-color-mode\]\) \{([\s\S]*?)\}\s*\}/.exec(css)![1]!;
    const fallback = Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/gi)].map((x) => [x[1]!, x[2]!.toLowerCase()]));
    const dark = tokens('dark');
    for (const [k, v] of Object.entries(fallback)) expect(dark[k], k).toBe(v);
    expect(Object.keys(fallback).length).toBeGreaterThanOrEqual(28);
  });

  it('Jira dark mode switches on [data-color-mode="dark"]', () => {
    expect(css).toContain("html[data-color-mode='dark']");
  });

  it.each(['board/main.tsx', 'panel/main.tsx'])('%s turns on Jira theming', (f) => {
    expect(readFileSync(join(root, 'src/frontend', f), 'utf8')).toContain('view.theme.enable()');
  });

  it('defines a class for each of the 12 team colours', () => {
    for (let i = 0; i < 12; i++) expect(css).toContain(`.t${i} { background: var(--team-${i}); fill: var(--team-${i}); }`);
  });

  it('cycles team colours after 12 teams', () => {
    expect([0, 5, 11, 12, 23].map(teamClass)).toEqual(['t0', 't5', 't11', 't0', 't11']);
  });

  it('does not use a thick left-border accent stripe', () => {
    expect(css).not.toMatch(/border-left:\s*[3-9]px/);
  });
});

// ---------------------------------------------------------------------------
// Bundle hygiene: browser bundles must not pull in Node or the network.
// ---------------------------------------------------------------------------

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

/** Documentation links inside library error messages, plus XML namespaces. None is fetched. */
const ALLOWED_URL_HOSTS = new Set([
  'react.dev',
  'developer.atlassian.com',
  'go.atlassian.com',
  'iframe-resizer.com',
  'www.w3.org',
  'your-site.atlassian.net', // placeholder text in the import dialog
]);

describe.each(['board-ui', 'panel-ui'])('built static/%s', (dir) => {
  const all = files(join(root, 'static', dir));
  const text = (exts: string[]) => all.filter((f) => exts.some((e) => f.endsWith(e))).map((f) => [f, readFileSync(f, 'utf8')] as const);

  it('has an index page, the icon, one stylesheet and its scripts', () => {
    const names = all.map((f) => f.slice(join(root, 'static', dir).length + 1));
    expect(names).toContain('index.html');
    expect(names).toContain('icon.svg');
    expect(names.filter((n) => n.endsWith('.css'))).toHaveLength(1);
    expect(names).toContain('THIRD_PARTY_NOTICES.txt');
    expect(names.every((n) => /^(index\.html|icon\.svg|THIRD_PARTY_NOTICES\.txt|assets\/[\w-]+\.(js|css))$/.test(n))).toBe(true);
  });

  it('contains no node:crypto or other Node built-ins', () => {
    for (const [f, src] of text(['.js'])) {
      expect(src, f).not.toMatch(/node:(crypto|fs|path|buffer)/);
      expect(src, f).not.toContain('createHash');
    }
  });

  it('loads nothing from other sites (no external fonts, CDNs or APIs)', () => {
    for (const [f, src] of text(['.html'])) expect(src, f).not.toMatch(/(src|href)="(https?:)?\/\//);
    for (const [f, src] of text(['.css'])) {
      expect(src, f).not.toMatch(/@import|url\(|@font-face/);
    }
    for (const [f, src] of text(['.js'])) {
      const hosts = [...src.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]!.toLowerCase());
      for (const h of hosts) expect(ALLOWED_URL_HOSTS.has(h), `${f}: ${h}`).toBe(true);
      expect(src, f).not.toMatch(/fetch\(\s*["'`]https?:/);
    }
  });

  it('uses relative asset paths so Forge can serve them', () => {
    const html = readFileSync(join(root, 'static', dir, 'index.html'), 'utf8');
    for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) expect(m[1]).toMatch(/^\.\/assets\//);
  });
});

describe('browser code imports only browser-safe modules', () => {
  const sources = files(join(root, 'src/frontend')).filter((f) => /\.tsx?$/.test(f));

  it('finds the frontend sources', () => {
    expect(sources.length).toBeGreaterThanOrEqual(10);
  });

  it.each(sources.map((f) => [f.slice(root.length)]))('%s', (rel) => {
    const src = readFileSync(join(root, rel), 'utf8');
    for (const m of src.matchAll(/from '([^']+)'/g)) {
      const spec = m[1]!;
      const ok =
        spec === 'react' ||
        spec === 'react-dom/client' ||
        spec === '@forge/bridge' ||
        spec.startsWith('./') ||
        spec.startsWith('../shared/') ||
        spec === '../../engine/money' ||
        spec.startsWith('../../types/');
      expect(ok, `${rel} imports ${spec}`).toBe(true);
    }
    expect(src).not.toMatch(/style=\{\{/);
  });
});

// ---------------------------------------------------------------------------
// Plain-English display helpers.
// ---------------------------------------------------------------------------

describe('display helpers', () => {
  const res = solveCutline(q3GtmOps) as CutlineAllocationResult;

  it('keeps the flagship headline shape', () => {
    expect(headline(q3GtmOps, res)).toBe('10 of 16 epics funded, $888,000 of $900,000 used.');
  });

  it.each([
    [0, '$0'],
    [12345678, '$123,456.78'],
    [90000000, '$900,000'],
    [-150, '-$1.50'],
  ])('formats %i cents as %s', (cents, text) => {
    expect(fmt(cents)).toBe(text);
  });

  it('coaches HR-108 with the exact trim sentence', () => {
    const [cf] = computeEpicCounterfactuals(q3GtmOps, res, { onlyIds: ['HR-108'] });
    expect(coaching(cf)).toEqual({ text: 'Trim $46,251.00 (to $48,749.00) to make the cut', tryCents: 4_874_900 });
  });

  it('flags a trim that removes most of the epic (LT-20)', () => {
    const c = coaching({ initiativeId: 'X', issueKey: 'X', status: 'TRIM_AVAILABLE', currentCostCents: 7_800_000, maxFundableCostCents: 759_900, requiredTrimCents: 7_040_100, limitingFactor: 'BUDGET_SHARE' as never, limitingReason: '', solverCalls: 1 });
    expect(c.text).toBe('Trim $70,401.00 (to $7,599.00) to make the cut: 90% of its cost, so in practice defer it unless the budget grows');
  });

  it.each([
    ['CUT planning round', 'jira-scan', 'Now showing: CUT planning round (Live Jira scan)'],
    ['Cutline QBR test', 'confluence-import', 'Now showing: Cutline QBR test (Confluence import)'],
    ['Q3 go-to-market and operations plan', 'preset', 'Now showing: Q3 go-to-market and operations plan (Built-in example - made-up numbers)'],
  ])('names the plan on screen, not the example in the picker (LT-14): %s', (title, origin, line) => {
    expect(nowShowing(title, origin)).toBe(line);
  });

  it('the board and the Jira panel share one trim sentence, with the large-trim note (LT-26)', () => {
    expect(trimSentence(7_040_100, 759_900)).toBe('Trim $70,401.00 (to $7,599.00) to make the cut: 90% of its cost, so in practice defer it unless the budget grows');
    expect(trimSentence(4_625_100, 4_874_900)).toBe('Trim $46,251.00 (to $48,749.00) to make the cut');
    const panel = readFileSync('src/frontend/panel/main.tsx', 'utf8');
    expect(panel).toContain('trimSentence(');
    expect(panel).not.toMatch(/Trim \{formatCentsExact/);
  });

  it('the scan dialog says costs can come from the description (LT-25)', () => {
    expect(SCAN_HELP).toContain('an "Estimated cost:" line in the description');
    expect(readFileSync('src/frontend/board/App.tsx', 'utf8')).toContain('{SCAN_HELP}');
  });

  it('writes point totals with thousands separators (LT-05)', () => {
    expect(fmtPoints(4300)).toBe('4,300');
    expect(fmtPoints(13)).toBe('13');
  });

  it('gives the plain reason when trimming cannot help', () => {
    const c = coaching({
      initiativeId: 'X',
      issueKey: 'X',
      status: 'ZERO_SUPPORT',
      currentCostCents: 1,
      maxFundableCostCents: null,
      requiredTrimCents: null,
      limitingFactor: 'NO_SUPPORT',
      limitingReason: 'No team gave this epic any priority points, so no budget share is spent on it.',
      solverCalls: 1,
    });
    expect(c).toEqual({ text: 'No team gave this epic any priority points, so no budget share is spent on it.', tryCents: null });
    expect(coaching(undefined).tryCents).toBeNull();
  });

  it('shows every team paying less than its estimated benefit on the Customer Proof Hub', () => {
    const hub = res.funded.find((f) => f.initiativeId === 'CS-401')!;
    expect(benefitCheck(q3GtmOps.initiatives.find((x) => x.id === 'CS-401')!, hub)).toBe('below');
  });

  it('describes naive payment rules', () => {
    expect(naivePayer(q3GtmOps, q3GtmOps.initiatives.find((x) => x.id === 'CS-401')!)).toBe('Even split across Marketing, Sales, Customer Support');
    expect(naivePayer(q3GtmOps, q3GtmOps.initiatives.find((x) => x.id === 'HR-108')!)).toBe('HR pays 100%');
  });

  it('covers every goal in the Q3 plan and fills the legal review pool', () => {
    expect(goalCoverage(q3GtmOps, res.fundedIds).every((g) => g.funded > 0)).toBe(true);
    const [pool] = capacityUse(q3GtmOps, res.fundedIds);
    expect(pool!.used).toBeLessThanOrEqual(pool!.max);
  });

  it('flags a goal with nothing funded', () => {
    expect(goalCoverage(q3GtmOps, []).every((g) => g.funded === 0)).toBe(true);
  });

  it.each([
    ['preset', 'Built-in example - made-up numbers'],
    ['jira-scan', 'Live Jira scan'],
    ['confluence-import', 'Confluence import'],
    ['project-cutline', 'Saved project cutline'],
    ['seeded', 'Sample epics created in Jira'],
  ])('labels the %s origin', (origin, label) => {
    expect(originLabel(origin)).toBe(label);
  });

  it('reads replies from either summary or message', () => {
    expect(replyText({ ok: true, summary: 'a' })).toBe('a');
    expect(replyText({ ok: false, message: 'b' })).toBe('b');
    expect(replyText({ ok: false })).toBe('Cutline could not answer.');
  });

  it('every preset summary is plain ASCII', () => {
    for (const id of ['q3-gtm-ops', 'annual-marketing-mix', 'shared-ops-enablement', 'balanced-consensus']) expect(getPreset(id)!.summary).toMatch(/^[\x20-\x7e]*$/);
  });
});
