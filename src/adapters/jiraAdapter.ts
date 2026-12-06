/**
 * Live Jira adapter. Every request runs as the signed-in user through
 * ProductApi (asUser), using `route` so values are encoded safely.
 *
 * Writes (creating sample work items, adding labels and comments) only
 * happen from explicit, human-confirmed resolver calls, and only after the
 * user's own Jira permissions are checked.
 */
import { route } from '@forge/api';
import { computeEpicCounterfactuals } from '../engine/counterfactuals';
import { formatCentsExact, parseMoneyToCents } from '../engine/money';
import { Rational, controlledHamiltonRound } from '../engine/rational';
import { SNAPSHOT_PATTERN } from '../engine/snapshot';
import { clonePresetRound, getPreset } from '../presets';
import { applyBallots } from '../services/ballots';
import {
  ID_PATTERN,
  LIMITS,
  MAX_CENTS,
  type CutlineAllocationResult,
  type DepartmentSpec,
  type EpicCounterfactual,
  type InitiativeSpec,
  type PlanningRound,
} from '../types/cutline';
import type { BallotRecord } from '../types/workspace';
import { adfDocument, adfLines, bulletList, paragraph, text, type AdfNode } from './adf';
import type { ProductApi } from './productApi';

export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}$/;
export const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,8}$/;
export const FUNDED_LABEL = 'cutline-funded';
export const DEFERRED_LABEL = 'cutline-deferred';
export const SAMPLE_LABEL = 'cutline-sample';
export const MAX_SCAN = LIMITS.maxInitiatives;

export type AdapterResult<T> = ({ ok: true } & T) | { ok: false; code: string; message: string };

function fail(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message };
}

// ---------------------------------------------------------------------------
// Caller profile and projects
// ---------------------------------------------------------------------------

export interface CallerProfile {
  accountId: string;
  displayName: string;
  canBrowse: boolean;
  canCreateIssues: boolean;
  canEditIssues: boolean;
  canLinkIssues: boolean;
  canAddComments: boolean;
  canAdministerProject: boolean;
  isJiraAdmin: boolean;
}

const PERMISSION_KEYS = ['BROWSE_PROJECTS', 'CREATE_ISSUES', 'EDIT_ISSUES', 'LINK_ISSUES', 'ADD_COMMENTS', 'ADMINISTER_PROJECTS', 'ADMINISTER'];

/** Who the caller is and what they may do (in one project when projectKey is given). */
export async function getCallerProfile(api: ProductApi, projectKey?: string): Promise<AdapterResult<{ profile: CallerProfile }>> {
  if (projectKey !== undefined && !PROJECT_KEY_PATTERN.test(projectKey)) return fail('INVALID_INPUT', `"${projectKey}" is not a Jira project key.`);
  const me = await api.jira<{ accountId?: string; displayName?: string }>(route`/rest/api/3/myself`);
  if (!me.ok || !me.data?.accountId) return fail('JIRA_ERROR', `Could not read your Jira profile (${me.error ?? 'no account id'}).`);
  const perms =
    projectKey === undefined
      ? await api.jira<{ permissions?: Record<string, { havePermission?: boolean }> }>(
          route`/rest/api/3/mypermissions?permissions=${PERMISSION_KEYS.join(',')}`,
        )
      : await api.jira<{ permissions?: Record<string, { havePermission?: boolean }> }>(
          route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${PERMISSION_KEYS.join(',')}`,
        );
  if (!perms.ok) return fail('JIRA_ERROR', `Could not read your Jira permissions (${perms.error}).`);
  const has = (k: string) => perms.data?.permissions?.[k]?.havePermission === true;
  return {
    ok: true,
    profile: {
      accountId: me.data.accountId,
      displayName: me.data.displayName ?? 'Unknown user',
      canBrowse: has('BROWSE_PROJECTS'),
      canCreateIssues: has('CREATE_ISSUES'),
      canEditIssues: has('EDIT_ISSUES'),
      canLinkIssues: has('LINK_ISSUES'),
      canAddComments: has('ADD_COMMENTS'),
      canAdministerProject: has('ADMINISTER_PROJECTS'),
      isJiraAdmin: has('ADMINISTER'),
    },
  };
}

export interface ProjectSummary {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
}

export async function listAccessibleProjects(api: ProductApi): Promise<AdapterResult<{ projects: ProjectSummary[]; truncated: boolean }>> {
  const res = await api.jira<{ values?: ProjectSummary[]; isLast?: boolean; total?: number }>(route`/rest/api/3/project/search?maxResults=${25}`);
  if (!res.ok) return fail('JIRA_ERROR', `Could not list Jira projects (${res.error}).`);
  const projects = (res.data?.values ?? []).map((p) => ({ id: String(p.id), key: p.key, name: p.name, projectTypeKey: p.projectTypeKey }));
  return { ok: true, projects, truncated: res.data?.isLast === false };
}

// ---------------------------------------------------------------------------
// Live scan
// ---------------------------------------------------------------------------

export const STANDARD_DEPARTMENTS: readonly { id: string; name: string }[] = [
  { id: 'MKT', name: 'Marketing' },
  { id: 'SALES', name: 'Sales' },
  { id: 'CS', name: 'Customer Support' },
  { id: 'HR', name: 'HR' },
  { id: 'LEGAL', name: 'Legal' },
  { id: 'FIN', name: 'Finance' },
];

const DOLLAR_FIELD_NAMES = ['budget', 'cost', 'estimate ($)'];
const STORY_POINT_FIELD_NAMES = ['story points', 'story point estimate'];
export const DOLLARS_PER_STORY_POINT = 10_000;
export const PRIORITY_COST_DOLLARS: Record<string, number> = {
  highest: 120_000,
  critical: 120_000,
  blocker: 120_000,
  high: 90_000,
  major: 90_000,
  medium: 60_000,
  low: 35_000,
  minor: 35_000,
  lowest: 20_000,
  trivial: 20_000,
};
export const DEFAULT_COST_DOLLARS = 50_000;
export const PRIORITY_POINTS: Record<string, number> = { highest: 5, critical: 5, blocker: 5, high: 4, major: 4, medium: 3, low: 2, minor: 2, lowest: 1, trivial: 1 };

/** Lines Cutline reads from a work item's description (the sample epics write them; teams can too). */
const DESCRIPTION_COST_LINE = /^(estimated cost|cost|budget)\s*:\s*(.+)$/i;
const DESCRIPTION_TEAM_LINE = /^owning team\s*:\s*(.+)$/i;
const DESCRIPTION_POINTS_LINE = /^team points\s*:\s*(.+)$/i;

interface DescriptionFacts {
  costCents: number | null;
  costLabel: string | null;
  owningTeam: string | null;
  teamPoints: { name: string; points: number }[];
  /** True when a "Team points:" line was present, including "Team points: none". */
  teamPointsGiven: boolean;
}

/** Reads "Estimated cost:", "Owning team:" and "Team points:" lines from an ADF description. */
export function readDescriptionFacts(description: unknown): DescriptionFacts {
  const facts: DescriptionFacts = { costCents: null, costLabel: null, owningTeam: null, teamPoints: [], teamPointsGiven: false };
  if (!description || typeof description !== 'object') return facts;
  for (const line of adfLines(description as AdfNode)) {
    const cost = DESCRIPTION_COST_LINE.exec(line);
    if (cost && facts.costCents === null) {
      const cents = parseMoneyToCents(cost[2]!);
      if (cents !== null && cents >= 0 && cents <= MAX_CENTS) {
        facts.costCents = cents;
        facts.costLabel = `${cost[1]![0]!.toUpperCase()}${cost[1]!.slice(1).toLowerCase()}:`;
      }
      continue;
    }
    const team = DESCRIPTION_TEAM_LINE.exec(line);
    if (team && facts.owningTeam === null) {
      const name = team[1]!.trim().slice(0, 64);
      if (name) facts.owningTeam = name;
      continue;
    }
    const pts = DESCRIPTION_POINTS_LINE.exec(line);
    if (pts && !facts.teamPointsGiven) {
      facts.teamPointsGiven = true;
      if (/^\s*none\s*$/i.test(pts[1]!)) continue;
      for (const part of pts[1]!.split(',')) {
        const m = /^\s*(.+?)\s+(\d{1,10})\s*$/.exec(part);
        if (m) facts.teamPoints.push({ name: m[1]!.trim().slice(0, 64), points: Math.min(Number(m[2]), 1_000_000_000) });
      }
    }
  }
  return facts;
}
export const DEFAULT_PRIORITY_POINTS = 3;

interface JiraField {
  id: string;
  name: string;
  schema?: { type?: string };
}

interface JiraIssueLink {
  type?: { name?: string; inward?: string; outward?: string };
  inwardIssue?: { key?: string };
  outwardIssue?: { key?: string };
}

interface JiraIssue {
  key: string;
  fields: {
    summary?: string;
    priority?: { name?: string } | null;
    labels?: string[];
    components?: { name?: string }[];
    issuelinks?: JiraIssueLink[];
    status?: { name?: string };
    [custom: string]: unknown;
  };
}

export interface ScanOptions {
  projectKey: string;
  totalBudgetCents: number;
  jqlFilter?: string;
  departments?: DepartmentSpec[];
  ballots?: BallotRecord[];
}

export interface ScanOutcome {
  round: PlanningRound;
  scanWarnings: string[];
  issueSource: 'epics' | 'top-level work items';
  costSourceByIssue: Record<string, string>;
}

/** Turns a team name into a stable, valid department id. */
export function departmentIdFromName(name: string, taken: Set<string>): string {
  let base = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (!base) base = 'TEAM';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 28)}-${n}`;
  taken.add(id);
  return id;
}

/** Equal shares that add up to the total exactly. */
export function equalShares(ids: readonly string[], totalCents: number): number[] {
  if (ids.length === 0) return [];
  const exact = ids.map(() => Rational.of(BigInt(totalCents), BigInt(ids.length)));
  return controlledHamiltonRound(exact, BigInt(totalCents), ids).map(Number);
}

/** Rescales given shares so they add up to the total exactly. */
function rescaleShares(depts: DepartmentSpec[], totalCents: number): DepartmentSpec[] {
  const sum = depts.reduce((a, d) => a + Math.max(0, d.budgetShareCents), 0);
  if (sum === totalCents) return depts.map((d) => ({ ...d }));
  if (sum === 0) {
    const s = equalShares(depts.map((d) => d.id), totalCents);
    return depts.map((d, i) => ({ ...d, budgetShareCents: s[i]! }));
  }
  const exact = depts.map((d) => Rational.of(BigInt(Math.max(0, d.budgetShareCents)) * BigInt(totalCents), BigInt(sum)));
  const s = controlledHamiltonRound(exact, BigInt(totalCents), depts.map((d) => d.id));
  return depts.map((d, i) => ({ ...d, budgetShareCents: Number(s[i]!) }));
}

function teamLabel(label: string): string | null {
  const m = /^team[:_-](.+)$/i.exec(label);
  return m ? m[1]!.replace(/[-_]+/g, ' ').trim() : null;
}

function numberField(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function buildJql(projectKey: string, mode: 'epics' | 'top-level', filter?: string): string {
  const scope = mode === 'epics' ? 'issuetype = Epic' : 'issuetype not in subTaskIssueTypes()';
  const extra = filter ? ` AND (${filter})` : '';
  return `project = "${projectKey}" AND ${scope} AND statusCategory != Done${extra} ORDER BY created ASC`;
}

async function searchJql(api: ProductApi, jql: string, fields: string[]) {
  return api.jira<{ issues?: JiraIssue[]; nextPageToken?: string; isLast?: boolean }>(route`/rest/api/3/search/jql`, {
    method: 'POST',
    body: { jql, maxResults: MAX_SCAN, fields },
  });
}

export async function scanJiraProjectInitiatives(options: ScanOptions, api: ProductApi): Promise<AdapterResult<ScanOutcome>> {
  const { projectKey, totalBudgetCents } = options;
  if (!PROJECT_KEY_PATTERN.test(projectKey)) return fail('INVALID_INPUT', `"${projectKey}" is not a Jira project key.`);
  if (!Number.isSafeInteger(totalBudgetCents) || totalBudgetCents <= 0 || totalBudgetCents > MAX_CENTS) {
    return fail('INVALID_INPUT', 'The total budget must be more than $0 and at most $1,000,000,000.');
  }
  const filter = options.jqlFilter?.trim() || undefined;
  if (filter && /\border\s+by\b/i.test(filter)) return fail('INVALID_INPUT', 'Leave ORDER BY out of the extra JQL filter; Cutline sorts the results itself.');
  const warnings: string[] = [];

  // 1. Find cost-like number fields.
  const fieldsRes = await api.jira<JiraField[]>(route`/rest/api/3/field`);
  const allFields = fieldsRes.ok && Array.isArray(fieldsRes.data) ? fieldsRes.data : [];
  if (!fieldsRes.ok) warnings.push('Could not read Jira field definitions, so costs are estimated from priority.');
  const findField = (names: string[]) => {
    for (const n of names) {
      const f = allFields.find((x) => x.name.trim().toLowerCase() === n && (x.schema?.type === 'number' || x.schema?.type === undefined));
      if (f) return f;
    }
    return undefined;
  };
  const dollarField = findField(DOLLAR_FIELD_NAMES);
  const pointsField = findField(STORY_POINT_FIELD_NAMES);
  const fieldList = ['summary', 'status', 'priority', 'labels', 'components', 'issuelinks', 'issuetype', 'description'];
  if (dollarField) fieldList.push(dollarField.id);
  if (pointsField) fieldList.push(pointsField.id);

  // 2. Epics first; fall back to top-level work items (business projects often have no epics).
  let issueSource: 'epics' | 'top-level work items' = 'epics';
  let search = await searchJql(api, buildJql(projectKey, 'epics', filter), fieldList);
  let issues = search.ok ? (search.data?.issues ?? []) : [];
  if (!search.ok && search.status !== 400) return fail('JIRA_ERROR', `Jira search failed (${search.error}).`);
  if (issues.length === 0) {
    issueSource = 'top-level work items';
    search = await searchJql(api, buildJql(projectKey, 'top-level', filter), fieldList);
    if (!search.ok) {
      return fail(search.status === 400 ? 'INVALID_JQL' : 'JIRA_ERROR', `Jira search failed (${search.error}).`);
    }
    issues = search.data?.issues ?? [];
    if (issues.length > 0) warnings.push(`Project ${projectKey} has no open epics, so Cutline used its open top-level work items instead.`);
  }
  if (issues.length === 0) return fail('NO_ISSUES', `No open epics or top-level work items were found in ${projectKey}${filter ? ' with that filter' : ''}.`);
  if (search.data?.nextPageToken || search.data?.isLast === false) {
    warnings.push(`Only the first ${MAX_SCAN} work items (oldest first) were scanned; narrow the scan with a JQL filter to include others.`);
  }
  issues = issues.filter((i) => ISSUE_KEY_PATTERN.test(i.key)).slice(0, MAX_SCAN);

  // 3. Departments: given, or from components, the description's "Owning team:" and "Team points:"
  // lines (else team:* labels), or the six standard teams.
  const factsByIssue = new Map(issues.map((i) => [i.key, readDescriptionFacts(i.fields.description)] as const));
  const teamNamesOf = (i: (typeof issues)[number]): string[] => {
    const f = factsByIssue.get(i.key)!;
    return [
      ...(i.fields.components ?? []).map((c) => c.name?.trim() ?? ''),
      ...(f.owningTeam ? [f.owningTeam] : (i.fields.labels ?? []).map((l) => teamLabel(l) ?? '')),
      ...f.teamPoints.map((t) => t.name),
    ].filter((n) => n !== '');
  };
  let departments: DepartmentSpec[];
  const taken = new Set<string>();
  if (options.departments && options.departments.length > 0) {
    departments = rescaleShares(options.departments.slice(0, LIMITS.maxDepartments), totalBudgetCents);
  } else {
    const counts = new Map<string, number>();
    for (const i of issues) {
      for (const n of new Set(teamNamesOf(i).map((x) => x.toLowerCase()))) counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    const display = new Map<string, string>();
    for (const i of issues) {
      for (const n of teamNamesOf(i)) if (!display.has(n.toLowerCase())) display.set(n.toLowerCase(), n);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    if (ranked.length > LIMITS.maxDepartments) {
      warnings.push(`Found ${ranked.length} teams; kept the ${LIMITS.maxDepartments} that appear on the most work items.`);
    }
    const names = ranked.slice(0, LIMITS.maxDepartments).map(([n]) => display.get(n) ?? n);
    if (names.length === 0) {
      warnings.push('No components, team:* labels or "Owning team:" lines were found, so the six standard business teams were used. Rename or edit them before voting.');
      for (const d of STANDARD_DEPARTMENTS) taken.add(d.id);
      departments = STANDARD_DEPARTMENTS.map((d) => ({ id: d.id, name: d.name, budgetShareCents: 0 }));
    } else {
      departments = names.map((n) => ({ id: departmentIdFromName(n, taken), name: n, budgetShareCents: 0 }));
    }
    const shares = equalShares(departments.map((d) => d.id), totalBudgetCents);
    departments = departments.map((d, i) => ({ ...d, budgetShareCents: shares[i]! }));
    warnings.push('Every team starts with an equal share of the budget; adjust the shares if your plan says otherwise.');
  }
  const deptByName = new Map<string, string>();
  for (const d of departments) {
    deptByName.set(d.name.toLowerCase(), d.id);
    deptByName.set(d.id.toLowerCase(), d.id);
  }

  // 4. Initiatives.
  const keys = new Set(issues.map((i) => i.key));
  const blockedBy = new Map<string, Set<string>>(issues.map((i) => [i.key, new Set<string>()]));
  const outside = new Set<string>();
  for (const i of issues) {
    for (const link of i.fields.issuelinks ?? []) {
      const isBlocks = (link.type?.name ?? '').toLowerCase() === 'blocks' || (link.type?.inward ?? '').toLowerCase() === 'is blocked by';
      if (!isBlocks) continue;
      // inwardIssue on I means "I is blocked by X"; outwardIssue means "I blocks Y".
      const blocker = link.inwardIssue?.key;
      const dependent = link.outwardIssue?.key;
      if (blocker) {
        if (keys.has(blocker)) blockedBy.get(i.key)!.add(blocker);
        else outside.add(`${i.key} is blocked by ${blocker}`);
      }
      if (dependent) {
        if (keys.has(dependent)) blockedBy.get(dependent)!.add(i.key);
        else outside.add(`${i.key} blocks ${dependent}`);
      }
    }
  }
  if (outside.size > 0) {
    warnings.push(`Blocks links to work items outside this scan were ignored: ${[...outside].sort().slice(0, 10).join('; ')}${outside.size > 10 ? '; ...' : ''}.`);
  }

  const costSourceByIssue: Record<string, string> = {};
  const bySource = new Map<string, string[]>();
  const unassigned: string[] = [];
  const pointsFromDescription: string[] = [];
  const initiatives: InitiativeSpec[] = issues.map((i) => {
    const prioName = (i.fields.priority?.name ?? '').trim();
    const prio = prioName.toLowerCase();
    const facts = factsByIssue.get(i.key)!;
    const dollars = dollarField ? numberField(i.fields[dollarField.id]) : null;
    const points = pointsField ? numberField(i.fields[pointsField.id]) : null;
    let costCents: number;
    let source: string;
    if (dollars !== null) {
      costCents = Math.round(dollars * 100);
      source = `the "${dollarField!.name}" field`;
    } else if (facts.costCents !== null) {
      costCents = facts.costCents;
      source = `DESCRIPTION:the "${facts.costLabel}" line in the description`;
    } else if (points !== null) {
      costCents = Math.round(points * DOLLARS_PER_STORY_POINT * 100);
      source = `${pointsField!.name} at $${DOLLARS_PER_STORY_POINT.toLocaleString('en-US')} per point`;
    } else if (PRIORITY_COST_DOLLARS[prio] !== undefined) {
      costCents = PRIORITY_COST_DOLLARS[prio]! * 100;
      source = 'priority (a placeholder cost)';
    } else {
      costCents = DEFAULT_COST_DOLLARS * 100;
      source = prio
        ? `a default placeholder cost of $${DEFAULT_COST_DOLLARS.toLocaleString('en-US')} (priority "${prioName.slice(0, 40)}" is not one Cutline knows)`
        : `a default placeholder cost of $${DEFAULT_COST_DOLLARS.toLocaleString('en-US')}`;
    }
    costCents = Math.min(MAX_CENTS, Math.max(100, costCents));
    costSourceByIssue[i.key] = source;
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source)!.push(i.key);

    const deptOf = (n: string) => deptByName.get(n.trim().toLowerCase());
    const teamNames = [
      ...(i.fields.components ?? []).map((c) => c.name ?? ''),
      ...(facts.owningTeam ? [facts.owningTeam] : (i.fields.labels ?? []).map((l) => teamLabel(l) ?? l)),
    ];
    const matched = [...new Set(teamNames.map(deptOf).filter((d): d is string => !!d))];
    const weight = PRIORITY_POINTS[prio] ?? DEFAULT_PRIORITY_POINTS;
    const owners = matched.length > 0 ? matched : departments.map((d) => d.id);
    const owner = (facts.owningTeam ? deptOf(facts.owningTeam) : undefined) ?? owners[0]!;
    const fromLine = facts.teamPoints
      .map((t) => [deptOf(t.name), t.points] as const)
      .filter((e): e is readonly [string, number] => !!e[0] && e[1] > 0);
    const useLine = facts.teamPointsGiven && (fromLine.length > 0 || facts.teamPoints.length === 0);
    if (useLine) pointsFromDescription.push(i.key);
    else if (matched.length === 0) unassigned.push(i.key);
    return {
      id: i.key,
      issueKey: i.key,
      title: (i.fields.summary ?? i.key).slice(0, 255),
      primaryDepartmentId: owner,
      costCents,
      blockedByIds: [...blockedBy.get(i.key)!].sort(),
      rawDepartmentPoints: useLine ? Object.fromEntries(fromLine) : Object.fromEntries(owners.map((d) => [d, weight])),
    };
  });
  const list = (ks: string[]) => `${ks.slice(0, 12).join(', ')}${ks.length > 12 ? ', ...' : ''}`;
  for (const [source, ks] of bySource) {
    if (source.startsWith('the "')) continue;
    if (source.startsWith('DESCRIPTION:')) {
      warnings.push(`Cost for ${ks.length} work item(s) was read from ${source.slice('DESCRIPTION:'.length)}: ${list(ks)}.`);
      continue;
    }
    warnings.push(`Cost for ${ks.length} work item(s) was estimated from ${source}: ${list(ks)}. Edit these before deciding.`);
  }
  for (const k of Object.keys(costSourceByIssue)) costSourceByIssue[k] = costSourceByIssue[k]!.replace(/^DESCRIPTION:/, '');
  if (unassigned.length > 0) {
    warnings.push(`No team matched ${unassigned.length} work item(s), so every team starts with points on them: ${unassigned.slice(0, 12).join(', ')}${unassigned.length > 12 ? ', ...' : ''}.`);
  }
  if (pointsFromDescription.length === initiatives.length) {
    warnings.push(`Starting points for all ${initiatives.length} work item(s) come from the "Team points:" line in the description, until teams cast their own ballots.`);
  } else if (pointsFromDescription.length > 0) {
    warnings.push(`Starting points for ${pointsFromDescription.length} work item(s) come from the "Team points:" line in the description; the rest come from Jira priority (Highest 5 down to Lowest 1) for each matching team, until teams cast their own ballots.`);
  } else {
    warnings.push('Starting points come from Jira priority (Highest 5 down to Lowest 1) for each matching team, until teams cast their own ballots.');
  }

  let round: PlanningRound = {
    roundId: `live-${projectKey}`,
    title: `${projectKey} planning round`,
    source: 'live',
    totalBudgetCents,
    normalizeBallots: true,
    enableCompletion: true,
    departments,
    capacityPools: [],
    initiatives,
  };
  if (options.ballots && options.ballots.length > 0) {
    const applied = applyBallots(round, options.ballots);
    round = applied.round;
    warnings.push(...applied.notes);
  }
  return { ok: true, round, scanWarnings: warnings, issueSource, costSourceByIssue };
}

// ---------------------------------------------------------------------------
// Sample seeder (human-confirmed)
// ---------------------------------------------------------------------------

interface CreateMetaType {
  id: string;
  name: string;
  subtask?: boolean;
}

export interface SeedOutcome {
  round: PlanningRound;
  createdKeys: Record<string, string>;
  issueTypeName: string;
  warnings: string[];
}

function sampleDescription(x: InitiativeSpec, round: PlanningRound): { type: 'doc'; version: 1; content: AdfNode[] } {
  const team = round.departments.find((d) => d.id === x.primaryDepartmentId)?.name ?? x.primaryDepartmentId;
  const points = round.departments
    .filter((d) => (x.rawDepartmentPoints[d.id] ?? 0) > 0)
    .map((d) => `${d.name} ${x.rawDepartmentPoints[d.id]}`);
  return adfDocument(
    paragraph(`Sample epic created by Cutline from the "${getPreset(round.presetId ?? '')?.title ?? round.title}" example. The numbers are made up for demos.`),
    bulletList([
      `Owning team: ${team}`,
      `Estimated cost: ${formatCentsExact(x.costCents)}`,
      `Team points: ${points.length > 0 ? points.join(', ') : 'none'}`,
    ]),
  );
}

export async function seedSampleInitiativesToJira(
  projectKey: string,
  presetId: string,
  api: ProductApi,
): Promise<AdapterResult<SeedOutcome> | { ok: false; code: string; message: string; createdKeys: Record<string, string> }> {
  if (!PROJECT_KEY_PATTERN.test(projectKey)) return fail('INVALID_INPUT', `"${projectKey}" is not a Jira project key.`);
  const preset = clonePresetRound(presetId);
  if (!preset) return fail('INVALID_INPUT', `There is no example called "${presetId}".`);
  const prof = await getCallerProfile(api, projectKey);
  if (!prof.ok) return prof;
  if (!prof.profile.canCreateIssues) {
    return fail('PERMISSION_DENIED', `You do not have permission to create work items in ${projectKey}, so no sample epics were created.`);
  }
  const warnings: string[] = [];
  const meta = await api.jira<{ issueTypes?: CreateMetaType[]; values?: CreateMetaType[] }>(
    route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
  );
  if (!meta.ok) return fail('JIRA_ERROR', `Could not read the work item types for ${projectKey} (${meta.error}).`);
  const types = (meta.data?.issueTypes ?? meta.data?.values ?? []).filter((t) => !t.subtask);
  const preferred = ['epic', 'task', 'story'];
  const candidates = [
    ...preferred.map((n) => types.find((t) => t.name.toLowerCase() === n)).filter((t): t is CreateMetaType => !!t),
    ...types.filter((t) => !preferred.includes(t.name.toLowerCase())),
  ];
  if (candidates.length === 0) return fail('JIRA_ERROR', `${projectKey} has no work item type Cutline can create.`);

  const createdKeys: Record<string, string> = {};
  let typeIndex = 0;
  for (const x of preset.initiatives) {
    let created: string | null = null;
    while (created === null && typeIndex < candidates.length) {
      const t = candidates[typeIndex]!;
      const team = preset.departments.find((d) => d.id === x.primaryDepartmentId)!;
      const res = await api.jira<{ key?: string }>(route`/rest/api/3/issue`, {
        method: 'POST',
        body: {
          fields: {
            project: { key: projectKey },
            issuetype: { id: t.id },
            summary: `${x.title} (${x.issueKey})`,
            description: sampleDescription(x, preset),
            labels: [SAMPLE_LABEL, `team:${team.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`],
          },
        },
      });
      if (res.ok && res.data?.key && ISSUE_KEY_PATTERN.test(res.data.key)) {
        created = res.data.key;
      } else if (res.status === 400 && Object.keys(createdKeys).length === 0) {
        warnings.push(`Could not create a "${t.name}" work item (${res.error}); trying the next type.`);
        typeIndex++;
      } else {
        return {
          ok: false,
          code: res.status === 403 ? 'PERMISSION_DENIED' : 'JIRA_ERROR',
          message: `Stopped after creating ${Object.keys(createdKeys).length} sample work item(s): ${res.error ?? 'no key returned'}. Already created: ${Object.values(createdKeys).join(', ') || 'none'}.`,
          createdKeys,
        };
      }
    }
    if (created === null) return { ok: false, code: 'JIRA_ERROR', message: `${projectKey} rejected every work item type Cutline tried.`, createdKeys };
    createdKeys[x.id] = created;
  }
  const issueTypeName = candidates[typeIndex]!.name;

  // Blocks links. Jira's link direction is easy to get backwards, so the first
  // link is read back and the direction is corrected if needed.
  const links = preset.initiatives.flatMap((x) => x.blockedByIds.map((q) => ({ blocker: createdKeys[q]!, dependent: createdKeys[x.id]! })));
  if (links.length > 0 && !prof.profile.canLinkIssues) {
    warnings.push(`You cannot link work items in ${projectKey}, so ${links.length} Blocks link(s) were not created. Cutline still treats them as blockers in this plan.`);
  } else {
    let swapped = false;
    for (let n = 0; n < links.length; n++) {
      const { blocker, dependent } = links[n]!;
      const body = (s: boolean) => ({
        type: { name: 'Blocks' },
        inwardIssue: { key: s ? dependent : blocker },
        outwardIssue: { key: s ? blocker : dependent },
      });
      const res = await api.jira(route`/rest/api/3/issueLink`, { method: 'POST', body: body(swapped) });
      if (!res.ok) {
        warnings.push(`Could not link ${blocker} blocks ${dependent} (${res.error}).`);
        continue;
      }
      if (n === 0) {
        const check = await api.jira<{ fields?: { issuelinks?: (JiraIssueLink & { id?: string })[] } }>(
          route`/rest/api/3/issue/${dependent}?fields=${'issuelinks'}`,
        );
        const found = check.data?.fields?.issuelinks?.find((l) => l.inwardIssue?.key === blocker || l.outwardIssue?.key === blocker);
        if (!check.ok || !found) {
          warnings.push(`Could not read back the first Blocks link to confirm its direction; please check ${dependent} in Jira.`);
        } else if (found.outwardIssue?.key === blocker) {
          // Jira stored "dependent blocks blocker": delete and recreate the other way round.
          swapped = true;
          if (found.id) await api.jira(route`/rest/api/3/issueLink/${found.id}`, { method: 'DELETE' });
          const again = await api.jira(route`/rest/api/3/issueLink`, { method: 'POST', body: body(true) });
          if (!again.ok) warnings.push(`Could not correct the direction of the link between ${blocker} and ${dependent} (${again.error}).`);
        }
      }
    }
  }

  const keyOf = (id: string) => createdKeys[id]!;
  const round: PlanningRound = {
    ...preset,
    roundId: `seeded-${projectKey}-${presetId}`,
    title: `${preset.title} (${projectKey})`,
    source: 'live',
    initiatives: preset.initiatives.map((x) => ({ ...x, id: keyOf(x.id), issueKey: keyOf(x.id), blockedByIds: x.blockedByIds.map(keyOf) })),
  };
  return { ok: true, round, createdKeys, issueTypeName, warnings };
}

// ---------------------------------------------------------------------------
// Sync an approved cutline back to Jira (human-confirmed)
// ---------------------------------------------------------------------------

export interface SyncItemResult {
  issueKey: string;
  status: 'funded' | 'deferred';
  labelUpdated: boolean;
  commented: boolean;
  error: string | null;
}

export interface SyncOptions {
  counterfactuals?: EpicCounterfactual[];
  deadlineAt?: number;
  concurrency?: number;
}

function teamName(round: PlanningRound, id: string): string {
  return round.departments.find((d) => d.id === id)?.name ?? id;
}

export function buildSyncComment(
  round: PlanningRound,
  result: CutlineAllocationResult,
  x: InitiativeSpec,
  cf: EpicCounterfactual | undefined,
): { type: 'doc'; version: 1; content: AdfNode[] } {
  const funded = result.funded.find((f) => f.initiativeId === x.id);
  const header = paragraph(
    text('Cutline: ', true),
    funded ? `funded in the approved plan (${formatCentsExact(x.costCents)}).` : `below the cutline in the approved plan (${formatCentsExact(x.costCents)}).`,
  );
  const body: AdfNode[] = [header];
  if (funded) {
    const lines = Object.entries(funded.copayCentsByDept)
      .filter(([, v]) => v > 0)
      .map(([d, v]) => `${teamName(round, d)}: ${formatCentsExact(v)}`);
    // ADF lists need at least one item, so a $0 epic gets a sentence instead.
    if (lines.length > 0) body.push(paragraph('Cost split between the teams that asked for it:'), bulletList(lines));
    else body.push(paragraph('Cost: $0.00 (no team cost split needed).'));
    if (funded.pulledInAsBlockerFor.length > 0) body.push(paragraph(`Funded because ${funded.pulledInAsBlockerFor.join(', ')} needs it first.`));
  } else if (cf?.status === 'TRIM_AVAILABLE') {
    const share = Math.round((100 * cf.requiredTrimCents!) / (cf.requiredTrimCents! + cf.maxFundableCostCents!));
    body.push(
      paragraph(
        `It makes the cutline if its scope is trimmed by ${formatCentsExact(cf.requiredTrimCents!)}, to ${formatCentsExact(cf.maxFundableCostCents!)} or less.` +
          (share > 50 ? ` That is ${share}% of its cost; in practice this means deferring it unless the budget grows.` : ''),
      ),
    );
  } else if (cf) {
    body.push(paragraph(cf.limitingReason));
  }
  body.push(paragraph(`Snapshot code: ${result.snapshotCode}`), paragraph('Numbers come from the inputs entered in Cutline. This is a planning aid, not financial advice.'));
  return adfDocument(...body);
}

async function inBatches<T, R>(items: readonly T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export async function syncApprovedCutlineToJira(
  round: PlanningRound,
  result: CutlineAllocationResult,
  api: ProductApi,
  options: SyncOptions = {},
): Promise<AdapterResult<{ results: SyncItemResult[]; updated: number; failed: number }>> {
  if (round.source === 'preset') {
    return fail('PRESET_ROUND', 'This plan is a built-in example whose epic keys are not real Jira work items. Create sample epics in a project first, or scan a live project.');
  }
  if (!result.snapshotCode || !SNAPSHOT_PATTERN.test(result.snapshotCode)) {
    return fail('NO_SNAPSHOT', 'This plan has no snapshot code (nothing is funded or the plan is invalid), so nothing was written to Jira.');
  }
  const bad = round.initiatives.filter((x) => !ISSUE_KEY_PATTERN.test(x.issueKey));
  if (bad.length > 0) return fail('INVALID_INPUT', `These keys are not Jira work item keys: ${bad.map((x) => x.issueKey).join(', ')}.`);
  const projects = [...new Set(round.initiatives.map((x) => x.issueKey.split('-')[0]!))].sort();
  for (const p of projects) {
    const prof = await getCallerProfile(api, p);
    if (!prof.ok) return prof;
    if (!prof.profile.canEditIssues || !prof.profile.canAddComments) {
      return fail('PERMISSION_DENIED', `You need permission to edit and comment on work items in ${p}. Nothing was written to Jira.`);
    }
  }
  const deferred = round.initiatives.filter((x) => !result.fundedIds.includes(x.id)).map((x) => x.id);
  const cfs =
    options.counterfactuals ??
    (deferred.length > 0 ? computeEpicCounterfactuals(round, result, { onlyIds: deferred, deadlineAt: options.deadlineAt }) : []);
  const results = await inBatches(round.initiatives, options.concurrency ?? 4, async (x): Promise<SyncItemResult> => {
    const isFunded = result.fundedIds.includes(x.id);
    const [add, remove] = isFunded ? [FUNDED_LABEL, DEFERRED_LABEL] : [DEFERRED_LABEL, FUNDED_LABEL];
    const r: SyncItemResult = { issueKey: x.issueKey, status: isFunded ? 'funded' : 'deferred', labelUpdated: false, commented: false, error: null };
    const upd = await api.jira(route`/rest/api/3/issue/${x.issueKey}`, { method: 'PUT', body: { update: { labels: [{ add }, { remove }] } } });
    r.labelUpdated = upd.ok;
    const com = await api.jira(route`/rest/api/3/issue/${x.issueKey}/comment`, {
      method: 'POST',
      body: { body: buildSyncComment(round, result, x, cfs.find((c) => c.initiativeId === x.id)) },
    });
    r.commented = com.ok;
    const errs = [upd.ok ? null : `label: ${upd.error}`, com.ok ? null : `comment: ${com.error}`].filter((e): e is string => !!e);
    r.error = errs.length > 0 ? errs.join('; ') : null;
    return r;
  });
  const failed = results.filter((r) => r.error !== null).length;
  return { ok: true, results, updated: results.length - failed, failed };
}

/** Ids in a round that are valid initiative ids (used by tests and callers). */
export function isValidInitiativeId(id: string): boolean {
  return ID_PATTERN.test(id);
}
