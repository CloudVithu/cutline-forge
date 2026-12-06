/**
 * Handlers behind the UI resolver functions. Each takes the request payload
 * and the Forge invocation context; the caller's identity always comes from
 * the context. Writes to Jira or Confluence need `confirm: true` in the
 * payload (the UI only sends it after the person clicks a confirm button)
 * and pass the person's own Jira or Confluence permissions.
 */
import { route } from '@forge/api';
import {
  ISSUE_KEY_PATTERN,
  PROJECT_KEY_PATTERN,
  type CallerProfile,
  getCallerProfile,
  listAccessibleProjects,
  scanJiraProjectInitiatives,
  seedSampleInitiativesToJira,
  syncApprovedCutlineToJira,
} from '../adapters/jiraAdapter';
import {
  PAGE_ID_PATTERN,
  importRoundFromConfluencePage,
  listConfluenceSpaces,
  publishCutlineDecisionToConfluence,
} from '../adapters/confluenceAdapter';
import { isNeedsAuthenticationError, type ProductApi } from '../adapters/productApi';
import { computeBudgetCurve, computeEpicCounterfactuals } from '../engine/counterfactuals';
import { auditRound, computeNaiveBaseline } from '../engine/fairnessAudit';
import { DeadlineExceededError, solveCutline } from '../engine/mesDag';
import { formatCents } from '../engine/money';
import { buildRoundModel } from '../engine/roundModel';
import { PRESETS, clonePresetRound, getPreset } from '../presets';
import { MAX_CENTS, type BudgetBreakpointPoint, type CutlineAllocationResult, type EpicCounterfactual, type PlanningRound } from '../types/cutline';
import type { BallotRecord, ProjectBallotsRecord, ProjectRoundRecord, WorkingOrigin, WorkingRoundRecord } from '../types/workspace';
import {
  explainInRound,
  loadPlanningPreset,
  readWorkingRound,
  scaleRoundBudget,
  simulateBudgetShock,
  writeWorkingRound,
  type ActionEnv,
} from './actions';
import { applyBallots, sanitizePoints } from './ballots';
import { contextIssueKey, contextProjectKey, resolveCallerAccountId, type InvocationContext } from './caller';
import { projectBallotsKey, projectRoundKey, undoKey, workingKey } from './keys';
import { purgeAccount, registerAccount } from './privacy';
import type { CutlineStore } from './store';

export const RESOLVER_BUDGET_MS = 20_000;
/** The engine stops a little earlier so the handler can still answer. */
const ENGINE_BUDGET_MS = 17_000;

export interface WorkspaceDeps {
  store: CutlineStore;
  api: ProductApi;
  now?: () => number;
  budgetMs?: number;
}

export type Payload = Record<string, unknown>;
export type HandlerResult = { ok: boolean; code?: string; message?: string; [k: string]: unknown };
export type Handler = (payload: Payload, context: InvocationContext) => Promise<HandlerResult>;

const fail = (code: string, message: string): HandlerResult => ({ ok: false, code, message });

class InputError extends Error {}

function str(p: Payload, k: string): string | undefined {
  const v = p[k];
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s === '' ? undefined : s;
}

function dollarsToCents(v: unknown, name: string): number {
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0) throw new InputError(`${name} must be a dollar amount of $0 or more.`);
  const cents = Math.round(n * 100);
  if (cents > MAX_CENTS) throw new InputError(`${name} must be at most $1,000,000,000.`);
  return cents;
}

/** Above this many deferred epics, trim targets are computed on demand instead. */
export const MAX_EAGER_COUNTERFACTUALS = 25;
const COUNTERFACTUAL_SLICE_MS = 8_000;
const CURVE_SLICE_MS = 3_000;

interface Enrichment {
  counterfactuals: EpicCounterfactual[];
  counterfactualsComplete: boolean;
  budgetCurve: BudgetBreakpointPoint[];
}

/** Results are deterministic per plan, so they are cached by snapshot code. */
const enrichmentCache = new Map<string, Enrichment>();

/** Trim targets for the given deferred epics, stopping (with partial results) when time runs out. */
export function deferredCounterfactuals(
  round: PlanningRound,
  result: CutlineAllocationResult,
  ids: readonly string[],
  deadlineAt: number,
): { counterfactuals: EpicCounterfactual[]; complete: boolean } {
  const out: EpicCounterfactual[] = [];
  for (const id of ids) {
    try {
      out.push(...computeEpicCounterfactuals(round, result, { onlyIds: [id], deadlineAt }));
    } catch (e) {
      if (e instanceof DeadlineExceededError) return { counterfactuals: out, complete: false };
      throw e;
    }
  }
  return { counterfactuals: out, complete: true };
}

function enrich(round: PlanningRound, result: CutlineAllocationResult, deadlineAt: number, now: () => number): Enrichment {
  const cacheKey = result.snapshotCode;
  const hit = cacheKey ? enrichmentCache.get(cacheKey) : undefined;
  if (hit) return hit;
  let budgetCurve: BudgetBreakpointPoint[] = [];
  let curveComplete = true;
  try {
    budgetCurve = computeBudgetCurve(round, 21, Math.min(deadlineAt, now() + CURVE_SLICE_MS));
  } catch (e) {
    if (!(e instanceof DeadlineExceededError)) throw e;
    curveComplete = false;
  }
  const eager = result.unfundedIds.length <= MAX_EAGER_COUNTERFACTUALS;
  const cf = eager
    ? deferredCounterfactuals(round, result, result.unfundedIds, Math.min(deadlineAt, now() + COUNTERFACTUAL_SLICE_MS))
    : { counterfactuals: [], complete: false };
  const out: Enrichment = { counterfactuals: cf.counterfactuals, counterfactualsComplete: cf.complete, budgetCurve };
  if (cacheKey && cf.complete && curveComplete) {
    if (enrichmentCache.size >= 32) enrichmentCache.delete(enrichmentCache.keys().next().value!);
    enrichmentCache.set(cacheKey, out);
  }
  return out;
}

/** Evaluation bundle sent to the UI: result, audit, naive comparison, trim targets and the budget curve. */
export function evaluate(round: PlanningRound, deadlineAt: number, now: () => number = Date.now) {
  const result = solveCutline(round, { deadlineAt });
  if (!result.ok) return { result, audit: null, naive: null, counterfactuals: [], counterfactualsComplete: true, budgetCurve: [] };
  return { result, audit: auditRound(round, result), naive: computeNaiveBaseline(round), ...enrich(round, result, deadlineAt, now) };
}

export function createWorkspace(deps: WorkspaceDeps): Record<string, Handler> {
  const { store, api } = deps;
  const now = deps.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();

  /** Wraps a handler with the time budget and turns known errors into answers. */
  const guarded =
    (name: string, fn: (p: Payload, ctx: InvocationContext, deadlineAt: number) => Promise<HandlerResult>): Handler =>
    async (payload, context) => {
      const budget = deps.budgetMs ?? RESOLVER_BUDGET_MS;
      const deadlineAt = now() + Math.min(ENGINE_BUDGET_MS, budget);
      // One log line per failed call, for `forge logs`: the call, the code and the error class only.
      // Never the error text, account ids or plan content, which can hold personal or business data.
      const logged = (code: string, e?: unknown): HandlerResult => {
        console.error('cutline call failed', { call: name, code, errorClass: e instanceof Error ? e.constructor.name : typeof e });
        return fail(code, code === 'INTERNAL_ERROR' ? `Cutline could not finish: ${e instanceof Error ? e.message : String(e)}` : 'The calculation ran out of time and was stopped. Nothing was changed.');
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<HandlerResult>((resolve) => {
        timer = setTimeout(() => {
          console.error('cutline call failed', { call: name, code: 'DEADLINE_EXCEEDED', errorClass: 'timeout' });
          resolve(fail('DEADLINE_EXCEEDED', `This took longer than ${budget / 1000} seconds and was stopped.`));
        }, budget);
      });
      try {
        return await Promise.race([fn(payload ?? {}, context ?? {}, deadlineAt), timeout]);
      } catch (e) {
        if (isNeedsAuthenticationError(e)) throw e;
        if (e instanceof DeadlineExceededError) return logged('DEADLINE_EXCEEDED', e);
        if (e instanceof InputError) return fail('INVALID_INPUT', e.message);
        return logged('INTERNAL_ERROR', e);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

  const caller = (ctx: InvocationContext) => resolveCallerAccountId(ctx, api);
  const envFor = (accountId: string | null): ActionEnv => ({ store, accountId, now });

  const canUndo = async (accountId: string | null) => (accountId ? (await store.get(undoKey(accountId))) !== undefined : false);

  async function requireCaller(ctx: InvocationContext): Promise<string> {
    const id = await caller(ctx);
    if (!id) throw new InputError('Cutline could not tell who is signed in, so nothing was saved.');
    return id;
  }

  function projectKeyFrom(p: Payload, ctx: InvocationContext): string {
    const key = str(p, 'projectKey') ?? contextProjectKey(ctx) ?? '';
    if (!PROJECT_KEY_PATTERN.test(key)) throw new InputError('Choose a Jira project.');
    return key;
  }

  function requireConfirm(p: Payload): HandlerResult | null {
    return p.confirm === true ? null : fail('CONFIRMATION_REQUIRED', 'This changes Jira or Confluence, so it needs an explicit confirmation.');
  }

  async function saveWorking(accountId: string, round: PlanningRound, origin: WorkingOrigin, extra: Partial<WorkingRoundRecord> = {}) {
    const record: WorkingRoundRecord = {
      round,
      origin,
      presetId: extra.presetId ?? null,
      projectKey: extra.projectKey ?? null,
      sourcePageId: extra.sourcePageId ?? null,
      warnings: extra.warnings ?? [],
      updatedAt: iso(),
    };
    await writeWorkingRound(envFor(accountId), record);
    return record;
  }

  async function projectBallots(projectKey: string): Promise<BallotRecord[]> {
    const rec = await store.get<ProjectBallotsRecord>(projectBallotsKey(projectKey));
    return Object.values(rec?.ballots ?? {});
  }

  /** The shared project round with every team's latest ballot applied. */
  async function effectiveProjectRound(projectKey: string): Promise<{ record: ProjectRoundRecord; round: PlanningRound; notes: string[] } | null> {
    const record = await store.get<ProjectRoundRecord>(projectRoundKey(projectKey));
    if (!record) return null;
    const applied = applyBallots(record.round, await projectBallots(projectKey));
    return { record, round: applied.round, notes: applied.notes };
  }

  /**
   * Gate for anything that reads a shared project cutline. The caller must be
   * able to browse the project and, for live rounds, see every work item in
   * the plan (Jira issue security levels included). One batch search answers
   * that; any missing key or failed call refuses without revealing which
   * work item was hidden.
   */
  async function requireSharedProjectAccess(
    projectKey: string,
    round: PlanningRound,
  ): Promise<{ ok: true; profile: CallerProfile } | HandlerResult> {
    const denied = fail(
      'PERMISSION_DENIED',
      `You cannot use the saved ${projectKey} cutline: either you cannot view every work item in it, or one of its work items was deleted or moved. A project admin can re-scan the project and save the cutline again.`,
    );
    const prof = await getCallerProfile(api, projectKey);
    if (!prof.ok || !prof.profile.canBrowse) return denied;
    if (round.source !== 'live') return { ok: true, profile: prof.profile };
    const keys = [...new Set(round.initiatives.map((x) => x.issueKey).filter((k) => ISSUE_KEY_PATTERN.test(k)))].sort();
    if (keys.length === 0) return { ok: true, profile: prof.profile };
    const res = await api.jira<{ issues?: { key?: string }[] }>(route`/rest/api/3/search/jql`, {
      method: 'POST',
      body: { jql: `key in (${keys.join(',')})`, fields: ['summary'], maxResults: Math.max(80, keys.length) },
    });
    if (!res.ok) return denied;
    const seen = new Set((res.data?.issues ?? []).map((i) => i.key));
    if (keys.some((k) => !seen.has(k))) return denied;
    return { ok: true, profile: prof.profile };
  }

  const isDenied = (r: { ok: true; profile: CallerProfile } | HandlerResult): r is HandlerResult => !('profile' in r);

  async function canAdminister(projectKey: string): Promise<boolean> {
    const prof = await getCallerProfile(api, projectKey);
    return prof.ok && (prof.profile.canAdministerProject || prof.profile.isJiraAdmin);
  }

  /** Confirms the viewer can open a work item before showing anything about it. */
  async function canViewIssue(issueKey: string): Promise<boolean> {
    if (!ISSUE_KEY_PATTERN.test(issueKey)) return false;
    const res = await api.jira(route`/rest/api/3/issue/${issueKey}?fields=${'summary'}`);
    return res.ok;
  }

  async function boardState(accountId: string | null, deadlineAt: number) {
    const presets = PRESETS.map((p) => ({ id: p.id, title: p.title, summary: p.summary }));
    const saved = await readWorkingRound(envFor(accountId));
    if (!saved?.round) return { presets, active: null };
    return { presets, active: { presetId: saved.presetId, round: saved.round, ...evaluate(saved.round, deadlineAt, now) } };
  }

  const handlers: Record<string, Handler> = {
    // ---- Phase 1 functions, kept for the current UI ----
    getBoard: guarded('getBoard', async (_p, ctx, deadlineAt) => ({ ok: true, ...(await boardState(await caller(ctx), deadlineAt)) })),

    loadPreset: guarded('loadPreset', async (p, ctx, deadlineAt) => {
      const accountId = await caller(ctx);
      const response = await loadPlanningPreset({ presetId: p.presetId }, envFor(accountId));
      return { ok: response.ok, response, board: await boardState(accountId, deadlineAt) };
    }),

    simulate: guarded('simulate', async (p, ctx) => {
      const r = await simulateBudgetShock({ budgetChangePercent: p.budgetChangePercent }, envFor(await caller(ctx)));
      return { ...r };
    }),

    explainIssue: guarded('explainIssue', async (p, ctx, deadlineAt) => epicPanel(p, ctx, deadlineAt)),

    // ---- Phase 2 functions ----
    getBootstrapState: guarded('getBootstrapState', async (_p, ctx, deadlineAt) => {
      const accountId = await caller(ctx);
      const projectKey = contextProjectKey(ctx);
      const validProject = projectKey !== null && PROJECT_KEY_PATTERN.test(projectKey);
      const prof = await getCallerProfile(api, validProject ? projectKey : undefined);
      const working = await readWorkingRound(envFor(accountId));
      const workingView = working
        ? {
            title: working.round.title,
            origin: working.origin,
            presetId: working.presetId,
            projectKey: working.projectKey,
            warnings: working.warnings,
            round: working.round,
            ...evaluate(working.round, deadlineAt, now),
          }
        : null;
      let project = null;
      // Shared project details only for people who can browse the project.
      if (validProject && prof.ok && prof.profile.canBrowse) {
        const rec = await store.get<ProjectRoundRecord>(projectRoundKey(projectKey!));
        const ballots = await projectBallots(projectKey!);
        project = {
          projectKey,
          hasRound: Boolean(rec),
          title: rec?.round.title ?? null,
          savedBy: rec?.savedBy?.displayName ?? null,
          savedAt: rec?.savedAt ?? null,
          ballots: ballots.map((b) => ({ departmentId: b.departmentId, displayName: b.displayName, updatedAt: b.updatedAt, mine: b.accountId === accountId })),
        };
      }
      return {
        ok: true,
        signedIn: accountId !== null,
        profile: prof.ok ? prof.profile : null,
        profileError: prof.ok ? null : prof.message,
        presets: PRESETS.map((x) => ({ id: x.id, title: x.title, summary: x.summary })),
        working: workingView,
        canUndo: accountId ? (await store.get(undoKey(accountId))) !== undefined : false,
        project,
      };
    }),

    listJiraProjects: guarded('listJiraProjects', async () => {
      const r = await listAccessibleProjects(api);
      return r.ok ? { ok: true, projects: r.projects, truncated: r.truncated } : fail(r.code, r.message);
    }),

    listConfluenceSpaces: guarded('listConfluenceSpaces', async () => ({ ok: true, ...(await listConfluenceSpaces(api)) })),

    loadPresetRound: guarded('loadPresetRound', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const presetId = str(p, 'presetId') ?? '';
      const round = clonePresetRound(presetId);
      if (!round) return fail('INVALID_INPUT', `There is no example called "${presetId}".`);
      await saveWorking(accountId, round, 'preset', { presetId });
      return { ok: true, round, canUndo: await canUndo(accountId), ...evaluate(round, deadlineAt, now) };
    }),

    scanLiveJiraProject: guarded('scanLiveJiraProject', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const projectKey = projectKeyFrom(p, ctx);
      const total = dollarsToCents(p.totalBudgetDollars, 'The total budget');
      // Reuse the project's saved teams so existing ballots still match.
      const shared = await store.get<ProjectRoundRecord>(projectRoundKey(projectKey));
      const scan = await scanJiraProjectInitiatives(
        {
          projectKey,
          totalBudgetCents: total,
          jqlFilter: str(p, 'jqlFilter'),
          departments: shared?.round.departments,
          ballots: await projectBallots(projectKey),
        },
        api,
      );
      if (!scan.ok) return fail(scan.code, scan.message);
      await saveWorking(accountId, scan.round, 'jira-scan', { projectKey, warnings: scan.scanWarnings });
      return { ok: true, round: scan.round, warnings: scan.scanWarnings, issueSource: scan.issueSource, canUndo: await canUndo(accountId), ...evaluate(scan.round, deadlineAt, now) };
    }),

    importConfluenceQbrPage: guarded('importConfluenceQbrPage', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const ref = str(p, 'pageIdOrUrl');
      if (!ref) return fail('INVALID_INPUT', 'Paste a Confluence page link or page id.');
      const imp = await importRoundFromConfluencePage(ref, api);
      if (!imp.ok) return fail(imp.code, imp.message);
      await saveWorking(accountId, imp.round, 'confluence-import', { sourcePageId: imp.pageId, warnings: imp.importWarnings });
      return { ok: true, round: imp.round, warnings: imp.importWarnings, pageTitle: imp.pageTitle, canUndo: await canUndo(accountId), ...evaluate(imp.round, deadlineAt, now) };
    }),

    updateRoundParameters: guarded('updateRoundParameters', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const saved = await readWorkingRound(envFor(accountId));
      if (!saved) return fail('NO_WORKING_COPY', 'Load an example, scan a project or import a page first.');
      let round: PlanningRound = JSON.parse(JSON.stringify(saved.round)) as PlanningRound;
      if (typeof p.normalizeBallots === 'boolean') round.normalizeBallots = p.normalizeBallots;
      if (typeof p.enableCompletion === 'boolean') round.enableCompletion = p.enableCompletion;
      const names = (p.departmentNames ?? {}) as Record<string, unknown>;
      for (const d of round.departments) {
        const n = names[d.id];
        if (typeof n === 'string' && n.trim()) d.name = n.trim().slice(0, 80);
      }
      const costs = (p.initiativeCostDollars ?? {}) as Record<string, unknown>;
      for (const [id, v] of Object.entries(costs)) {
        const x = round.initiatives.find((i) => i.id === id);
        if (!x) throw new InputError(`${id} is not in this plan.`);
        x.costCents = dollarsToCents(v, `The cost of ${id}`);
      }
      const deptPoints = (p.departmentPoints ?? {}) as Record<string, unknown>;
      for (const [deptId, raw] of Object.entries(deptPoints)) {
        if (!round.departments.some((d) => d.id === deptId)) throw new InputError(`Team ${deptId} is not in this plan.`);
        if (raw === null || typeof raw !== 'object') throw new InputError(`Points for ${deptId} must be a list of epic points.`);
        const pts = sanitizePoints(raw as Record<string, unknown>);
        const unknown = Object.keys(pts).filter((id) => !round.initiatives.some((x) => x.id === id));
        if (unknown.length > 0) throw new InputError(`Not in this plan: ${unknown.join(', ')}.`);
        // Replaces this team's points on every epic: epics it does not list get 0.
        for (const x of round.initiatives) {
          const v = pts[x.id] ?? 0;
          if (v > 0) x.rawDepartmentPoints[deptId] = v;
          else delete x.rawDepartmentPoints[deptId];
        }
      }
      const shares = p.departmentShareDollars as Record<string, unknown> | undefined;
      if (shares && Object.keys(shares).length > 0) {
        for (const [id, v] of Object.entries(shares)) {
          const d = round.departments.find((x) => x.id === id);
          if (!d) throw new InputError(`Team ${id} is not in this plan.`);
          d.budgetShareCents = dollarsToCents(v, `The budget for ${d.name}`);
        }
        const sum = round.departments.reduce((a, d) => a + d.budgetShareCents, 0);
        if (p.totalBudgetDollars !== undefined && dollarsToCents(p.totalBudgetDollars, 'The total budget') !== sum) {
          throw new InputError(`Team budgets add up to ${formatCents(sum)}, which does not match the total budget given.`);
        }
        round.totalBudgetCents = sum;
      } else if (p.totalBudgetDollars !== undefined) {
        round = scaleRoundBudget(round, dollarsToCents(p.totalBudgetDollars, 'The total budget'));
      }
      const built = buildRoundModel(round);
      if (!built.ok && built.code === 'INVALID_INPUT') return fail('INVALID_INPUT', built.message);
      await saveWorking(accountId, round, saved.origin, saved);
      return { ok: true, round, canUndo: await canUndo(accountId), ...evaluate(round, deadlineAt, now) };
    }),

    simulateScopeTrimOnCopy: guarded('simulateScopeTrimOnCopy', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const saved = await readWorkingRound(envFor(accountId));
      if (!saved) return fail('NO_WORKING_COPY', 'Load an example, scan a project or import a page first.');
      const id = str(p, 'initiativeId') ?? '';
      const round = JSON.parse(JSON.stringify(saved.round)) as PlanningRound;
      const x = round.initiatives.find((i) => i.id === id || i.issueKey === id);
      if (!x) return fail('NOT_IN_PLAN', `${id} is not in your working copy.`);
      const before = solveCutline(saved.round, { deadlineAt, skipSnapshot: true });
      const oldCost = x.costCents;
      x.costCents = dollarsToCents(p.newCostDollars, 'The new cost');
      await saveWorking(accountId, round, saved.origin, saved);
      const after = evaluate(round, deadlineAt, now);
      const wasFunded = before.ok && before.fundedIds.includes(x.id);
      const isFunded = after.result.ok && after.result.fundedIds.includes(x.id);
      return {
        ok: true,
        message: `On your working copy, ${x.issueKey} went from ${formatCents(oldCost)} to ${formatCents(x.costCents)} and is now ${isFunded ? 'funded' : 'below the cutline'}${wasFunded === isFunded ? ' (no change)' : ''}. Use Undo to go back. Nothing was changed in Jira.`,
        round,
        canUndo: await canUndo(accountId),
        ...after,
      };
    }),

    undoWorkingCopy: guarded('undoWorkingCopy', async (_p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const prev = await store.get<WorkingRoundRecord>(undoKey(accountId));
      if (!prev) return fail('NOTHING_TO_UNDO', 'There is nothing to undo.');
      await registerAccount(store, accountId, now);
      await store.set(workingKey(accountId), prev);
      await store.delete(undoKey(accountId));
      return {
        ok: true,
        round: prev.round,
        origin: prev.origin,
        warnings: prev.warnings ?? [],
        projectKey: prev.projectKey ?? null,
        canUndo: await canUndo(accountId),
        ...evaluate(prev.round, deadlineAt, now),
      };
    }),

    submitDepartmentBallot: guarded('submitDepartmentBallot', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const projectKey = projectKeyFrom(p, ctx);
      const rec = await store.get<ProjectRoundRecord>(projectRoundKey(projectKey));
      if (!rec) return fail('NO_PROJECT_ROUND', 'This project has no saved cutline yet. A project admin saves one first, then teams vote.');
      const access = await requireSharedProjectAccess(projectKey, rec.round);
      if (isDenied(access)) return access;
      const prof = { profile: access.profile };
      const departmentId = str(p, 'departmentId') ?? '';
      if (!rec.round.departments.some((d) => d.id === departmentId)) return fail('INVALID_INPUT', `Team ${departmentId} is not in this project's plan.`);
      const points = sanitizePoints((p.pointsByInitiative ?? {}) as Record<string, unknown>);
      const ids = new Set(rec.round.initiatives.map((x) => x.id));
      const unknown = Object.keys(points).filter((k) => !ids.has(k));
      if (unknown.length > 0) return fail('INVALID_INPUT', `Not in this plan: ${unknown.join(', ')}.`);
      await registerAccount(store, accountId, now);
      const ballots = (await store.get<ProjectBallotsRecord>(projectBallotsKey(projectKey))) ?? { projectKey, ballots: {} };
      ballots.ballots[accountId] = { accountId, displayName: prof.profile.displayName, departmentId, pointsByInitiative: points, updatedAt: iso() };
      await store.set(projectBallotsKey(projectKey), ballots);
      const eff = await effectiveProjectRound(projectKey);
      const working = await readWorkingRound(envFor(accountId));
      if (working?.origin === 'project-cutline' && working.projectKey === projectKey) {
        await saveWorking(accountId, eff!.round, 'project-cutline', { projectKey, warnings: eff!.notes });
      }
      return { ok: true, notes: eff!.notes, round: eff!.round, canUndo: await canUndo(accountId), ...evaluate(eff!.round, deadlineAt, now) };
    }),

    saveProjectCutline: guarded('saveProjectCutline', async (p, ctx) => {
      const confirm = requireConfirm(p);
      if (confirm) return confirm;
      const accountId = await requireCaller(ctx);
      const projectKey = projectKeyFrom(p, ctx);
      if (!(await canAdminister(projectKey))) return fail('PERMISSION_DENIED', `Only ${projectKey} project admins or Jira admins can save the project cutline.`);
      const saved = await readWorkingRound(envFor(accountId));
      if (!saved) return fail('NO_WORKING_COPY', 'Build a working copy first (example, scan or import).');
      const prof = await getCallerProfile(api, projectKey);
      const result = solveCutline(saved.round);
      await registerAccount(store, accountId, now);
      const rec: ProjectRoundRecord = {
        projectKey,
        round: saved.round,
        savedBy: { accountId, displayName: prof.ok ? prof.profile.displayName : 'Unknown user' },
        savedAt: iso(),
        snapshotCode: result.ok ? result.snapshotCode : null,
      };
      await store.set(projectRoundKey(projectKey), rec);
      const notes = saved.round.initiatives.some((x) => !x.issueKey.startsWith(`${projectKey}-`))
        ? ['Some epics in this plan belong to other projects or are example keys.']
        : [];
      return { ok: true, message: `Saved as the shared cutline for ${projectKey}. Teams can now vote on it.`, notes, snapshotCode: rec.snapshotCode };
    }),

    clearProjectCutline: guarded('clearProjectCutline', async (p, ctx) => {
      const confirm = requireConfirm(p);
      if (confirm) return confirm;
      await requireCaller(ctx);
      const projectKey = projectKeyFrom(p, ctx);
      if (!(await canAdminister(projectKey))) return fail('PERMISSION_DENIED', `Only ${projectKey} project admins or Jira admins can clear the project cutline.`);
      await store.delete(projectRoundKey(projectKey));
      await store.delete(projectBallotsKey(projectKey));
      return { ok: true, message: `Cleared the shared cutline and all ballots for ${projectKey}. Nothing was changed in Jira.` };
    }),

    seedSampleJiraEpics: guarded('seedSampleJiraEpics', async (p, ctx, deadlineAt) => {
      const confirm = requireConfirm(p);
      if (confirm) return confirm;
      const accountId = await requireCaller(ctx);
      const projectKey = projectKeyFrom(p, ctx);
      const presetId = str(p, 'presetId') ?? '';
      if (!getPreset(presetId)) return fail('INVALID_INPUT', `There is no example called "${presetId}".`);
      const seeded = await seedSampleInitiativesToJira(projectKey, presetId, api);
      if (!seeded.ok) return { ...fail(seeded.code, seeded.message), createdKeys: 'createdKeys' in seeded ? seeded.createdKeys : {} };
      await saveWorking(accountId, seeded.round, 'seeded', { presetId, projectKey, warnings: seeded.warnings });
      return {
        ok: true,
        message: `Created ${Object.keys(seeded.createdKeys).length} sample work items (${seeded.issueTypeName}) in ${projectKey}. They are labelled cutline-sample. Undo in Cutline does not remove them; delete them in Jira if you no longer need them.`,
        writesOutsideCutline: true,
        createdKeys: seeded.createdKeys,
        warnings: seeded.warnings,
        round: seeded.round,
        canUndo: await canUndo(accountId),
        ...evaluate(seeded.round, deadlineAt, now),
      };
    }),

    syncCutlineToJira: guarded('syncCutlineToJira', async (p, ctx, deadlineAt) => {
      const confirm = requireConfirm(p);
      if (confirm) return confirm;
      const accountId = await requireCaller(ctx);
      const projectKey = str(p, 'projectKey');
      let round: PlanningRound;
      if (projectKey) {
        if (!PROJECT_KEY_PATTERN.test(projectKey)) return fail('INVALID_INPUT', 'Choose a Jira project.');
        const eff = await effectiveProjectRound(projectKey);
        if (!eff) return fail('NO_PROJECT_ROUND', `${projectKey} has no saved cutline.`);
        const access = await requireSharedProjectAccess(projectKey, eff.round);
        if (isDenied(access)) return access;
        round = eff.round;
      } else {
        const saved = await readWorkingRound(envFor(accountId));
        if (!saved) return fail('NO_WORKING_COPY', 'There is no plan to sync.');
        round = saved.round;
      }
      const result = solveCutline(round, { deadlineAt });
      if (!result.ok) return fail(result.code, result.message);
      const sync = await syncApprovedCutlineToJira(round, result, api, { deadlineAt });
      if (!sync.ok) return fail(sync.code, sync.message);
      return {
        ok: sync.failed === 0,
        message: `Updated ${sync.updated} of ${sync.results.length} work items in Jira with cutline labels and a comment${sync.failed > 0 ? `; ${sync.failed} failed (see results)` : ''}.`,
        results: sync.results,
        snapshotCode: result.snapshotCode,
      };
    }),

    publishToConfluence: guarded('publishToConfluence', async (p, ctx, deadlineAt) => {
      const confirm = requireConfirm(p);
      if (confirm) return confirm;
      const accountId = await requireCaller(ctx);
      const projectKey = str(p, 'projectKey');
      let round: PlanningRound;
      if (projectKey) {
        if (!PROJECT_KEY_PATTERN.test(projectKey)) return fail('INVALID_INPUT', 'Choose a Jira project.');
        const eff = await effectiveProjectRound(projectKey);
        if (!eff) return fail('NO_PROJECT_ROUND', `${projectKey} has no saved cutline.`);
        const access = await requireSharedProjectAccess(projectKey, eff.round);
        if (isDenied(access)) return access;
        round = eff.round;
      } else {
        const saved = await readWorkingRound(envFor(accountId));
        if (!saved) return fail('NO_WORKING_COPY', 'There is no plan to publish.');
        round = saved.round;
      }
      const spaceId = str(p, 'spaceId') ?? '';
      if (!PAGE_ID_PATTERN.test(spaceId)) return fail('INVALID_INPUT', 'Choose a Confluence space.');
      const result = solveCutline(round, { deadlineAt });
      if (!result.ok) return fail(result.code, result.message);
      const deferred = round.initiatives.filter((x) => !result.fundedIds.includes(x.id)).map((x) => x.id);
      const counterfactuals = deferred.length > 0 ? computeEpicCounterfactuals(round, result, { onlyIds: deferred, deadlineAt }) : [];
      const pub = await publishCutlineDecisionToConfluence(
        {
          spaceId,
          parentPageId: str(p, 'parentPageId'),
          existingPageId: str(p, 'existingPageId'),
          title: str(p, 'title') ?? `Cutline decision: ${round.title}`,
          round,
          result,
          audit: auditRound(round, result),
          counterfactuals,
        },
        api,
      );
      if (!pub.ok) return fail(pub.code, pub.message);
      const title = (str(p, 'title') ?? `Cutline decision: ${round.title}`).trim();
      const where = pub.url ? `: ${pub.url}` : '.';
      return {
        ...pub,
        writesOutsideCutline: true,
        message: pub.created
          ? `Published "${title}" in Confluence (page id ${pub.pageId})${where}`
          : `Updated "${title}" in Confluence (page id ${pub.pageId}, version ${pub.version})${where}`,
      };
    }),

    loadProjectCutline: guarded('loadProjectCutline', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const projectKey = projectKeyFrom(p, ctx);
      const eff = await effectiveProjectRound(projectKey);
      if (!eff) return fail('NO_PROJECT_ROUND', `${projectKey} has no saved cutline.`);
      const access = await requireSharedProjectAccess(projectKey, eff.round);
      if (isDenied(access)) return access;
      await saveWorking(accountId, eff.round, 'project-cutline', { projectKey, warnings: eff.notes });
      return {
        ok: true,
        round: eff.round,
        notes: eff.notes,
        savedBy: eff.record.savedBy?.displayName ?? null,
        savedAt: eff.record.savedAt,
        canUndo: await canUndo(accountId),
        ...evaluate(eff.round, deadlineAt, now),
      };
    }),

    computeDeferredCounterfactuals: guarded('computeDeferredCounterfactuals', async (p, ctx, deadlineAt) => {
      const accountId = await requireCaller(ctx);
      const saved = await readWorkingRound(envFor(accountId));
      if (!saved) return fail('NO_WORKING_COPY', 'Load an example, scan a project or import a page first.');
      const result = solveCutline(saved.round, { deadlineAt });
      if (!result.ok) return fail(result.code, result.message);
      const wanted = Array.isArray(p.initiativeIds) ? p.initiativeIds.map(String) : result.unfundedIds;
      const ids = wanted.filter((id) => result.unfundedIds.includes(id)).slice(0, 40);
      const cf = deferredCounterfactuals(saved.round, result, ids, deadlineAt);
      return { ok: true, counterfactuals: cf.counterfactuals, complete: cf.complete };
    }),

    getEpicFundingPanel: guarded('getEpicFundingPanel', async (p, ctx, deadlineAt) => epicPanel(p, ctx, deadlineAt)),

    deleteMyWorkingData: guarded('deleteMyWorkingData', async (_p, ctx) => {
      const accountId = await requireCaller(ctx);
      const counts = await purgeAccount(store, accountId);
      return {
        ok: true,
        message: `Deleted your working copy and undo copy and removed your name from ${counts.ballotsRemoved} project ballot record(s). Shared project cutlines were kept.`,
        ...counts,
      };
    }),
  };

  async function epicPanel(_p: Payload, ctx: InvocationContext, deadlineAt: number): Promise<HandlerResult> {
    const issueKey = contextIssueKey(ctx);
    if (!issueKey || !ISSUE_KEY_PATTERN.test(issueKey)) return fail('NO_ISSUE', 'Open this panel from a Jira work item to check its funding.');
    const projectKey = contextProjectKey(ctx) ?? issueKey.split('-')[0]!;
    const refuse = fail('NOT_AVAILABLE', 'Cutline has nothing to show for this work item.');
    let round: PlanningRound | null = null;
    let label = '';
    if (PROJECT_KEY_PATTERN.test(projectKey)) {
      const eff = await effectiveProjectRound(projectKey);
      // The explanation can name other epics in the shared plan (blockers,
      // option-group holders), so the viewer must be allowed the whole plan.
      // If not, fall back to their own working copy.
      if (
        eff &&
        eff.round.initiatives.some((x) => x.issueKey === issueKey) &&
        !isDenied(await requireSharedProjectAccess(projectKey, eff.round))
      ) {
        round = eff.round;
        label = `the shared ${projectKey} cutline`;
      }
    }
    if (!round) {
      const accountId = await caller(ctx);
      const working = await readWorkingRound(envFor(accountId));
      if (working && working.round.initiatives.some((x) => x.issueKey === issueKey)) {
        round = working.round;
        label = 'your working copy';
      }
    }
    if (!round) return { ...refuse, message: `${issueKey} is not in the shared project cutline or your working copy.` };
    // Never show saved plan details about a work item the viewer cannot open.
    if (round.source === 'live' && !(await canViewIssue(issueKey))) return refuse;
    return { ...explainInRound(round, label, issueKey, deadlineAt) };
  }

  return handlers;
}

export const RESOLVER_FUNCTIONS = [
  'getBoard',
  'loadPreset',
  'simulate',
  'explainIssue',
  'getBootstrapState',
  'listJiraProjects',
  'listConfluenceSpaces',
  'loadPresetRound',
  'scanLiveJiraProject',
  'importConfluenceQbrPage',
  'updateRoundParameters',
  'submitDepartmentBallot',
  'simulateScopeTrimOnCopy',
  'undoWorkingCopy',
  'saveProjectCutline',
  'seedSampleJiraEpics',
  'syncCutlineToJira',
  'publishToConfluence',
  'loadProjectCutline',
  'computeDeferredCounterfactuals',
  'getEpicFundingPanel',
  'deleteMyWorkingData',
  'clearProjectCutline',
] as const;
