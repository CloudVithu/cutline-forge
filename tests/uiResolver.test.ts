import { readFileSync } from 'node:fs';
import { NeedsAuthenticationError } from '@forge/api';
import { describe, expect, it, vi } from 'vitest';
import { resolveCallerAccountId } from '../src/services/caller';
import {
  ACCOUNT_PREFIX,
  accountKey,
  projectBallotsKey,
  projectRoundKey,
  undoKey,
  workingKey,
} from '../src/services/keys';
import { purgeAccount, refreshUpdatedAccount, registerAccount, runPrivacyCycle } from '../src/services/privacy';
import { RESOLVER_FUNCTIONS, createWorkspace, type HandlerResult } from '../src/services/workspace';
import { q3GtmOps } from '../src/presets/q3GtmOps';
import type { PlanningRound } from '../src/types/cutline';
import type { ProjectBallotsRecord, ProjectRoundRecord, WorkingRoundRecord } from '../src/types/workspace';
import { FakeBackend, jiraIssue } from './helpers/fakeApi';
import { MemoryStore } from './helpers/store';

const A = { accountId: 'acc-alice' };
const B = { accountId: 'acc-bob' };

function setup(opts: { user?: string; perms?: Record<string, boolean>; budgetMs?: number; hidden?: string[] } = {}) {
  const store = new MemoryStore();
  const backend = new FakeBackend().withUser(opts.user ?? 'acc-alice', 'Alice Admin', opts.perms ?? {}).withIssueSecurity(opts.hidden ?? []);
  const h = createWorkspace({ store, api: backend.api, budgetMs: opts.budgetMs });
  return { store, backend, h };
}

const liveQ3 = (): PlanningRound => ({ ...(JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound), source: 'live', roundId: 'live-q3' });

async function saveProjectRound(store: MemoryStore, projectKey: string, round: PlanningRound) {
  const rec: ProjectRoundRecord = { projectKey, round, savedBy: { accountId: 'acc-alice', displayName: 'Alice Admin' }, savedAt: '2026-12-01T00:00:00.000Z', snapshotCode: null };
  await store.set(projectRoundKey(projectKey), rec);
}

describe('failure logging (LT-23)', () => {
  it('logs one line with the call, code and error class, and none of the error text', async () => {
    const store = new MemoryStore();
    store.get = async () => {
      throw new TypeError('secret epic title Q3 plan');
    };
    const backend = new FakeBackend().withUser('acc-alice', 'Alice Admin').withIssueSecurity([]);
    const h = createWorkspace({ store, api: backend.api });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const r = await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
      expect(r.code).toBe('INTERNAL_ERROR');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]).toEqual(['cutline call failed', { call: 'loadPresetRound', code: 'INTERNAL_ERROR', errorClass: 'TypeError' }]);
      expect(JSON.stringify(spy.mock.calls)).not.toContain('secret');
      expect(JSON.stringify(spy.mock.calls)).not.toContain('acc-alice');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not log ordinary refusals', async () => {
    const { h } = setup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await h.loadPresetRound!({ presetId: 'nope' }, A)).code).toBe('INVALID_INPUT');
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('resolver wiring', () => {
  it('defines every resolver function the UI may call', () => {
    const { h } = setup();
    expect(Object.keys(h).sort()).toEqual([...RESOLVER_FUNCTIONS].sort());
    for (const name of ['getBoard', 'loadPreset', 'simulate', 'explainIssue', 'getBootstrapState', 'loadPresetRound', 'scanLiveJiraProject', 'importConfluenceQbrPage', 'updateRoundParameters', 'submitDepartmentBallot', 'simulateScopeTrimOnCopy', 'undoWorkingCopy', 'saveProjectCutline', 'seedSampleJiraEpics', 'syncCutlineToJira', 'publishToConfluence', 'getEpicFundingPanel', 'deleteMyWorkingData', 'clearProjectCutline']) {
      expect(RESOLVER_FUNCTIONS).toContain(name);
    }
  });

  it('the Forge resolver registers them all with a fresh asUser client per call', () => {
    const src = readFileSync(new URL('../src/resolvers/uiResolver.ts', import.meta.url), 'utf8');
    expect(src).toContain('for (const name of RESOLVER_FUNCTIONS)');
    expect(src).toContain('createUserProductApi()');
  });

  it('action handlers get the invocation context, not a payload account id', () => {
    const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(src.match(/await actionEnv\(payload, context\)/g)).toHaveLength(5);
    expect(src).not.toMatch(/payload\??\.accountId/);
  });
});

describe('who is calling', () => {
  const b = new FakeBackend().withUser('acc-from-myself');
  it.each([
    [{ principal: { accountId: 'acc-p' }, accountId: 'acc-c' }, 'acc-p'],
    [{ accountId: 'acc-c' }, 'acc-c'],
    [{}, 'acc-from-myself'],
    [{ accountId: 'bad id with spaces' }, 'acc-from-myself'],
  ])('resolves %o to %s', async (ctx, expected) => {
    expect(await resolveCallerAccountId(ctx, b.api)).toBe(expected);
  });

  it('returns null when there is no context and no API', async () => {
    expect(await resolveCallerAccountId({}, undefined)).toBeNull();
  });

  it('returns null when /myself fails', async () => {
    const fail = new FakeBackend().jira('GET', /myself/, { status: 401 });
    expect(await resolveCallerAccountId({}, fail.api)).toBeNull();
  });

  it('passes the missing-consent error through', async () => {
    const consent = new FakeBackend().jira('GET', /myself/, new NeedsAuthenticationError('consent', 'jira'));
    await expect(resolveCallerAccountId({}, consent.api)).rejects.toThrow('consent');
  });
});

describe('caller isolation', () => {
  it('one person\'s working copy is invisible to another', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'balanced-consensus' }, A);
    const bob = (await h.getBoard!({}, B)) as HandlerResult & { active: unknown };
    expect(bob.active).toBeNull();
    const alice = (await h.getBoard!({}, A)) as HandlerResult & { active: { round: PlanningRound } };
    expect(alice.active.round.title).toBe('Balanced consensus plan');
  });

  it('ignores an account id smuggled into the payload', async () => {
    const { h, store } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops', accountId: 'acc-bob' }, A);
    expect(await store.get(workingKey('acc-alice'))).toBeDefined();
    expect(await store.get(workingKey('acc-bob'))).toBeUndefined();
  });

  it('keys everything personal by the caller', async () => {
    const { h, store } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    expect([...store.data.keys()].sort()).toEqual([accountKey('acc-alice'), workingKey('acc-alice')]);
  });

  it('writes the account registry before any personal record', async () => {
    const { h, store } = setup();
    const order: string[] = [];
    const set = store.set.bind(store);
    store.set = async (k, v) => {
      order.push(k);
      return set(k, v);
    };
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    expect(order[0]).toBe(accountKey('acc-alice'));
  });

  it('refuses to save anything when it cannot tell who is calling', async () => {
    const store = new MemoryStore();
    const backend = new FakeBackend().jira('GET', /myself/, { status: 401 });
    const h = createWorkspace({ store, api: backend.api });
    const r = await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, {});
    expect(r.ok).toBe(false);
    expect(store.data.size).toBe(0);
  });

  it('the Phase 1 loadPreset path also stays per caller', async () => {
    const { h, store } = setup();
    const r = await h.loadPreset!({ presetId: 'annual-marketing-mix' }, A);
    expect(r.ok).toBe(true);
    expect((await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!.presetId).toBe('annual-marketing-mix');
    expect(await store.listKeys('cutline:active-round')).toEqual([]);
  });
});

describe('human confirmation for Jira and Confluence writes', () => {
  const writers: [string, Record<string, unknown>][] = [
    ['saveProjectCutline', { projectKey: 'OPS' }],
    ['clearProjectCutline', { projectKey: 'OPS' }],
    ['seedSampleJiraEpics', { projectKey: 'OPS', presetId: 'q3-gtm-ops' }],
    ['syncCutlineToJira', { projectKey: 'OPS' }],
    ['publishToConfluence', { spaceId: '1' }],
  ];

  it.each(writers)('%s refuses without confirm: true and calls nothing', async (name, payload) => {
    const { h, backend, store } = setup({ perms: { ADMINISTER: true } });
    const r = await h[name]!(payload, A);
    expect(r.code).toBe('CONFIRMATION_REQUIRED');
    expect(backend.calls).toHaveLength(0);
    expect(store.data.size).toBe(0);
  });

  it.each(writers)('%s treats confirm: "true" (a string) as not confirmed', async (name, payload) => {
    const { h } = setup();
    expect((await h[name]!({ ...payload, confirm: 'true' }, A)).code).toBe('CONFIRMATION_REQUIRED');
  });
});

describe('working copy edits and undo', () => {
  it('loads an example and evaluates it', async () => {
    const { h } = setup();
    const r = (await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A)) as HandlerResult & { result: { fundedIds: string[] } };
    expect(r.result.fundedIds).toHaveLength(10);
  });

  it('rejects an unknown example', async () => {
    const { h } = setup();
    expect((await h.loadPresetRound!({ presetId: 'nope' }, A)).code).toBe('INVALID_INPUT');
  });

  it('trims scope on the copy and undoes it', async () => {
    const { h, store } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const trim = await h.simulateScopeTrimOnCopy!({ initiativeId: 'HR-108', newCostDollars: 48_749 }, A);
    expect(trim.message).toContain('HR-108 went from $95,000 to $48,749 and is now funded');
    expect((await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!.round.initiatives.find((x) => x.id === 'HR-108')!.costCents).toBe(4_874_900);
    const undo = await h.undoWorkingCopy!({}, A);
    expect(undo.ok).toBe(true);
    expect((await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!.round.initiatives.find((x) => x.id === 'HR-108')!.costCents).toBe(9_500_000);
    expect(await store.get(undoKey('acc-alice'))).toBeUndefined();
    expect((await h.undoWorkingCopy!({}, A)).code).toBe('NOTHING_TO_UNDO');
  });

  it('a trim one dollar above the target stays below the cutline', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.simulateScopeTrimOnCopy!({ initiativeId: 'HR-108', newCostDollars: 48_750 }, A);
    expect(r.message).toContain('below the cutline');
  });

  it('needs a working copy to trim', async () => {
    const { h } = setup();
    expect((await h.simulateScopeTrimOnCopy!({ initiativeId: 'HR-108', newCostDollars: 1 }, A)).code).toBe('NO_WORKING_COPY');
  });

  it('changes the total budget and scales team shares to the cent', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = (await h.updateRoundParameters!({ totalBudgetDollars: 765_000 }, A)) as HandlerResult & { round: PlanningRound };
    expect(r.round.totalBudgetCents).toBe(76_500_000);
    expect(r.round.departments.reduce((a, d) => a + d.budgetShareCents, 0)).toBe(76_500_000);
  });

  it('sets team budgets, renames teams and edits costs', async () => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'balanced-consensus' }, A);
    const r = (await h.updateRoundParameters!(
      { departmentShareDollars: { MKT: 200_000 }, departmentNames: { MKT: 'Growth Marketing' }, initiativeCostDollars: { 'BAL-7': 10_000 }, enableCompletion: false },
      A,
    )) as HandlerResult & { round: PlanningRound };
    expect(r.round.totalBudgetCents).toBe(57_500_000);
    expect(r.round.departments[0]!.name).toBe('Growth Marketing');
    expect(r.round.initiatives.find((x) => x.id === 'BAL-7')!.costCents).toBe(1_000_000);
    expect(r.round.enableCompletion).toBe(false);
  });

  it.each([
    [{ departmentShareDollars: { NOPE: 1 } }, 'Team NOPE is not in this plan.'],
    [{ initiativeCostDollars: { 'NOPE-1': 1 } }, 'NOPE-1 is not in this plan.'],
    [{ totalBudgetDollars: -1 }, 'The total budget must be a dollar amount of $0 or more.'],
    [{ totalBudgetDollars: 2e10 }, 'The total budget must be at most $1,000,000,000.'],
    [{ departmentShareDollars: { MKT: 1 }, totalBudgetDollars: 5 }, 'Team budgets add up to'],
  ])('rejects the edit %o', async (payload, message) => {
    const { h } = setup();
    await h.loadPresetRound!({ presetId: 'balanced-consensus' }, A);
    const r = await h.updateRoundParameters!(payload, A);
    expect(r.code).toBe('INVALID_INPUT');
    expect(r.message).toContain(message);
  });
});

describe('live Jira scan through the resolver', () => {
  function scanSetup() {
    const s = setup();
    s.backend.jira('GET', /^\/rest\/api\/3\/field$/, { status: 200, body: [] });
    s.backend.jira('POST', /^\/rest\/api\/3\/search\/jql$/, {
      status: 200,
      body: { issues: [jiraIssue({ key: 'OPS-1', components: ['Finance'], priority: 'High' }), jiraIssue({ key: 'OPS-2', components: ['Legal'], blockedBy: ['OPS-1'] })] },
    });
    return s;
  }

  it('saves the scan as the caller\'s working copy with its warnings', async () => {
    const { h, store } = scanSetup();
    const r = await h.scanLiveJiraProject!({ projectKey: 'OPS', totalBudgetDollars: 100_000 }, A);
    expect(r.ok).toBe(true);
    const saved = (await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!;
    expect(saved.origin).toBe('jira-scan');
    expect(saved.projectKey).toBe('OPS');
    expect(saved.warnings.length).toBeGreaterThan(0);
  });

  it('takes the project from the page context when not given', async () => {
    const { h } = scanSetup();
    const r = await h.scanLiveJiraProject!({ totalBudgetDollars: 100_000 }, { ...A, extension: { project: { key: 'OPS' } } });
    expect(r.ok).toBe(true);
  });

  it('reuses the shared project teams so ballots keep matching', async () => {
    const { h, store, backend } = scanSetup();
    const shared = liveQ3();
    await saveProjectRound(store, 'OPS', { ...shared, departments: [{ id: 'FIN', name: 'Finance', budgetShareCents: 1 }] });
    const r = (await h.scanLiveJiraProject!({ projectKey: 'OPS', totalBudgetDollars: 100_000 }, A)) as HandlerResult & { round: PlanningRound };
    expect(r.round.departments).toEqual([{ id: 'FIN', name: 'Finance', budgetShareCents: 10_000_000 }]);
    expect(backend.writes()).toHaveLength(0);
  });

  it('rejects a missing project', async () => {
    const { h } = scanSetup();
    expect((await h.scanLiveJiraProject!({ totalBudgetDollars: 1 }, A)).message).toBe('Choose a Jira project.');
  });
});

describe('shared project cutline and ballots', () => {
  it('only project or Jira admins can save the project cutline', async () => {
    const { h, store } = setup({ perms: { ADMINISTER_PROJECTS: false, ADMINISTER: false } });
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.saveProjectCutline!({ projectKey: 'OPS', confirm: true }, A);
    expect(r.code).toBe('PERMISSION_DENIED');
    expect(await store.get(projectRoundKey('OPS'))).toBeUndefined();
  });

  it('a project admin saves the cutline with their name and the snapshot code', async () => {
    const { h, store } = setup({ perms: { ADMINISTER_PROJECTS: true } });
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.saveProjectCutline!({ projectKey: 'OPS', confirm: true }, A);
    expect(r.ok).toBe(true);
    const rec = (await store.get<ProjectRoundRecord>(projectRoundKey('OPS')))!;
    expect(rec.savedBy).toEqual({ accountId: 'acc-alice', displayName: 'Alice Admin' });
    expect(rec.snapshotCode).toMatch(/^[0-9a-f]{64}$/);
    expect(r.notes).toEqual(['Some epics in this plan belong to other projects or are example keys.']);
  });

  it('a ballot needs a saved project cutline', async () => {
    const { h } = setup();
    expect((await h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: {} }, A)).code).toBe('NO_PROJECT_ROUND');
  });

  it('records the voter from Jira, not from the payload, and applies the ballot', async () => {
    const { h, store } = setup();
    await saveProjectRound(store, 'OPS', liveQ3());
    const r = (await h.submitDepartmentBallot!(
      { projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: { 'HR-108': 10 }, displayName: 'Mallory', accountId: 'acc-bob' },
      A,
    )) as HandlerResult & { result: { fundedIds: string[] } };
    expect(r.ok).toBe(true);
    const ballots = (await store.get<ProjectBallotsRecord>(projectBallotsKey('OPS')))!;
    expect(Object.keys(ballots.ballots)).toEqual(['acc-alice']);
    expect(ballots.ballots['acc-alice']!.displayName).toBe('Alice Admin');
    expect(r.result.fundedIds).toContain('HR-108');
    expect(r.result.fundedIds).not.toContain('HR-109');
  });

  it.each([
    [{ departmentId: 'NOPE', pointsByInitiative: {} }, 'Team NOPE'],
    [{ departmentId: 'HR', pointsByInitiative: { 'X-1': 3 } }, 'Not in this plan: X-1'],
  ])('rejects the ballot %o', async (payload, message) => {
    const { h, store } = setup();
    await saveProjectRound(store, 'OPS', liveQ3());
    const r = await h.submitDepartmentBallot!({ projectKey: 'OPS', ...payload }, A);
    expect(r.code).toBe('INVALID_INPUT');
    expect(r.message).toContain(message);
    expect(await store.get(projectBallotsKey('OPS'))).toBeUndefined();
  });

  it('refuses a ballot from someone who cannot browse the project', async () => {
    const { h, store } = setup({ perms: { BROWSE_PROJECTS: false } });
    await saveProjectRound(store, 'OPS', liveQ3());
    expect((await h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: {} }, A)).code).toBe('PERMISSION_DENIED');
  });

  it('clearing needs an admin and removes round and ballots', async () => {
    const denied = setup();
    await saveProjectRound(denied.store, 'OPS', liveQ3());
    expect((await denied.h.clearProjectCutline!({ projectKey: 'OPS', confirm: true }, A)).code).toBe('PERMISSION_DENIED');
    const admin = setup({ perms: { ADMINISTER: true } });
    await saveProjectRound(admin.store, 'OPS', liveQ3());
    await admin.store.set(projectBallotsKey('OPS'), { projectKey: 'OPS', ballots: {} });
    expect((await admin.h.clearProjectCutline!({ projectKey: 'OPS', confirm: true }, A)).ok).toBe(true);
    expect(admin.store.data.size).toBe(0);
  });
});

describe('issue panel', () => {
  const panelCtx = (key: string) => ({ ...A, extension: { issue: { key }, project: { key: key.split('-')[0] } } });

  it('explains a work item in the shared project cutline when the viewer can open it', async () => {
    const { h, store, backend } = setup();
    await saveProjectRound(store, 'HR', liveQ3());
    backend.jira('GET', /^\/rest\/api\/3\/issue\/HR-108$/, { status: 200, body: { key: 'HR-108', fields: { summary: 'x' } } });
    const r = await h.getEpicFundingPanel!({}, panelCtx('HR-108'));
    expect(r.ok).toBe(true);
    expect(String(r.summary)).toContain('trimmed by $46,251.00');
    expect(backend.calls.find((c) => c.path === '/rest/api/3/issue/HR-108')!.query.get('fields')).toBe('summary');
  });

  it.each([403, 404])('shows nothing (not even the title) when Jira answers %i', async (status) => {
    const { h, store, backend } = setup();
    await saveProjectRound(store, 'HR', liveQ3());
    backend.jira('GET', /^\/rest\/api\/3\/issue\/HR-108$/, { status });
    const r = await h.getEpicFundingPanel!({}, panelCtx('HR-108'));
    expect(r).toEqual({ ok: false, code: 'NOT_AVAILABLE', message: 'Cutline has nothing to show for this work item.' });
    expect(JSON.stringify(r)).not.toContain('Manager training');
  });

  it('the old explainIssue function applies the same check', async () => {
    const { h, store, backend } = setup();
    await saveProjectRound(store, 'HR', liveQ3());
    backend.jira('GET', /^\/rest\/api\/3\/issue\/HR-108$/, { status: 404 });
    expect((await h.explainIssue!({}, panelCtx('HR-108'))).code).toBe('NOT_AVAILABLE');
  });

  it('falls back to the viewer\'s own working copy', async () => {
    const { h, backend } = setup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.getEpicFundingPanel!({}, panelCtx('CS-401'));
    expect(r.ok).toBe(true);
    // Example rounds hold no real Jira data, so no permission lookup is needed.
    expect(backend.calls.some((c) => c.path.startsWith('/rest/api/3/issue/'))).toBe(false);
  });

  it('says when the work item is in no plan', async () => {
    const { h } = setup();
    expect((await h.getEpicFundingPanel!({}, panelCtx('OPS-9'))).message).toBe('OPS-9 is not in the shared project cutline or your working copy.');
  });

  it('needs an issue context', async () => {
    const { h } = setup();
    expect((await h.getEpicFundingPanel!({}, A)).code).toBe('NO_ISSUE');
  });
});

describe('seed, sync and publish through the resolver', () => {
  function writeSetup() {
    const s = setup({ perms: { ADMINISTER: true } });
    let n = 1;
    s.backend.jira('GET', /createmeta/, { status: 200, body: { issueTypes: [{ id: '3', name: 'Epic' }] } });
    s.backend.jira('POST', /^\/rest\/api\/3\/issue$/, () => ({ status: 201, body: { key: `OPS-${n++}` } }));
    s.backend.jira('POST', /^\/rest\/api\/3\/issueLink$/, { status: 201 });
    s.backend.jira('GET', /^\/rest\/api\/3\/issue\/OPS-\d+$/, { status: 200, body: { fields: { issuelinks: [{ inwardIssue: { key: 'OPS-2' } }] } } });
    s.backend.jira('PUT', /^\/rest\/api\/3\/issue\/OPS-\d+$/, { status: 204 });
    s.backend.jira('POST', /comment$/, { status: 201, body: {} });
    s.backend.confluence('POST', /^\/wiki\/api\/v2\/pages$/, { status: 200, body: { id: '9', version: { number: 1 } } });
    return s;
  }

  it('seeds sample epics and makes them the working copy', async () => {
    const { h, store } = writeSetup();
    const r = await h.seedSampleJiraEpics!({ projectKey: 'OPS', presetId: 'q3-gtm-ops', confirm: true }, A);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.createdKeys as object)).toHaveLength(16);
    const saved = (await store.get<WorkingRoundRecord>(workingKey('acc-alice')))!;
    expect(saved.origin).toBe('seeded');
    expect(saved.round.initiatives.every((x) => /^OPS-\d+$/.test(x.id))).toBe(true);
  });

  it('says the sample epics stay in Jira and flags the reply so the notice offers no Undo (LT-11)', async () => {
    const { h } = writeSetup();
    const r = await h.seedSampleJiraEpics!({ projectKey: 'OPS', presetId: 'q3-gtm-ops', confirm: true }, A);
    expect(r.writesOutsideCutline).toBe(true);
    expect(r.message).toContain('Undo in Cutline does not remove them; delete them in Jira if you no longer need them.');
  });

  it('undo returns the restored copy\'s origin, notes and project so the board can refresh them (LT-16)', async () => {
    const { h } = writeSetup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    await h.seedSampleJiraEpics!({ projectKey: 'OPS', presetId: 'q3-gtm-ops', confirm: true }, A);
    const undo = await h.undoWorkingCopy!({}, A);
    expect(undo.ok).toBe(true);
    expect(undo.origin).toBe('preset');
    expect(undo.projectKey).toBeNull();
    expect(Array.isArray(undo.warnings)).toBe(true);
  });

  it('refuses to sync a built-in example to Jira', async () => {
    const { h, backend } = writeSetup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    expect((await h.syncCutlineToJira!({ confirm: true }, A)).code).toBe('PRESET_ROUND');
    expect(backend.writes()).toHaveLength(0);
  });

  it('syncs the seeded plan: one label update and one comment per work item', async () => {
    const { h, backend } = writeSetup();
    await h.seedSampleJiraEpics!({ projectKey: 'OPS', presetId: 'balanced-consensus', confirm: true }, A);
    const before = backend.calls.length;
    const r = await h.syncCutlineToJira!({ confirm: true }, A);
    expect(r.ok).toBe(true);
    const later = backend.calls.slice(before);
    expect(later.filter((c) => c.method === 'PUT')).toHaveLength(10);
    expect(later.filter((c) => c.path.endsWith('/comment'))).toHaveLength(10);
    expect(String(r.snapshotCode)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('publishes the working copy to Confluence', async () => {
    const { h, backend } = writeSetup();
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.publishToConfluence!({ spaceId: '131073', confirm: true }, A);
    expect(r.ok).toBe(true);
    const post = backend.calls.find((c) => c.product === 'confluence' && c.method === 'POST')!.body as { title: string };
    expect(post.title).toBe('Cutline decision: Q3 go-to-market and operations plan');
  });

  it('names the published page, its id and link, and offers no Undo for it (LT-21)', async () => {
    const { h, backend } = writeSetup();
    backend.confluence('POST', /^\/wiki\/api\/v2\/pages$/, {
      status: 200,
      body: { id: '5210134', version: { number: 1 }, _links: { base: 'https://acme.atlassian.net/wiki', tinyui: '/x/FoBP' } },
    });
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    const r = await h.publishToConfluence!({ spaceId: '131073', title: 'Q3 decision', confirm: true }, A);
    expect(r.message).toBe('Published "Q3 decision" in Confluence (page id 5210134): https://acme.atlassian.net/wiki/x/FoBP');
    expect(r.url).toBe('https://acme.atlassian.net/wiki/x/FoBP');
    expect(r.writesOutsideCutline).toBe(true);
  });

  it('needs a saved project cutline to sync or publish a project', async () => {
    const { h } = writeSetup();
    expect((await h.syncCutlineToJira!({ projectKey: 'OPS', confirm: true }, A)).code).toBe('NO_PROJECT_ROUND');
    expect((await h.publishToConfluence!({ projectKey: 'OPS', spaceId: '1', confirm: true }, A)).code).toBe('NO_PROJECT_ROUND');
  });
});

describe('personal data', () => {
  async function populated() {
    const s = setup();
    await s.h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    await s.h.loadPresetRound!({ presetId: 'balanced-consensus' }, A); // creates an undo copy
    await saveProjectRound(s.store, 'OPS', liveQ3());
    await s.h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: { 'HR-108': 1 } }, A);
    await registerAccount(s.store, 'acc-bob');
    await s.store.set(workingKey('acc-bob'), { round: {} });
    const ballots = (await s.store.get<ProjectBallotsRecord>(projectBallotsKey('OPS')))!;
    ballots.ballots['acc-bob'] = { accountId: 'acc-bob', displayName: 'Bob', departmentId: 'MKT', pointsByInitiative: {}, updatedAt: '2026-12-01' };
    await s.store.set(projectBallotsKey('OPS'), ballots);
    return s;
  }

  it('deleteMyWorkingData removes only the caller\'s data and keeps shared plans', async () => {
    const { h, store } = await populated();
    const r = await h.deleteMyWorkingData!({}, A);
    expect(r.ok).toBe(true);
    expect(await store.get(workingKey('acc-alice'))).toBeUndefined();
    expect(await store.get(undoKey('acc-alice'))).toBeUndefined();
    expect(await store.get(accountKey('acc-alice'))).toBeUndefined();
    const ballots = (await store.get<ProjectBallotsRecord>(projectBallotsKey('OPS')))!;
    expect(Object.keys(ballots.ballots)).toEqual(['acc-bob']);
    expect(await store.get(workingKey('acc-bob'))).toBeDefined();
    expect((await store.get<ProjectRoundRecord>(projectRoundKey('OPS')))!.savedBy).toBeNull();
  });

  it('the weekly job purges closed accounts and scrubs ballots and "saved by"', async () => {
    const { store } = await populated();
    const reported: string[] = [];
    const out = await runPrivacyCycle({
      store,
      report: async (accounts) => {
        reported.push(...accounts.map((a) => a.accountId));
        return [{ accountId: 'acc-alice', status: 'closed' }];
      },
    });
    expect(reported.sort()).toEqual(['acc-alice', 'acc-bob']);
    expect(out).toEqual({ reported: 2, closed: 1, updated: 0, failedBatches: 0 });
    expect(await store.listKeys(ACCOUNT_PREFIX)).toEqual([accountKey('acc-bob')]);
    expect(JSON.stringify([...store.data.values()])).not.toContain('Alice Admin');
    expect(JSON.stringify([...store.data.values()])).not.toContain('acc-alice');
  });

  it('the weekly job removes the old shared Phase 1 plan', async () => {
    const store = new MemoryStore();
    await store.set('cutline:active-round:v1', { round: {} });
    await runPrivacyCycle({ store, report: async () => [] });
    expect(store.data.size).toBe(0);
  });

  it('purging an unknown account is harmless', async () => {
    const store = new MemoryStore();
    expect(await purgeAccount(store, 'acc-nobody')).toEqual({ deletedKeys: 0, ballotsRemoved: 0, savedByCleared: 0 });
  });

  it.each(['bad id', '', 'x'.repeat(129), 'acc/../../x'])('refuses the unsafe account id "%s" as a storage key', async (id) => {
    await expect(registerAccount(new MemoryStore(), id)).rejects.toThrow('Invalid account id.');
  });
});

describe('bootstrap, lists and time budget', () => {
  it('reports the caller, permissions, working copy and project ballots', async () => {
    const { h, store } = setup({ perms: { ADMINISTER_PROJECTS: true } });
    await h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, A);
    await saveProjectRound(store, 'OPS', liveQ3());
    await h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: {} }, A);
    const r = (await h.getBootstrapState!({}, { ...A, extension: { project: { key: 'OPS' } } })) as HandlerResult & {
      profile: { canAdministerProject: boolean };
      working: { origin: string };
      project: { hasRound: boolean; savedBy: string; ballots: { mine: boolean }[] };
      canUndo: boolean;
    };
    expect(r.signedIn).toBe(true);
    expect(r.profile.canAdministerProject).toBe(true);
    expect(r.working.origin).toBe('preset');
    expect(r.project.hasRound).toBe(true);
    expect(r.project.savedBy).toBe('Alice Admin');
    expect(r.project.ballots).toEqual([expect.objectContaining({ mine: true })]);
    expect(r.canUndo).toBe(false);
  });

  it('lists projects and spaces', async () => {
    const { h, backend } = setup();
    backend.jira('GET', /project\/search/, { status: 200, body: { values: [{ id: 1, key: 'OPS', name: 'Ops', projectTypeKey: 'business' }] } });
    backend.confluence('GET', /spaces/, { status: 404 });
    expect((await h.listJiraProjects!({}, A)).projects).toHaveLength(1);
    expect((await h.listConfluenceSpaces!({}, A)).available).toBe(false);
  });

  it('stops a slow call at the time budget', async () => {
    const store = new MemoryStore();
    const backend = new FakeBackend().withUser();
    const slow = { ...backend.api, jira: async () => new Promise<never>(() => undefined) } as typeof backend.api;
    const h = createWorkspace({ store, api: slow, budgetMs: 50 });
    const r = await h.listJiraProjects!({}, A);
    expect(r.code).toBe('DEADLINE_EXCEEDED');
  });

  it('uses a 20 second budget by default', async () => {
    const { RESOLVER_BUDGET_MS } = await import('../src/services/workspace');
    expect(RESOLVER_BUDGET_MS).toBe(20_000);
  });

  it('passes the missing-consent error through to Forge', async () => {
    const store = new MemoryStore();
    const backend = new FakeBackend().jira('GET', /myself/, new NeedsAuthenticationError('consent', 'jira'));
    const h = createWorkspace({ store, api: backend.api });
    await expect(h.listJiraProjects!({}, {})).resolves.toBeDefined();
    await expect(h.loadPresetRound!({ presetId: 'q3-gtm-ops' }, {})).rejects.toThrow('consent');
  });
});

describe('shared project access guard', () => {
  const ctxFor = (projectKey: string) => ({ ...A, extension: { project: { key: projectKey } } });
  const hiddenTitle = 'Manager training program';

  async function withSharedRound(opts: Parameters<typeof setup>[0] = {}, round: PlanningRound = liveQ3()) {
    const s = setup(opts);
    await saveProjectRound(s.store, 'OPS', round);
    await s.store.set(projectBallotsKey('OPS'), {
      projectKey: 'OPS',
      ballots: { 'acc-bob': { accountId: 'acc-bob', displayName: 'Bob Voter', departmentId: 'HR', pointsByInitiative: { 'HR-108': 5 }, updatedAt: '2026-12-01' } },
    });
    return s;
  }

  const guarded: [string, (h: ReturnType<typeof setup>['h']) => Promise<HandlerResult>][] = [
    ['loadProjectCutline', (h) => h.loadProjectCutline!({ projectKey: 'OPS' }, A)],
    ['submitDepartmentBallot', (h) => h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: { 'HR-108': 9 } }, A)],
    ['publishToConfluence', (h) => h.publishToConfluence!({ projectKey: 'OPS', spaceId: '131073', confirm: true }, A)],
    ['syncCutlineToJira', (h) => h.syncCutlineToJira!({ projectKey: 'OPS', confirm: true }, A)],
  ];

  describe.each([
    ['cannot browse the project', { perms: { BROWSE_PROJECTS: false } }],
    ['cannot see one epic (issue security)', { hidden: ['HR-108'] }],
  ])('when the caller %s', (_, opts) => {
    it.each(guarded)('%s is refused without leaking epic details or writing anything', async (_name, call) => {
      const s = await withSharedRound(opts);
      const before = JSON.stringify([...s.store.data.entries()]);
      const r = await call(s.h);
      expect(r).toEqual({
        ok: false,
        code: 'PERMISSION_DENIED',
        message:
          'You cannot use the saved OPS cutline: either you cannot view every work item in it, or one of its work items was deleted or moved. A project admin can re-scan the project and save the cutline again.',
      });
      expect(JSON.stringify(r)).not.toContain(hiddenTitle);
      expect(JSON.stringify([...s.store.data.entries()])).toBe(before);
      expect(s.backend.writes()).toHaveLength(0);
      expect(s.backend.calls.some((c) => c.product === 'confluence')).toBe(false);
    });
  });

  it('getBootstrapState hides project details from someone who cannot browse it', async () => {
    const s = await withSharedRound({ perms: { BROWSE_PROJECTS: false } });
    const r = await s.h.getBootstrapState!({}, ctxFor('OPS'));
    expect(r.project).toBeNull();
    expect(JSON.stringify(r)).not.toContain('Bob Voter');
  });

  it('getBootstrapState shows project details to someone who can browse it', async () => {
    const s = await withSharedRound();
    const r = (await s.h.getBootstrapState!({}, ctxFor('OPS'))) as HandlerResult & { project: { ballots: unknown[] } };
    expect(r.project.ballots).toHaveLength(1);
  });

  it('checks every epic in one search, in a fixed order', async () => {
    const s = await withSharedRound();
    await s.h.loadProjectCutline!({ projectKey: 'OPS' }, A);
    const search = s.backend.calls.find((c) => c.path === '/rest/api/3/search/jql')!.body as { jql: string; fields: string[]; maxResults: number };
    const keys = [...new Set(q3GtmOps.initiatives.map((x) => x.issueKey))].sort();
    expect(search).toEqual({ jql: `key in (${keys.join(',')})`, fields: ['summary'], maxResults: 80 });
    expect(s.backend.calls.filter((c) => c.path === '/rest/api/3/search/jql')).toHaveLength(1);
  });

  it('refuses when the search itself fails', async () => {
    const s = await withSharedRound();
    s.backend.jira('POST', /^\/rest\/api\/3\/search\/jql$/, { status: 400, body: { errorMessages: ["An issue with key 'HR-108' does not exist"] } });
    expect((await s.h.loadProjectCutline!({ projectKey: 'OPS' }, A)).code).toBe('PERMISSION_DENIED');
  });

  it('does not search for example rounds, which hold no Jira data', async () => {
    const s = await withSharedRound({}, JSON.parse(JSON.stringify(q3GtmOps)) as PlanningRound);
    expect((await s.h.loadProjectCutline!({ projectKey: 'OPS' }, A)).ok).toBe(true);
    expect(s.backend.calls.some((c) => c.path === '/rest/api/3/search/jql')).toBe(false);
  });

  it('loadProjectCutline copies the shared plan (with ballots) into the caller\'s working copy', async () => {
    const s = await withSharedRound();
    const r = (await s.h.loadProjectCutline!({}, ctxFor('OPS'))) as HandlerResult & { savedBy: string; savedAt: string; round: PlanningRound; result: { fundedIds: string[] } };
    expect(r.ok).toBe(true);
    expect(r.savedBy).toBe('Alice Admin');
    expect(r.savedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(r.notes).toEqual(['Ballots applied for: HR.']);
    expect(r.round.initiatives.find((x) => x.id === 'HR-108')!.rawDepartmentPoints).toEqual({ HR: 5 });
    const working = (await s.store.get<WorkingRoundRecord>(workingKey('acc-alice')))!;
    expect(working.origin).toBe('project-cutline');
    expect(working.projectKey).toBe('OPS');
  });

  it('loadProjectCutline needs a saved cutline and a signed-in caller', async () => {
    const s = setup();
    expect((await s.h.loadProjectCutline!({ projectKey: 'OPS' }, A)).code).toBe('NO_PROJECT_ROUND');
    const anon = createWorkspace({ store: new MemoryStore(), api: new FakeBackend().jira('GET', /myself/, { status: 401 }).api });
    expect((await anon.loadProjectCutline!({ projectKey: 'OPS' }, {})).code).toBe('INVALID_INPUT');
  });

  it('a permitted voter\'s ballot still goes through', async () => {
    const s = await withSharedRound();
    expect((await s.h.submitDepartmentBallot!({ projectKey: 'OPS', departmentId: 'HR', pointsByInitiative: { 'HR-108': 9 } }, A)).ok).toBe(true);
  });
});

describe('privacy: updated profiles', () => {
  async function namedStore() {
    const store = new MemoryStore();
    await registerAccount(store, 'acc-alice');
    await registerAccount(store, 'acc-bob');
    await saveProjectRound(store, 'OPS', liveQ3());
    await store.set(projectBallotsKey('OPS'), {
      projectKey: 'OPS',
      ballots: {
        'acc-alice': { accountId: 'acc-alice', displayName: 'Alice Admin', departmentId: 'HR', pointsByInitiative: { 'HR-108': 7 }, updatedAt: '2026-12-01' },
        'acc-bob': { accountId: 'acc-bob', displayName: 'Bob Voter', departmentId: 'MKT', pointsByInitiative: {}, updatedAt: '2026-12-01' },
      },
    });
    return store;
  }

  it('replaces cached names of updated accounts but keeps their ballots and registry entry', async () => {
    const store = await namedStore();
    const out = await runPrivacyCycle({ store, report: async () => [{ accountId: 'acc-alice', status: 'updated' }] });
    expect(out).toEqual({ reported: 2, closed: 0, updated: 1, failedBatches: 0 });
    const ballots = (await store.get<ProjectBallotsRecord>(projectBallotsKey('OPS')))!;
    expect(ballots.ballots['acc-alice']).toEqual(expect.objectContaining({ displayName: 'Team member', pointsByInitiative: { 'HR-108': 7 }, departmentId: 'HR' }));
    expect(ballots.ballots['acc-bob']!.displayName).toBe('Bob Voter');
    expect((await store.get<ProjectRoundRecord>(projectRoundKey('OPS')))!.savedBy).toEqual({ accountId: 'acc-alice', displayName: 'Project admin' });
    expect(await store.get(accountKey('acc-alice'))).toBeDefined();
    expect(JSON.stringify([...store.data.values()])).not.toContain('Alice Admin');
  });

  it('refreshing twice changes nothing the second time', async () => {
    const store = await namedStore();
    expect(await refreshUpdatedAccount(store, 'acc-alice')).toBe(2);
    expect(await refreshUpdatedAccount(store, 'acc-alice')).toBe(0);
  });

  it('handles closed and updated accounts in the same batch', async () => {
    const store = await namedStore();
    const out = await runPrivacyCycle({
      store,
      report: async () => [
        { accountId: 'acc-alice', status: 'updated' },
        { accountId: 'acc-bob', status: 'closed' },
      ],
    });
    expect(out).toEqual({ reported: 2, closed: 1, updated: 1, failedBatches: 0 });
    expect(Object.keys((await store.get<ProjectBallotsRecord>(projectBallotsKey('OPS')))!.ballots)).toEqual(['acc-alice']);
  });
});
