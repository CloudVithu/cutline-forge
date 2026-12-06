/**
 * Confluence REST v2 adapter, run as the signed-in user.
 *
 * - listConfluenceSpaces: degrades to { available: false } when the site has
 *   no Confluence or the app is not installed there.
 * - importRoundFromConfluencePage: reads a QBR page's tables into a round.
 *   Pasted URLs must belong to this site.
 * - publishCutlineDecisionToConfluence: human-confirmed create or update.
 */
import { route } from '@forge/api';
import { buildRoundModel } from '../engine/roundModel';
import { formatCents, formatCentsExact, parseMoneyToCents } from '../engine/money';
import {
  ID_PATTERN,
  LIMITS,
  MAX_CENTS,
  MAX_POINTS,
  type CutlineAllocationResult,
  type DepartmentSpec,
  type EpicCounterfactual,
  type FairnessAuditResult,
  type InitiativeSpec,
  type PlanningRound,
} from '../types/cutline';
import { adfDocument, extractTables, heading, infoPanel, paragraph, table, text, type AdfNode } from './adf';
import type { AdapterResult } from './jiraAdapter';
import { departmentIdFromName, equalShares } from './jiraAdapter';
import { isNeedsAuthenticationError, type ProductApi } from './productApi';

function fail(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message };
}

export const PAGE_ID_PATTERN = /^[1-9][0-9]{0,19}$/;

// ---------------------------------------------------------------------------
// Spaces
// ---------------------------------------------------------------------------

export interface SpaceSummary {
  id: string;
  key: string;
  name: string;
}

export async function listConfluenceSpaces(api: ProductApi): Promise<{ available: boolean; spaces: SpaceSummary[]; warning: string | null }> {
  let res;
  try {
    res = await api.confluence<{ results?: { id: string | number; key: string; name: string }[] }>(route`/wiki/api/v2/spaces?limit=${25}`);
  } catch (e) {
    if (isNeedsAuthenticationError(e)) throw e;
    return { available: false, spaces: [], warning: 'Confluence could not be reached from this app.' };
  }
  if (!res.ok) {
    if ([0, 401, 403, 404].includes(res.status)) {
      return {
        available: false,
        spaces: [],
        warning: 'Confluence is not available here (it may not be on this site, or Cutline is not installed in Confluence). Jira features still work.',
      };
    }
    return { available: false, spaces: [], warning: `Confluence returned an error (${res.error}).` };
  }
  const spaces = (res.data?.results ?? []).map((s) => ({ id: String(s.id), key: s.key, name: s.name }));
  return { available: true, spaces, warning: null };
}

// ---------------------------------------------------------------------------
// Page ids, short links and the host guard
// ---------------------------------------------------------------------------

/**
 * Confluence short links (/wiki/x/<code>) are the page id as 64-bit
 * little-endian bytes, base64-encoded with trailing "A" and "=" removed, and
 * with "/" written as "-" and "+" written as "_" (the opposite of RFC 4648
 * base64url). Only that one mapping is decoded: guessing another reading
 * could open an unrelated page.
 */
export function decodeTinyLinkCode(code: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,11}$/.test(code)) return null;
  const std = code.replace(/-/g, '/').replace(/_/g, '+').padEnd(12, 'A');
  const bytes = Buffer.from(std, 'base64');
  if (bytes.length < 8) return null;
  const id = bytes.readBigUInt64LE(0);
  return id > 0n ? id.toString() : null;
}

/** Encodes a page id the way Confluence builds short links (used in tests). */
export function encodeTinyLinkCode(pageId: string): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(pageId));
  return buf
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/A+$/, '')
    .replace(/\//g, '-')
    .replace(/\+/g, '_');
}

export type PageRef =
  | { kind: 'id'; pageId: string }
  | { kind: 'url'; host: string; pageId: string; viaShortLink: boolean }
  | { kind: 'invalid'; message: string };

/** Accepts a numeric id, a /wiki/spaces/.../pages/<id> URL, a viewpage.action?pageId= URL, or a /wiki/x/<code> short link. */
export function parsePageRef(input: string): PageRef {
  const s = input.trim();
  if (PAGE_ID_PATTERN.test(s)) return { kind: 'id', pageId: s };
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return { kind: 'invalid', message: 'Paste a Confluence page link or a numeric page id.' };
  }
  if (url.protocol !== 'https:') return { kind: 'invalid', message: 'Only https Confluence links are accepted.' };
  const host = url.hostname.toLowerCase();
  const pages = /\/wiki\/spaces\/[^/]+\/pages\/(?:edit-v2\/)?([0-9]+)(?:\/|$)/.exec(url.pathname);
  if (pages && PAGE_ID_PATTERN.test(pages[1]!)) return { kind: 'url', host, pageId: pages[1]!, viaShortLink: false };
  const viewPage = url.pathname.endsWith('/pages/viewpage.action') ? url.searchParams.get('pageId') : null;
  if (viewPage && PAGE_ID_PATTERN.test(viewPage)) return { kind: 'url', host, pageId: viewPage, viaShortLink: false };
  const tiny = /^\/wiki\/x\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (tiny) {
    const id = decodeTinyLinkCode(tiny[1]!);
    if (id) return { kind: 'url', host, pageId: id, viaShortLink: true };
  }
  return { kind: 'invalid', message: 'That link does not look like a Confluence page link.' };
}

export async function siteHostname(api: ProductApi): Promise<string | null> {
  const res = await api.jira<{ baseUrl?: string }>(route`/rest/api/3/serverInfo`);
  if (!res.ok || !res.data?.baseUrl) return null;
  try {
    return new URL(res.data.baseUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// QBR import
// ---------------------------------------------------------------------------

export { parseMoneyToCents } from '../engine/money';

const norm = (h: string) => h.trim().toLowerCase().replace(/\s+/g, ' ');
const KEY_HEADERS = ['key', 'id', 'key/id', 'issue', 'issue key', 'epic', 'epic key', 'work item'];
const TITLE_HEADERS = ['title', 'summary', 'name', 'initiative', 'epic name'];
const COST_HEADERS = ['cost', 'cost ($)', 'cost (usd)', 'budget', 'estimate', 'estimate ($)', 'ask'];
const TEAM_HEADERS = ['team', 'department', 'owner', 'owning team', 'primary team'];
const BLOCKED_HEADERS = ['blocked by', 'blockers', 'depends on', 'dependencies'];
const SHARE_HEADERS = ['budget', 'budget share', 'share', 'allocation', 'budget ($)'];
/** Header rows of the decision page this adapter publishes; such a page is a result, not an import source. */
const DECISION_FUNDED_HEADERS = ['Key', 'Initiative', 'Cost', 'Who pays', 'Note'];
const DECISION_LEDGER_HEADERS = ['Team', 'Fair share', 'Spent', 'Initiatives co-funded'];

function col(headers: string[], names: string[]): number {
  return headers.findIndex((h) => names.includes(norm(h)));
}

export interface ImportOutcome {
  round: PlanningRound;
  importWarnings: string[];
  pageId: string;
  pageTitle: string;
}

/** Builds a round from the tables in an ADF document (exported for tests). */
export function roundFromAdf(adf: AdfNode, pageId: string, pageTitle: string): AdapterResult<ImportOutcome> {
  const warnings: string[] = [];
  const tables = extractTables(adf).filter((t) => t.length >= 2);
  const headerIs = (t: string[][], names: string[]) => t[0]!.length === names.length && t[0]!.every((h, i) => norm(h) === names[i]);
  if (
    tables.some((t) => headerIs(t, DECISION_FUNDED_HEADERS.map(norm))) &&
    tables.some((t) => headerIs(t, DECISION_LEDGER_HEADERS.map(norm)))
  ) {
    return fail(
      'DECISION_PAGE',
      'This is a Cutline decision page (the result of a plan), not a planning table. Import the planning page it was made from, or load the saved project cutline.',
    );
  }
  const initTable = tables.find((t) => col(t[0]!, KEY_HEADERS) >= 0 && col(t[0]!, COST_HEADERS) >= 0 && col(t[0]!, TITLE_HEADERS) >= 0);
  if (!initTable) {
    return fail('NO_TABLE', 'No initiatives table was found. Add a table with Key, Title and Cost columns (and optionally Team, Blocked By and one column of points per team).');
  }
  const budgetTable = tables.find((t) => t !== initTable && col(t[0]!, TEAM_HEADERS) >= 0 && col(t[0]!, SHARE_HEADERS) >= 0);
  const header = initTable[0]!;
  const iKey = col(header, KEY_HEADERS);
  const iTitle = col(header, TITLE_HEADERS);
  const iCost = col(header, COST_HEADERS);
  const iTeam = col(header, TEAM_HEADERS);
  const iBlocked = col(header, BLOCKED_HEADERS);
  const fixed = new Set([iKey, iTitle, iCost, iTeam, iBlocked].filter((i) => i >= 0));
  const rows = initTable.slice(1).filter((r) => r.some((c) => c !== ''));
  if (rows.length > LIMITS.maxInitiatives) {
    warnings.push(`The table has ${rows.length} rows; only the first ${LIMITS.maxInitiatives} were imported.`);
    rows.length = LIMITS.maxInitiatives;
  }

  // Departments: from the budgets table, else from point columns and the team column.
  const taken = new Set<string>();
  const departments: DepartmentSpec[] = [];
  const deptByName = new Map<string, string>();
  const addDept = (name: string, shareCents: number) => {
    const key = name.trim().toLowerCase();
    if (!key || deptByName.has(key)) return;
    if (departments.length >= LIMITS.maxDepartments) {
      warnings.push(`More than ${LIMITS.maxDepartments} teams; "${name}" was left out.`);
      return;
    }
    const id = departmentIdFromName(name, taken);
    departments.push({ id, name: name.trim(), budgetShareCents: shareCents });
    deptByName.set(key, id);
    deptByName.set(id.toLowerCase(), id);
  };
  let haveShares = false;
  if (budgetTable) {
    const bh = budgetTable[0]!;
    const bTeam = col(bh, TEAM_HEADERS);
    const bShare = col(bh, SHARE_HEADERS);
    for (const r of budgetTable.slice(1)) {
      const name = r[bTeam] ?? '';
      if (!name || /^total$/i.test(name.trim())) continue;
      const cents = parseMoneyToCents(r[bShare] ?? '');
      if (cents === null || cents < 0 || cents > MAX_CENTS) {
        warnings.push(`Budget for "${name}" ("${r[bShare] ?? ''}") is not an amount; it was set to $0.`);
        addDept(name, 0);
      } else {
        addDept(name, cents);
      }
    }
    haveShares = departments.length > 0;
  }
  const pointCols: { index: number; deptId: string }[] = [];
  header.forEach((h, i) => {
    if (fixed.has(i) || !h.trim()) return;
    const known = deptByName.get(h.trim().toLowerCase());
    if (known) {
      pointCols.push({ index: i, deptId: known });
      return;
    }
    if (haveShares) {
      warnings.push(`Column "${h}" does not match a team in the budgets table, so it was ignored.`);
      return;
    }
    if (rows.every((r) => (r[i] ?? '').trim() === '')) {
      warnings.push(`Column "${h}" is empty, so it was ignored.`);
      return;
    }
    const numeric = rows.every((r) => (r[i] ?? '').trim() === '' || /^\d+(\.\d+)?$/.test((r[i] ?? '').trim()));
    if (numeric) {
      addDept(h, 0);
      const id = deptByName.get(h.trim().toLowerCase());
      if (id) pointCols.push({ index: i, deptId: id });
    } else {
      warnings.push(`Column "${h}" is not numeric, so it was ignored.`);
    }
  });
  if (iTeam >= 0) {
    for (const r of rows) {
      const t = (r[iTeam] ?? '').trim();
      if (t && !deptByName.has(t.toLowerCase())) {
        if (haveShares) warnings.push(`Team "${t}" is not in the budgets table; its initiatives were assigned to the first team.`);
        else addDept(t, 0);
      }
    }
  }
  if (departments.length === 0) return fail('NO_TEAMS', 'No teams were found. Add a Team column, team point columns, or a Department Budgets table.');

  // Initiatives.
  const initiatives: InitiativeSpec[] = [];
  const seen = new Set<string>();
  rows.forEach((r, n) => {
    const key = (r[iKey] ?? '').trim();
    if (!ID_PATTERN.test(key)) {
      warnings.push(`Row ${n + 2}: "${key}" is not a usable key (letters, digits, ".", "_", ":" or "-"); the row was skipped.`);
      return;
    }
    if (seen.has(key)) {
      warnings.push(`Row ${n + 2}: key ${key} appears twice; the second row was skipped.`);
      return;
    }
    seen.add(key);
    let cost = parseMoneyToCents(r[iCost] ?? '');
    if (cost === null || cost < 0 || cost > MAX_CENTS) {
      warnings.push(`${key}: cost "${r[iCost] ?? ''}" is not an amount; it was set to $0. Fix it before deciding.`);
      cost = 0;
    }
    const teamCell = iTeam >= 0 ? (r[iTeam] ?? '').trim().toLowerCase() : '';
    let primary = deptByName.get(teamCell);
    if (!primary) {
      primary = departments[0]!.id;
      if (iTeam < 0) {
        // no team column at all: reported once below
      } else if (!teamCell) warnings.push(`${key}: no team given; assigned to ${departments[0]!.name}.`);
    }
    const points: Record<string, number> = {};
    for (const pc of pointCols) {
      const v = (r[pc.index] ?? '').trim();
      if (v === '') continue;
      const num = Number(v);
      if (!Number.isFinite(num) || num < 0) continue;
      const whole = Math.min(MAX_POINTS, Math.round(num));
      if (whole !== num) warnings.push(`${key}: ${v} points from ${pc.deptId} were rounded to ${whole}.`);
      if (whole > 0) points[pc.deptId] = whole;
    }
    if (pointCols.length === 0) points[primary] = 3;
    const blocked = iBlocked >= 0 ? (r[iBlocked] ?? '').split(/[\s,;]+/).filter((b) => b !== '' && b !== '-') : [];
    initiatives.push({
      id: key,
      issueKey: key,
      title: ((r[iTitle] ?? '').trim() || key).slice(0, 255),
      primaryDepartmentId: primary,
      costCents: cost,
      blockedByIds: blocked,
      rawDepartmentPoints: points,
    });
  });
  if (iTeam < 0) warnings.push(`No Team column; every initiative is owned by ${departments[0]!.name} unless team points say otherwise.`);
  if (pointCols.length === 0) warnings.push('No team point columns were found, so each initiative starts with 3 points from its own team.');
  if (initiatives.length === 0) return fail('NO_ROWS', 'The initiatives table has no usable rows.');

  // Unknown blockers are dropped with a warning rather than failing the import.
  const ids = new Set(initiatives.map((x) => x.id));
  for (const x of initiatives) {
    const unknown = x.blockedByIds.filter((b) => !ids.has(b) || b === x.id);
    if (unknown.length > 0) {
      warnings.push(`${x.id}: blocker(s) ${unknown.join(', ')} are not in the table and were ignored.`);
      x.blockedByIds = x.blockedByIds.filter((b) => ids.has(b) && b !== x.id);
    }
    x.blockedByIds = [...new Set(x.blockedByIds)];
  }

  let total: number;
  if (haveShares) {
    total = departments.reduce((a, d) => a + d.budgetShareCents, 0);
  } else {
    const ask = initiatives.reduce((a, x) => a + x.costCents, 0);
    total = Math.min(MAX_CENTS, Math.floor(ask / 2));
    const shares = equalShares(departments.map((d) => d.id), total);
    departments.forEach((d, i) => (d.budgetShareCents = shares[i]!));
    warnings.push(`No Department Budgets table, so the budget was set to half of the total ask (${formatCents(total)}), split equally between teams. Edit it before deciding.`);
  }
  const round: PlanningRound = {
    roundId: `confluence-${pageId}`,
    title: pageTitle.slice(0, 200) || `Confluence page ${pageId}`,
    source: 'live',
    totalBudgetCents: total,
    normalizeBallots: true,
    enableCompletion: true,
    departments,
    capacityPools: [],
    initiatives,
  };
  const built = buildRoundModel(round);
  if (!built.ok && built.code !== 'DEPENDENCY_CYCLE') return fail('INVALID_ROUND', `The page's tables do not make a valid plan: ${built.message}`);
  if (!built.ok) warnings.push(built.message);
  return { ok: true, round, importWarnings: warnings, pageId, pageTitle };
}

export async function importRoundFromConfluencePage(pageIdOrUrl: string, api: ProductApi): Promise<AdapterResult<ImportOutcome>> {
  const ref = parsePageRef(pageIdOrUrl);
  if (ref.kind === 'invalid') return fail('INVALID_INPUT', ref.message);
  if (ref.kind === 'url') {
    const host = await siteHostname(api);
    if (!host) return fail('SITE_UNKNOWN', 'Could not confirm this site\'s address, so the link was not opened.');
    if (host !== ref.host) return fail('FOREIGN_SITE', `That link points to ${ref.host}, not this site (${host}). Cutline only imports pages from this site.`);
  }
  const res = await api.confluence<{ id?: string | number; title?: string; body?: { atlas_doc_format?: { value?: string } } }>(
    route`/wiki/api/v2/pages/${ref.pageId}?body-format=${'atlas_doc_format'}`,
  );
  if (!res.ok) {
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return fail('PAGE_NOT_AVAILABLE', 'That page does not exist or you do not have permission to view it.');
    }
    return fail('CONFLUENCE_ERROR', `Confluence returned an error (${res.error}).`);
  }
  let adf: AdfNode;
  try {
    adf = JSON.parse(res.data?.body?.atlas_doc_format?.value ?? '') as AdfNode;
  } catch {
    return fail('CONFLUENCE_ERROR', 'The page body could not be read.');
  }
  return roundFromAdf(adf, ref.pageId, res.data?.title ?? '');
}

// ---------------------------------------------------------------------------
// Publish the decision (human-confirmed)
// ---------------------------------------------------------------------------

export interface PublishInput {
  spaceId: string;
  parentPageId?: string;
  existingPageId?: string;
  title: string;
  round: PlanningRound;
  result: CutlineAllocationResult;
  audit: FairnessAuditResult;
  counterfactuals?: EpicCounterfactual[];
}

export function buildDecisionDocument(input: PublishInput): { type: 'doc'; version: 1; content: AdfNode[] } {
  const { round, result, audit } = input;
  const name = (id: string) => round.departments.find((d) => d.id === id)?.name ?? id;
  const byId = new Map(round.initiatives.map((x) => [x.id, x] as const));
  const deferred = round.initiatives.filter((x) => !result.fundedIds.includes(x.id));
  const cfs = new Map((input.counterfactuals ?? []).map((c) => [c.initiativeId, c] as const));
  const summary = infoPanel(
    'info',
    paragraph(text(`${result.fundedIds.length} of ${round.initiatives.length} initiatives funded, ${deferred.length} deferred.`, true)),
    paragraph(`Budget used: ${formatCents(result.totalSpentCents)} of ${formatCents(result.totalBudgetCents)}.`),
    paragraph(`Snapshot code: ${result.snapshotCode ?? 'none (no plan was produced)'}`),
    paragraph('These numbers come from the costs, team budgets and priorities entered in Cutline. They are a planning aid, not financial or legal advice.'),
  );
  const fundedRows = result.funded.map((f) => {
    const payers = Object.entries(f.copayCentsByDept)
      .filter(([, v]) => v > 0)
      .map(([d, v]) => `${name(d)} ${formatCentsExact(v)}`)
      .join(', ');
    return [
      f.issueKey,
      f.title,
      formatCentsExact(f.costCents),
      f.costCents === 0 && payers === '' ? 'No cost split ($0.00)' : payers,
      f.pulledInAsBlockerFor.length > 0 ? `Required by ${f.pulledInAsBlockerFor.join(', ')}` : '',
    ];
  });
  const ledgerRows = round.departments.map((d) => [
    d.name,
    formatCentsExact(d.budgetShareCents),
    formatCentsExact(result.spentCentsByDept[d.id] ?? 0),
    String(result.funded.filter((f) => (f.copayCentsByDept[d.id] ?? 0) > 0).length),
  ]);
  const deferredRows = deferred.map((x) => {
    const c = cfs.get(x.id);
    const target =
      c?.status === 'TRIM_AVAILABLE'
        ? `Trim ${formatCentsExact(c.requiredTrimCents!)} (to ${formatCentsExact(c.maxFundableCostCents!)})`
        : c
          ? c.limitingReason
          : 'Not calculated';
    return [x.issueKey, x.title, formatCentsExact(x.costCents), name(x.primaryDepartmentId), target];
  });
  const fairness = audit.ejrPlusSatisfied
    ? 'Fairness check passed: no group of teams could have paid for an initiative they all wanted from their fair share and got less.'
    : `Fairness check flagged ${audit.ejrViolations.length} group(s) of teams that got less than their fair share could buy.`;
  return adfDocument(
    summary,
    heading(2, 'Funded initiatives and cost split'),
    table(DECISION_FUNDED_HEADERS, fundedRows),
    heading(2, 'Team budget ledger'),
    table(DECISION_LEDGER_HEADERS, ledgerRows),
    heading(2, 'Deferred initiatives and scope-trim targets'),
    deferredRows.length > 0
      ? table(['Key', 'Initiative', 'Cost', 'Team', 'What it would take'], deferredRows)
      : paragraph('Nothing was deferred.'),
    heading(3, 'How this was decided'),
    paragraph(
      `Each team got a fair share of the budget, and initiatives were funded in the order the teams that wanted them could best afford them, with required blockers funded first (Method of Equal Shares over the Blocks graph). ${fairness}`,
    ),
    paragraph(`Shared costs were split exactly to the cent. ${byId.size} initiatives were considered.`),
  );
}

export async function publishCutlineDecisionToConfluence(
  input: PublishInput,
  api: ProductApi,
): Promise<AdapterResult<{ pageId: string; version: number; created: boolean; webui: string | null; url: string | null }>> {
  if (!PAGE_ID_PATTERN.test(input.spaceId)) return fail('INVALID_INPUT', 'Choose a Confluence space.');
  if (input.parentPageId !== undefined && !PAGE_ID_PATTERN.test(input.parentPageId)) return fail('INVALID_INPUT', 'The parent page id is not valid.');
  if (input.existingPageId !== undefined && !PAGE_ID_PATTERN.test(input.existingPageId)) return fail('INVALID_INPUT', 'The page id to update is not valid.');
  const title = input.title.trim();
  if (title.length === 0 || title.length > 255) return fail('INVALID_INPUT', 'The page title must be 1 to 255 characters.');
  if (!input.result.snapshotCode) return fail('NO_SNAPSHOT', 'This plan has no snapshot code, so it was not published.');
  const body = { representation: 'atlas_doc_format', value: JSON.stringify(buildDecisionDocument(input)) };
  type PageResponse = { id?: string | number; version?: { number?: number }; _links?: { webui?: string; tinyui?: string; base?: string } };
  /** Full link from Confluence's own reply: base + short link (or the page path); null if it gave none. */
  const pageUrl = (links: PageResponse['_links']): string | null => {
    const base = links?.base ?? '';
    const path = links?.tinyui ?? links?.webui ?? '';
    return /^https:\/\/[^\s/]+\/wiki$/.test(base) && /^\/\S*$/.test(path) ? `${base}${path}` : null;
  };
  if (input.existingPageId) {
    const cur = await api.confluence<PageResponse>(route`/wiki/api/v2/pages/${input.existingPageId}`);
    if (!cur.ok) {
      return fail(cur.status === 404 || cur.status === 403 ? 'PAGE_NOT_AVAILABLE' : 'CONFLUENCE_ERROR', `Could not open the page to update (${cur.error}).`);
    }
    const next = (cur.data?.version?.number ?? 0) + 1;
    const res = await api.confluence<PageResponse>(route`/wiki/api/v2/pages/${input.existingPageId}`, {
      method: 'PUT',
      body: { id: input.existingPageId, status: 'current', title, body, version: { number: next, message: `Cutline decision ${input.result.snapshotCode.slice(0, 12)}` } },
    });
    if (!res.ok) return fail('CONFLUENCE_ERROR', `Confluence did not accept the update (${res.error}).`);
    return { ok: true, pageId: input.existingPageId, version: res.data?.version?.number ?? next, created: false, webui: res.data?._links?.webui ?? null, url: pageUrl(res.data?._links) };
  }
  const create: Record<string, unknown> = { spaceId: input.spaceId, status: 'current', title, body };
  if (input.parentPageId) create.parentId = input.parentPageId;
  const res = await api.confluence<PageResponse>(route`/wiki/api/v2/pages`, { method: 'POST', body: create });
  if (!res.ok) return fail('CONFLUENCE_ERROR', `Confluence did not create the page (${res.error}).`);
  return { ok: true, pageId: String(res.data?.id ?? ''), version: res.data?.version?.number ?? 1, created: true, webui: res.data?._links?.webui ?? null, url: pageUrl(res.data?._links) };
}
