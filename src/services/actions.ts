/**
 * The five Rovo / MCP actions. Every number in a response comes from the
 * deterministic engine. Plain business words come first in `summary`; the
 * math details follow in `details`.
 *
 * Storage is injected so tests can use an in-memory store.
 */
import { DeadlineExceededError, solveCutline } from '../engine/mesDag';
import { auditRound, computeNaiveBaseline } from '../engine/fairnessAudit';
import { computeEpicCounterfactuals } from '../engine/counterfactuals';
import { formatCents, formatCentsExact } from '../engine/money';
import { Rational, controlledHamiltonRound } from '../engine/rational';
import { SNAPSHOT_PATTERN } from '../engine/snapshot';
import { DEFAULT_PRESET_ID, PRESETS, clonePresetRound, getPreset } from '../presets';
import { MAX_CENTS, type CutlineAllocationResult, type PlanningRound } from '../types/cutline';
import type { WorkingRoundRecord } from '../types/workspace';
import { undoKey, workingKey } from './keys';
import { registerAccount } from './privacy';
import type { CutlineStore } from './store';

export const NO_SNAPSHOT_CODE = 'No snapshot code exists for this plan. Do not make one up.';
export const ACTION_DEADLINE_MS = 12_000;
export const NOTHING_CHANGED = 'This was a calculation only. Nothing was changed in Jira or Confluence.';

export type { CutlineStore } from './store';

export interface ActionResponse {
  ok: boolean;
  /** Plain-English answer. Read this first. */
  summary: string;
  /** Either a 64-character hex code or the NO_SNAPSHOT_CODE sentence. */
  snapshotCode: string;
  /** True for every action except load-planning-preset. */
  readOnly: boolean;
  code?: string;
  details?: Record<string, unknown>;
}

export interface ActionEnv {
  store: CutlineStore;
  /**
   * The caller's account id, taken from the Forge invocation context (never
   * from the payload). Without it, nothing is read from or written to storage.
   */
  accountId?: string | null;
  now?: () => number;
  deadlineMs?: number;
}

class ActionInputError extends Error {}

function snapshotOrRefusal(code: string | null | undefined): string {
  return typeof code === 'string' && SNAPSHOT_PATTERN.test(code) ? code : NO_SNAPSHOT_CODE;
}

function failure(code: string, summary: string, readOnly = true): ActionResponse {
  return { ok: false, code, summary, snapshotCode: NO_SNAPSHOT_CODE, readOnly };
}

/** Reads an optional string input (Rovo may send empty strings for blanks). */
function optString(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s === '' ? undefined : s;
}

/** Reads an optional number input; Rovo may send numbers as strings. */
function optNumber(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,%\s]/g, ''));
  if (!Number.isFinite(n)) throw new ActionInputError(`${name} must be a number, got ${JSON.stringify(v)}.`);
  return n;
}

async function withDeadline(env: ActionEnv, readOnly: boolean, work: (deadlineAt: number) => Promise<ActionResponse>): Promise<ActionResponse> {
  const now = env.now ?? Date.now;
  const ms = env.deadlineMs ?? ACTION_DEADLINE_MS;
  const deadlineAt = now() + ms;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ActionResponse>((resolve) => {
    timer = setTimeout(
      () => resolve(failure('DEADLINE_EXCEEDED', `The calculation took longer than ${ms / 1000} seconds and was stopped. Nothing was changed.`, readOnly)),
      ms,
    );
  });
  try {
    return await Promise.race([work(deadlineAt), timeout]);
  } catch (e) {
    if (e instanceof DeadlineExceededError) {
      return failure('DEADLINE_EXCEEDED', `The calculation took longer than ${ms / 1000} seconds and was stopped. Nothing was changed.`, readOnly);
    }
    if (e instanceof ActionInputError) return failure('INVALID_INPUT', e.message, readOnly);
    return failure('INTERNAL_ERROR', `Cutline could not finish: ${e instanceof Error ? e.message : String(e)}`, readOnly);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The caller's own working copy, if there is a signed-in caller and a saved copy. */
export async function readWorkingRound(env: ActionEnv): Promise<WorkingRoundRecord | undefined> {
  if (!env.accountId) return undefined;
  return env.store.get<WorkingRoundRecord>(workingKey(env.accountId));
}

/** Saves a new working copy for the caller, keeping the previous one for a 1-step undo. */
export async function writeWorkingRound(env: ActionEnv, record: WorkingRoundRecord): Promise<void> {
  if (!env.accountId) throw new Error('No signed-in caller; nothing can be saved.');
  await registerAccount(env.store, env.accountId, env.now);
  const previous = await env.store.get<WorkingRoundRecord>(workingKey(env.accountId));
  if (previous) await env.store.set(undoKey(env.accountId), previous);
  await env.store.set(workingKey(env.accountId), record);
}

/** The round to work on: an explicit preset, else the caller's working copy, else the default example. */
async function resolveRound(env: ActionEnv, presetIdInput: unknown): Promise<{ round: PlanningRound; label: string }> {
  const presetId = optString(presetIdInput);
  if (presetId) {
    const round = clonePresetRound(presetId);
    if (!round) {
      throw new ActionInputError(`There is no example called "${presetId}". Choose one of: ${PRESETS.map((p) => p.id).join(', ')}.`);
    }
    return { round, label: `the "${getPreset(presetId)!.title}" example` };
  }
  const saved = await readWorkingRound(env);
  if (saved?.round) return { round: saved.round, label: `your saved plan "${saved.round.title}"` };
  return { round: clonePresetRound(DEFAULT_PRESET_ID)!, label: `the default "${getPreset(DEFAULT_PRESET_ID)!.title}" example` };
}

/** Same plan at a new total budget, with team shares scaled to the cent. */
export function scaleRoundBudget(round: PlanningRound, newTotalCents: number): PlanningRound {
  if (!Number.isSafeInteger(newTotalCents) || newTotalCents < 0 || newTotalCents > MAX_CENTS) {
    throw new ActionInputError('The budget must be between $0 and $1,000,000,000.');
  }
  const total = BigInt(round.totalBudgetCents);
  const target = BigInt(newTotalCents);
  const ids = round.departments.map((d) => d.id);
  const shares =
    total === 0n
      ? controlledHamiltonRound(ids.map(() => Rational.of(target, BigInt(ids.length))), target, ids)
      : controlledHamiltonRound(round.departments.map((d) => Rational.of(BigInt(d.budgetShareCents) * target, total)), target, ids);
  return {
    ...round,
    totalBudgetCents: newTotalCents,
    departments: round.departments.map((d, i) => ({ ...d, budgetShareCents: Number(shares[i]!) })),
  };
}

function teamName(round: PlanningRound, id: string): string {
  return round.departments.find((d) => d.id === id)?.name ?? id;
}

function copayText(round: PlanningRound, copay: Record<string, number>): string {
  return Object.entries(copay)
    .filter(([, v]) => v > 0)
    .map(([d, v]) => `${teamName(round, d)} ${formatCentsExact(v)}`)
    .join(', ');
}

function headline(round: PlanningRound, res: CutlineAllocationResult): string {
  return `${res.fundedIds.length} of ${round.initiatives.length} epics funded, ${formatCents(res.totalSpentCents)} of ${formatCents(res.totalBudgetCents)} used.`;
}

function solveOrFail(round: PlanningRound, deadlineAt: number): CutlineAllocationResult | ActionResponse {
  const res = solveCutline(round, { deadlineAt });
  if (res.ok) return res;
  if (res.code === 'DEPENDENCY_CYCLE') {
    return failure('DEPENDENCY_CYCLE', `${res.message} No plan was produced.`);
  }
  return failure(res.code, `This plan cannot be calculated: ${res.message}`);
}

function isResponse(x: unknown): x is ActionResponse {
  return typeof x === 'object' && x !== null && 'summary' in x && 'readOnly' in x;
}

// ---------------------------------------------------------------------------
// 1. evaluate-cutline-round
// ---------------------------------------------------------------------------

export async function evaluateCutlineRound(input: { presetId?: unknown; budgetDollars?: unknown }, env: ActionEnv): Promise<ActionResponse> {
  return withDeadline(env, true, async (deadlineAt) => {
    const { round: base, label } = await resolveRound(env, input.presetId);
    const budget = optNumber(input.budgetDollars, 'budgetDollars');
    const round = budget === undefined ? base : scaleRoundBudget(base, Math.round(budget * 100));
    const res = solveOrFail(round, deadlineAt);
    if (isResponse(res)) return res;
    const audit = auditRound(round, res);
    const deferred = round.initiatives.filter((x) => !res.fundedIds.includes(x.id));
    const pulled = res.funded.filter((f) => f.pulledInAsBlockerFor.length > 0);
    const lines = [
      `${headline(round, res)} (${label}${budget === undefined ? '' : `, budget set to ${formatCents(round.totalBudgetCents)}`})`,
      `Funded: ${res.funded.map((f) => `${f.issueKey} ${f.title} (${formatCents(f.costCents)})`).join('; ')}.`,
      deferred.length > 0 ? `Below the cutline: ${deferred.map((x) => `${x.issueKey} ${x.title}`).join('; ')}.` : 'Everything was funded.',
    ];
    if (pulled.length > 0) {
      lines.push(`Required blockers pulled in: ${pulled.map((f) => `${f.issueKey} (needed by ${f.pulledInAsBlockerFor.join(', ')})`).join('; ')}.`);
    }
    lines.push(
      audit.ejrPlusSatisfied
        ? 'Fairness check: no group of teams was left without something it could have paid for with its fair share.'
        : `Fairness check: ${audit.ejrViolations.length} group(s) of teams could have paid for an epic they all wanted but got less (see details).`,
    );
    lines.push(NOTHING_CHANGED);
    return {
      ok: true,
      summary: lines.join('\n'),
      snapshotCode: snapshotOrRefusal(res.snapshotCode),
      readOnly: true,
      details: {
        teamSpending: round.departments.map((d) => ({
          team: d.name,
          fairShare: formatCents(d.budgetShareCents),
          spent: formatCentsExact(res.spentCentsByDept[d.id] ?? 0),
        })),
        fundedEpics: res.funded.map((f) => ({
          issueKey: f.issueKey,
          title: f.title,
          cost: formatCents(f.costCents),
          copays: copayText(round, f.copayCentsByDept),
          pulledInAsBlockerFor: f.pulledInAsBlockerFor,
          selectionStep: f.selectionStep,
        })),
        math: {
          method: 'Method of Equal Shares over the Blocks graph (MES-DAG), exact rational arithmetic',
          endowmentMultiplier: res.endowmentMultiplier,
          passesRun: res.passesRun,
          ejrPlusSatisfied: audit.ejrPlusSatisfied,
          ejrViolations: audit.ejrViolations,
          noVetoSatisfied: audit.noVetoSatisfied,
          orphanedGoals: audit.orphanedGoals,
        },
      },
    };
  });
}

// ---------------------------------------------------------------------------
// 2. simulate-budget-shock
// ---------------------------------------------------------------------------

export async function simulateBudgetShock(input: { presetId?: unknown; budgetChangePercent?: unknown }, env: ActionEnv): Promise<ActionResponse> {
  return withDeadline(env, true, async (deadlineAt) => {
    const pct = optNumber(input.budgetChangePercent, 'budgetChangePercent');
    if (pct === undefined) throw new ActionInputError('budgetChangePercent is required, for example -15 for a 15 percent cut.');
    if (pct < -90 || pct > 200) throw new ActionInputError('budgetChangePercent must be between -90 and 200.');
    const { round, label } = await resolveRound(env, input.presetId);
    const before = solveOrFail(round, deadlineAt);
    if (isResponse(before)) return before;
    // New total = old total * (100 + pct) / 100, rounded down to the cent.
    const pctR = Rational.of(BigInt(Math.round(pct * 1000)), 1000n);
    const newTotal = Number(
      Rational.fromInts(round.totalBudgetCents)
        .mul(Rational.fromInts(100).add(pctR))
        .div(Rational.fromInts(100))
        .floorBigInt(),
    );
    const shocked = scaleRoundBudget(round, newTotal);
    const after = solveOrFail(shocked, deadlineAt);
    if (isResponse(after)) return after;
    const name = (id: string) => {
      const x = round.initiatives.find((i) => i.id === id)!;
      return `${x.issueKey} ${x.title}`;
    };
    const dropped = before.fundedIds.filter((id) => !after.fundedIds.includes(id));
    const added = after.fundedIds.filter((id) => !before.fundedIds.includes(id));
    const direction = pct < 0 ? `shrinks by ${Math.abs(pct)} percent` : `grows by ${pct} percent`;
    const lines = [
      `If the budget ${direction} (${formatCents(round.totalBudgetCents)} to ${formatCents(newTotal)}), ${headline(shocked, after)}`,
      dropped.length > 0 ? `Drops below the cutline: ${dropped.map(name).join('; ')}.` : 'Nothing that is funded today drops below the cutline.',
      added.length > 0 ? `Newly funded: ${added.map(name).join('; ')}.` : 'Nothing new gets funded.',
      `This is a simulation of ${label}. Nothing was changed in Jira or Confluence, and the saved plan was not changed.`,
    ];
    return {
      ok: true,
      summary: lines.join('\n'),
      snapshotCode: snapshotOrRefusal(after.snapshotCode),
      readOnly: true,
      details: {
        before: { fundedIds: before.fundedIds, spent: formatCents(before.totalSpentCents), budget: formatCents(before.totalBudgetCents) },
        after: { fundedIds: after.fundedIds, spent: formatCents(after.totalSpentCents), budget: formatCents(after.totalBudgetCents) },
        droppedIds: dropped,
        addedIds: added,
        teamShares: shocked.departments.map((d) => ({ team: d.name, fairShare: formatCentsExact(d.budgetShareCents) })),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// 3. explain-epic-funding
// ---------------------------------------------------------------------------

export async function explainEpicFunding(input: { issueKey?: unknown; presetId?: unknown }, env: ActionEnv): Promise<ActionResponse> {
  return withDeadline(env, true, async (deadlineAt) => {
    const key = optString(input.issueKey);
    if (!key) throw new ActionInputError('issueKey is required, for example HR-108.');
    const { round, label } = await resolveRound(env, input.presetId);
    return explainInRound(round, label, key, deadlineAt);
  });
}

/** Explains one epic in a given round (shared with the Jira issue panel). */
export function explainInRound(round: PlanningRound, label: string, key: string, deadlineAt: number): ActionResponse {
  const epic = round.initiatives.find((x) => x.issueKey.toUpperCase() === key.toUpperCase());
  if (!epic) {
    return failure('NOT_IN_PLAN', `${key} is not part of ${label}. The epics in this plan are: ${round.initiatives.map((x) => x.issueKey).join(', ')}.`);
  }
  const res = solveOrFail(round, deadlineAt);
  if (isResponse(res)) return res;
  const [cf] = computeEpicCounterfactuals(round, res, { onlyIds: [epic.id], deadlineAt });
  const funded = res.funded.find((f) => f.initiativeId === epic.id);
  let summary: string;
  if (funded) {
    summary = `${epic.issueKey} ${epic.title} is funded (${formatCents(epic.costCents)}). Cost split: ${copayText(round, funded.copayCentsByDept)}.`;
    if (funded.pulledInAsBlockerFor.length > 0) summary += ` It was pulled in because ${funded.pulledInAsBlockerFor.join(', ')} needs it first.`;
  } else if (cf!.status === 'TRIM_AVAILABLE') {
    summary = `${epic.issueKey} ${epic.title} is below the cutline at ${formatCents(epic.costCents)}. It makes the cut if its scope is trimmed by ${formatCentsExact(cf!.requiredTrimCents!)}, to ${formatCentsExact(cf!.maxFundableCostCents!)} or less. (Checked: funded at ${formatCentsExact(cf!.maxFundableCostCents!)}, not funded at ${formatCentsExact(cf!.maxFundableCostCents! + 100)}.)`;
  } else {
    summary = `${epic.issueKey} ${epic.title} is below the cutline, and trimming its cost alone will not fix it. ${cf!.limitingReason}`;
  }
  // For a deferred epic, say how much of the owning team's share other funded epics already used.
  let owningTeam: { team: string; fairShare: string; spentOnOtherFundedEpics: string; left: string; otherFundedEpics: string[] } | null = null;
  if (!funded) {
    const team = round.departments.find((d) => d.id === epic.primaryDepartmentId);
    if (team) {
      const others = res.funded.filter((f) => (f.copayCentsByDept[team.id] ?? 0) > 0);
      const spent = others.reduce((a, f) => a + (f.copayCentsByDept[team.id] ?? 0), 0);
      const left = Math.max(0, team.budgetShareCents - spent);
      owningTeam = {
        team: team.name,
        fairShare: formatCentsExact(team.budgetShareCents),
        spentOnOtherFundedEpics: formatCentsExact(spent),
        left: formatCentsExact(left),
        otherFundedEpics: others.map((f) => f.issueKey),
      };
      summary +=
        others.length > 0
          ? ` ${team.name} has a fair share of ${owningTeam.fairShare} and has already spent ${owningTeam.spentOnOtherFundedEpics} on other funded epics (${owningTeam.otherFundedEpics.join(', ')}), leaving ${owningTeam.left}.`
          : ` ${team.name} has a fair share of ${owningTeam.fairShare} and has not spent any of it on other funded epics.`;
    }
  }
  summary += `\n${NOTHING_CHANGED}`;
  return {
    ok: true,
    summary,
    snapshotCode: snapshotOrRefusal(res.snapshotCode),
    readOnly: true,
    details: {
      plan: label,
      status: cf!.status,
      limitingFactor: cf!.limitingFactor,
      limitingReason: cf!.limitingReason,
      currentCost: formatCentsExact(epic.costCents),
      maxFundableCost: cf!.maxFundableCostCents === null ? null : formatCentsExact(cf!.maxFundableCostCents),
      requiredTrim: cf!.requiredTrimCents === null ? null : formatCentsExact(cf!.requiredTrimCents),
      solverCalls: cf!.solverCalls,
      exactShareCentsByTeam: funded?.exactShareCentsByDept ?? null,
      issueKey: epic.issueKey,
      title: epic.title,
      costCents: epic.costCents,
      funded: Boolean(funded),
      selectionStep: funded?.selectionStep ?? null,
      fundedCount: res.fundedIds.length,
      totalInitiatives: round.initiatives.length,
      pulledInAsBlockerFor: funded?.pulledInAsBlockerFor ?? [],
      copayByTeam: funded
        ? round.departments
            .filter((d) => (funded.copayCentsByDept[d.id] ?? 0) > 0)
            .map((d) => ({ departmentId: d.id, team: d.name, cents: funded.copayCentsByDept[d.id]!, formatted: formatCentsExact(funded.copayCentsByDept[d.id]!) }))
        : [],
      maxFundableCostCents: cf!.maxFundableCostCents,
      requiredTrimCents: cf!.requiredTrimCents,
      teamIndexById: Object.fromEntries(round.departments.map((d, i) => [d.id, i])),
      owningTeam,
      note: 'The trim target is a checked boundary (funded at that cost, not funded one dollar more). Equal-shares results are not guaranteed to be monotone in cost.',
    },
  };
}

// ---------------------------------------------------------------------------
// 4. compare-naive-ranking
// ---------------------------------------------------------------------------

export async function compareNaiveRanking(input: { presetId?: unknown }, env: ActionEnv): Promise<ActionResponse> {
  return withDeadline(env, true, async (deadlineAt) => {
    const { round, label } = await resolveRound(env, input.presetId);
    const res = solveOrFail(round, deadlineAt);
    if (isResponse(res)) return res;
    const naive = computeNaiveBaseline(round);
    const keyOf = (id: string) => round.initiatives.find((x) => x.id === id)!.issueKey;
    const problems: string[] = [];
    if (naive.starvedDepartmentIds.length > 0) {
      problems.push(`teams that get nothing they asked for: ${naive.starvedDepartmentIds.map((d) => teamName(round, d)).join(', ')}`);
    }
    if (naive.evenSplitVetoedIds.length > 0) {
      problems.push(`shared epics killed because an even split costs one team more than it gains: ${naive.evenSplitVetoedIds.map(keyOf).join(', ')}`);
    }
    for (const v of naive.unfundedBlockerViolations) {
      problems.push(`${keyOf(v.initiativeId)} funded without its required blocker ${v.missingBlockerIds.map(keyOf).join(', ')}`);
    }
    for (const o of naive.capacityOverruns) problems.push(`${o.poolName} overbooked (${o.usedUnits} of ${o.maxUnits})`);
    for (const g of naive.optionGroupConflicts) problems.push(`more than one option funded in "${g.optionGroupId}": ${g.initiativeIds.map(keyOf).join(', ')}`);
    const starvedByCutline = round.departments.filter(
      (d) => round.initiatives.some((x) => (x.rawDepartmentPoints[d.id] ?? 0) > 0) && !res.fundedIds.some((id) => (round.initiatives.find((x) => x.id === id)!.rawDepartmentPoints[d.id] ?? 0) > 0),
    );
    const lines = [
      `Naive ranking (raw points per dollar) funds ${naive.naiveFundedIds.length} epics for ${formatCents(naive.naiveSpentCents)}. Cutline: ${headline(round, res)}`,
      problems.length > 0 ? `Problems with naive ranking: ${problems.join('; ')}.` : 'Naive ranking has no starved teams, vetoed shared epics, or missing blockers here.',
      starvedByCutline.length > 0
        ? `Under Cutline these teams still get nothing they asked for: ${starvedByCutline.map((d) => d.name).join(', ')}.`
        : 'Under Cutline every team that asked for something gets at least one of its epics.',
      `Only in naive: ${naive.naiveFundedIds.filter((id) => !res.fundedIds.includes(id)).map(keyOf).join(', ') || 'none'}. Only in Cutline: ${res.fundedIds.filter((id) => !naive.naiveFundedIds.includes(id)).map(keyOf).join(', ') || 'none'}.`,
      `Compared on ${label}. ${NOTHING_CHANGED}`,
    ];
    return {
      ok: true,
      summary: lines.join('\n'),
      snapshotCode: snapshotOrRefusal(res.snapshotCode),
      readOnly: true,
      details: { naive, cutlineFundedIds: res.fundedIds, cutlineSpentCentsByDept: res.spentCentsByDept },
    };
  });
}

// ---------------------------------------------------------------------------
// 5. load-planning-preset (the only action that writes, and only app storage)
// ---------------------------------------------------------------------------

export async function loadPlanningPreset(input: { presetId?: unknown }, env: ActionEnv): Promise<ActionResponse> {
  return withDeadline(env, false, async (deadlineAt) => {
    const presetId = optString(input.presetId) ?? DEFAULT_PRESET_ID;
    const preset = getPreset(presetId);
    if (!preset) {
      throw new ActionInputError(`There is no example called "${presetId}". Choose one of: ${PRESETS.map((p) => p.id).join(', ')}.`);
    }
    const round = clonePresetRound(presetId)!;
    const res = solveOrFail(round, deadlineAt);
    if (isResponse(res)) return { ...res, readOnly: false };
    const saved = Boolean(env.accountId);
    if (env.accountId) {
      await writeWorkingRound(env, {
        round,
        origin: 'preset',
        presetId,
        projectKey: null,
        sourcePageId: null,
        warnings: [],
        updatedAt: new Date((env.now ?? Date.now)()).toISOString(),
      });
    }
    const ask = round.initiatives.reduce((a, x) => a + x.costCents, 0);
    return {
      ok: true,
      summary: [
        `Loaded the "${preset.title}" example as the active Cutline plan: ${round.departments.length} teams asking for ${formatCents(ask)} across ${round.initiatives.length} epics, with ${formatCents(round.totalBudgetCents)} to spend.`,
        preset.summary,
        `Result: ${headline(round, res)}`,
        saved
          ? 'Saved as your own working copy in Cutline\'s app storage (other people do not see it). Nothing was changed in Jira or Confluence. The example numbers are made up for demos.'
          : 'Not saved, because Cutline could not tell who is signed in. Nothing was changed in Jira or Confluence. The example numbers are made up for demos.',
      ].join('\n'),
      snapshotCode: snapshotOrRefusal(res.snapshotCode),
      readOnly: false,
      details: {
        presetId,
        teams: round.departments.map((d) => ({ team: d.name, fairShare: formatCents(d.budgetShareCents) })),
        epics: round.initiatives.map((x) => ({ issueKey: x.issueKey, title: x.title, cost: formatCents(x.costCents), blockedBy: x.blockedByIds })),
      },
    };
  });
}

export const ACTION_HANDLERS = {
  'evaluate-cutline-round': evaluateCutlineRound,
  'simulate-budget-shock': simulateBudgetShock,
  'explain-epic-funding': explainEpicFunding,
  'compare-naive-ranking': compareNaiveRanking,
  'load-planning-preset': loadPlanningPreset,
} as const;
