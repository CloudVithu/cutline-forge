import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { solveCutline } from '../src/engine/mesDag';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import {
  ACTION_DEADLINE_MS,
  ACTION_HANDLERS,
  NO_SNAPSHOT_CODE,
  compareNaiveRanking,
  evaluateCutlineRound,
  explainEpicFunding,
  loadPlanningPreset,
  scaleRoundBudget,
  simulateBudgetShock,
  type ActionResponse,
} from '../src/services/actions';
import { workingKey, accountKey, undoKey } from '../src/services/keys';
import { registerAccount, runPrivacyCycle } from '../src/services/privacy';
import type { WorkingRoundRecord } from '../src/types/workspace';
import { MemoryStore } from './helpers/store';

const ME = 'acc-test-1';
const env = () => ({ store: new MemoryStore(), accountId: ME });
const ASCII = /^[\x20-\x7e\n]*$/;
const HEX64 = /^[0-9a-f]{64}$/;

function snapshotIsSafe(r: ActionResponse): void {
  expect(r.snapshotCode === NO_SNAPSHOT_CODE || HEX64.test(r.snapshotCode)).toBe(true);
  if (!r.ok) expect(r.snapshotCode).toBe(NO_SNAPSHOT_CODE);
}

async function withCycleSaved() {
  const e = env();
  const round = JSON.parse(JSON.stringify(q3GtmOps)) as typeof q3GtmOps;
  round.initiatives.find((x) => x.id === 'OPS-101')!.blockedByIds = ['MKT-201'];
  const rec: WorkingRoundRecord = { round, origin: 'preset', presetId: null, projectKey: null, sourcePageId: null, warnings: [], updatedAt: '2026-12-02T00:00:00.000Z' };
  await e.store.set(workingKey(ME), rec);
  return e;
}

describe('load-planning-preset', () => {
  it('saves the example and reports the result in plain words', async () => {
    const e = env();
    const r = await loadPlanningPreset({ presetId: 'q3-gtm-ops' }, e);
    expect(r.ok).toBe(true);
    expect(r.readOnly).toBe(false);
    expect(r.summary).toContain('10 of 16 epics funded, $888,000 of $900,000 used.');
    expect(r.summary).toContain('Nothing was changed in Jira or Confluence');
    expect(r.snapshotCode).toMatch(HEX64);
    const saved = await e.store.get<WorkingRoundRecord>(workingKey(ME));
    expect(saved!.presetId).toBe('q3-gtm-ops');
    expect(saved!.round.initiatives).toHaveLength(16);
  });

  it('defaults to the Q3 example', async () => {
    const r = await loadPlanningPreset({}, env());
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('Q3 six-team planning');
  });

  it('rejects an unknown example and lists the real ones', async () => {
    const e = env();
    const r = await loadPlanningPreset({ presetId: 'nope' }, e);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INVALID_INPUT');
    expect(r.summary).toContain('q3-gtm-ops');
    expect(r.snapshotCode).toBe(NO_SNAPSHOT_CODE);
    expect(e.store.data.size).toBe(0);
  });
});

describe('evaluate-cutline-round', () => {
  it('uses the default example when nothing is saved', async () => {
    const r = await evaluateCutlineRound({}, env());
    expect(r.ok).toBe(true);
    expect(r.readOnly).toBe(true);
    expect(r.summary.split('\n')[0]).toMatch(/^10 of 16 epics funded, \$888,000 of \$900,000 used\./);
    expect(r.summary).toContain('OPS-101 (needed by MKT-201)');
    expect(r.snapshotCode).toBe(solveCutline(q3GtmOps).snapshotCode);
  });

  it('uses the saved plan when there is one', async () => {
    const e = env();
    await loadPlanningPreset({ presetId: 'balanced-consensus' }, e);
    const r = await evaluateCutlineRound({}, e);
    expect(r.summary).toContain('your saved plan "Balanced consensus plan"');
  });

  it('an explicit presetId wins over the saved plan', async () => {
    const e = env();
    await loadPlanningPreset({ presetId: 'balanced-consensus' }, e);
    const r = await evaluateCutlineRound({ presetId: 'shared-ops-enablement' }, e);
    expect(r.summary).toContain('Shared operations enablement');
  });

  it('accepts a different budget, also as text', async () => {
    const r = await evaluateCutlineRound({ presetId: 'q3-gtm-ops', budgetDollars: '$1,200,000' }, env());
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('of $1,200,000 used');
  });

  it.each([['abc'], [-5], [2e10]])('rejects the budget %s', async (budget) => {
    const r = await evaluateCutlineRound({ budgetDollars: budget }, env());
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INVALID_INPUT');
    snapshotIsSafe(r);
  });

  it('reports a dependency cycle without a snapshot code', async () => {
    const r = await evaluateCutlineRound({}, await withCycleSaved());
    expect(r.ok).toBe(false);
    expect(r.code).toBe('DEPENDENCY_CYCLE');
    expect(r.summary).toContain('MKT-201');
    expect(r.snapshotCode).toBe(NO_SNAPSHOT_CODE);
  });

  it('stops at the deadline instead of hanging', async () => {
    const r = await evaluateCutlineRound({}, { store: new MemoryStore(), now: () => Date.now() - 60_000 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('DEADLINE_EXCEEDED');
    expect(r.snapshotCode).toBe(NO_SNAPSHOT_CODE);
  });

  it('uses a 12 second deadline by default', () => {
    expect(ACTION_DEADLINE_MS).toBe(12_000);
  });
});

describe('simulate-budget-shock', () => {
  it('reports what drops below the cutline after a 15 percent cut', async () => {
    const r = await simulateBudgetShock({ budgetChangePercent: -15 }, env());
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('shrinks by 15 percent ($900,000 to $765,000)');
    expect(r.summary).toContain('Nothing was changed in Jira or Confluence');
    const cut = solveCutline(scaleRoundBudget(q3GtmOps, 76_500_000));
    const base = solveCutline(q3GtmOps);
    if (!cut.ok || !base.ok) throw new Error();
    const dropped = base.fundedIds.filter((id) => !cut.fundedIds.includes(id));
    expect(r.details!.droppedIds).toEqual(dropped);
    for (const id of dropped) expect(r.summary).toContain(id);
  });

  it('does not change the saved plan', async () => {
    const e = env();
    await loadPlanningPreset({ presetId: 'q3-gtm-ops' }, e);
    const before = JSON.stringify(await e.store.get(workingKey(ME)));
    await simulateBudgetShock({ budgetChangePercent: 25 }, e);
    expect(JSON.stringify(await e.store.get(workingKey(ME)))).toBe(before);
  });

  it('accepts "-15%" as text', async () => {
    const r = await simulateBudgetShock({ budgetChangePercent: '-15%' }, env());
    expect(r.ok).toBe(true);
  });

  it.each([[undefined], [''], [-95], [250], ['lots']])('rejects the change %s', async (pct) => {
    const r = await simulateBudgetShock({ budgetChangePercent: pct }, env());
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INVALID_INPUT');
    snapshotIsSafe(r);
  });

  it('scales team shares so they add up exactly', () => {
    const scaled = scaleRoundBudget(q3GtmOps, 76_500_001);
    expect(scaled.departments.reduce((a, d) => a + d.budgetShareCents, 0)).toBe(76_500_001);
  });
});

describe('explain-epic-funding', () => {
  it('gives HR-108 an exact trim target', async () => {
    const r = await explainEpicFunding({ issueKey: 'HR-108' }, env());
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('trimmed by $46,251.00, to $48,749.00 or less');
    expect(r.details!.status).toBe('TRIM_AVAILABLE');
  });

  it('says how much of the owning team share was left, so agents can give the real reason (LT-22)', async () => {
    const r = await explainEpicFunding({ issueKey: 'HR-108' }, env());
    expect(r.summary).toContain('HR has a fair share of $100,000.00 and has already spent $78,000.00 on other funded epics (HR-109), leaving $22,000.00.');
    expect(r.details!.owningTeam).toEqual({
      team: 'HR',
      fairShare: '$100,000.00',
      spentOnOtherFundedEpics: '$78,000.00',
      left: '$22,000.00',
      otherFundedEpics: ['HR-109'],
    });
  });

  it('does not add the owning-team line for a funded epic', async () => {
    const r = await explainEpicFunding({ issueKey: 'CS-401' }, env());
    expect(r.summary).not.toContain('has a fair share of');
    expect(r.details!.owningTeam).toBeNull();
  });

  it('is case-insensitive about the issue key', async () => {
    const r = await explainEpicFunding({ issueKey: 'hr-108' }, env());
    expect(r.ok).toBe(true);
  });

  it('explains a funded epic with its cost split', async () => {
    const r = await explainEpicFunding({ issueKey: 'CS-401' }, env());
    expect(r.summary).toContain('is funded ($80,000)');
    expect(r.summary).toContain('Customer Support $10,642.83');
  });

  it('explains why a required blocker was funded', async () => {
    const r = await explainEpicFunding({ issueKey: 'OPS-101' }, env());
    expect(r.summary).toContain('pulled in because MKT-201 needs it first');
  });

  it('says when an epic is not in the plan', async () => {
    const r = await explainEpicFunding({ issueKey: 'NOPE-1' }, env());
    expect(r.ok).toBe(false);
    expect(r.code).toBe('NOT_IN_PLAN');
    expect(r.snapshotCode).toBe(NO_SNAPSHOT_CODE);
  });

  it('requires an issue key', async () => {
    const r = await explainEpicFunding({}, env());
    expect(r.code).toBe('INVALID_INPUT');
  });
});

describe('compare-naive-ranking', () => {
  it('names the starved teams, the vetoed hub and the missing blocker', async () => {
    const r = await compareNaiveRanking({}, env());
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('HR, Legal');
    expect(r.summary).toContain('CS-401');
    expect(r.summary).toContain('MKT-201 funded without its required blocker OPS-101');
    expect(r.summary).toContain('every team that asked for something gets at least one of its epics');
  });

  it('reports overbooked capacity for the marketing mix', async () => {
    const r = await compareNaiveRanking({ presetId: 'annual-marketing-mix' }, env());
    expect(r.summary).toContain('Creative studio overbooked');
  });
});

describe('every action', () => {
  const calls: [string, (e: ReturnType<typeof env>) => Promise<ActionResponse>][] = [
    ['evaluate', (e) => evaluateCutlineRound({}, e)],
    ['evaluate preset', (e) => evaluateCutlineRound({ presetId: 'annual-marketing-mix' }, e)],
    ['simulate', (e) => simulateBudgetShock({ budgetChangePercent: -10 }, e)],
    ['explain', (e) => explainEpicFunding({ issueKey: 'LEGAL-501' }, e)],
    ['compare', (e) => compareNaiveRanking({ presetId: 'shared-ops-enablement' }, e)],
    ['load', (e) => loadPlanningPreset({ presetId: 'balanced-consensus' }, e)],
  ];

  it.each(calls)('%s answers in plain ASCII with a safe snapshot code', async (_, call) => {
    const r = await call(env());
    expect(r.ok).toBe(true);
    expect(r.summary).toMatch(ASCII);
    snapshotIsSafe(r);
  });

  it.each(calls)('%s refuses to invent a snapshot for a broken plan', async (_, call) => {
    const e = await withCycleSaved();
    const r = await call(e);
    snapshotIsSafe(r);
  });

  it('are registered under the manifest action keys', () => {
    expect(Object.keys(ACTION_HANDLERS).sort()).toEqual(
      ['compare-naive-ranking', 'evaluate-cutline-round', 'explain-epic-funding', 'load-planning-preset', 'simulate-budget-shock'],
    );
  });
});

describe('privacy cycle', () => {
  it('reports accounts in batches of 90 and purges closed ones', async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 200; i++) await registerAccount(store, `acc-${i}`, () => Date.UTC(2026, 11, 1));
    await store.set(workingKey('acc-90'), { round: {} });
    await store.set(undoKey('acc-90'), { round: {} });
    const batches: number[] = [];
    const out = await runPrivacyCycle({
      store,
      report: async (batch) => {
        batches.push(batch.length);
        return batch.filter((_, i) => i === 0).map((a) => ({ accountId: a.accountId, status: 'closed' as const }));
      },
    });
    expect(batches).toEqual([90, 90, 20]);
    expect(out).toEqual({ reported: 200, closed: 3, updated: 0, failedBatches: 0 });
    // acc-0 sorts first, so it is the first account in the first batch.
    expect(await store.get(accountKey('acc-0'))).toBeUndefined();
    expect(await store.get(accountKey('acc-1'))).toBeDefined();
  });

  it('does nothing when no accounts are stored', async () => {
    let called = false;
    const out = await runPrivacyCycle({
      store: new MemoryStore(),
      report: async () => {
        called = true;
        return [];
      },
    });
    expect(out).toEqual({ reported: 0, closed: 0, updated: 0, failedBatches: 0 });
    expect(called).toBe(false);
  });
});

describe('caller isolation in actions', () => {
  it('without a signed-in caller nothing is written', async () => {
    const store = new MemoryStore();
    const r = await loadPlanningPreset({ presetId: 'q3-gtm-ops' }, { store });
    expect(r.ok).toBe(true);
    expect(r.summary).toContain('Not saved');
    expect(store.data.size).toBe(0);
  });

  it('two callers keep separate working copies', async () => {
    const store = new MemoryStore();
    await loadPlanningPreset({ presetId: 'balanced-consensus' }, { store, accountId: 'acc-a' });
    await loadPlanningPreset({ presetId: 'shared-ops-enablement' }, { store, accountId: 'acc-b' });
    expect((await evaluateCutlineRound({}, { store, accountId: 'acc-a' })).summary).toContain('Balanced consensus');
    expect((await evaluateCutlineRound({}, { store, accountId: 'acc-b' })).summary).toContain('Shared operations');
    expect((await evaluateCutlineRound({}, { store, accountId: 'acc-c' })).summary).toContain('default');
  });

  it('registers the account before writing its working copy', async () => {
    const e = env();
    await loadPlanningPreset({ presetId: 'q3-gtm-ops' }, e);
    expect(await e.store.get(accountKey(ME))).toBeDefined();
  });
});

describe('manifest.yml', () => {
  const text = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');

  it('is plain ASCII', () => {
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
  });

  it('declares exactly the five actions, for both the agent and the MCP server', () => {
    const block = (name: string) => text.split(`  ${name}:\n`)[1]!.split(/\n  [a-z]/)[0]!;
    for (const key of Object.keys(ACTION_HANDLERS)) {
      expect(text).toContain(`- key: ${key}\n`);
      expect(block('rovo:agent')).toMatch(new RegExp(`- ${key}(\\n|$)`));
      expect(block('rovo:mcp')).toMatch(new RegExp(`- ${key}(\\n|$)`));
    }
  });

  it('marks every action input as required true or false', () => {
    const inputs = [...text.matchAll(/^ {8}(\w+):\n((?: {10}.+\n)+)/gm)];
    expect(inputs.length).toBe(8);
    for (const [, , body] of inputs) {
      expect(body).toMatch(/required: (true|false)\n/);
      expect(body).toMatch(/type: (string|number|boolean)\n/);
      expect(body).toMatch(/title: /);
      expect(body).toMatch(/description: /);
    }
  });

  it('keeps names, descriptions and starters within Forge limits', () => {
    const quoted = (key: string) => [...text.matchAll(new RegExp(`^\\s+${key}: "(.*)"$`, 'gm'))].map((m) => m[1]!);
    for (const n of quoted('name')) expect(n.length).toBeLessThanOrEqual(30);
    for (const d of quoted('description')) expect(d.length).toBeLessThanOrEqual(255);
    const starters = text.split('conversationStarters:\n')[1]!.split('      actions:')[0]!;
    for (const s of starters.trim().split('\n')) expect(s.replace(/^\s*- "/, '').replace(/"$/, '').length).toBeLessThanOrEqual(85);
  });

  it('points every function at a handler exported from src/index.ts', () => {
    const handlers = [...text.matchAll(/handler: index\.(\w+)/g)].map((m) => m[1]!);
    expect(handlers).toHaveLength(7);
    for (const h of handlers) expect(index).toMatch(new RegExp(`export (const|\\{ \\w+ as) ${h}\\b|as ${h} \\}`));
  });

  it('asks for exactly the 8 planned scopes and no external egress', () => {
    const scopes = text.split('scopes:\n')[1]!.trim().split('\n').map((l) => l.replace(/^\s*- /, ''));
    expect(scopes).toEqual([
      'read:jira-work',
      'write:jira-work',
      'read:jira-user',
      'read:page:confluence',
      'write:page:confluence',
      'read:space:confluence',
      'storage:app',
      'report:personal-data',
    ]);
    expect(text).not.toContain('external:');
    expect(text).not.toContain('compatibility:');
    expect(text).not.toContain('macro:');
  });

  it('tells the agent never to invent numbers or snapshot codes', () => {
    expect(text).toContain('Never invent, estimate or guess a dollar amount');
    expect(text).toContain('only when it is a 64-character hexadecimal string');
    expect(text).toContain('10 of 16 epics funded, $888,000 of $900,000 used.');
  });
});
