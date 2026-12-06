/** Pure helpers that turn a plan into what the board shows. Browser-safe. */
import { trimSentence } from '../shared/trim';
import type { CutlineAllocationResult, EpicCounterfactual, FundedInitiativeAllocation, InitiativeSpec, PlanningRound } from '../../types/cutline';

export function teamIndex(round: PlanningRound): Map<string, number> {
  return new Map(round.departments.map((d, i) => [d.id, i] as const));
}

export function teamName(round: PlanningRound, id: string): string {
  return round.departments.find((d) => d.id === id)?.name ?? id;
}

export function headline(round: PlanningRound, r: CutlineAllocationResult): string {
  return `${r.fundedIds.length} of ${round.initiatives.length} epics funded, ${fmt(r.totalSpentCents)} of ${fmt(r.totalBudgetCents)} used.`;
}

/** Whole dollars when exact, otherwise cents (matches the backend's formatCents). */
export function fmt(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}$${whole}${abs % 100 === 0 ? '' : `.${String(abs % 100).padStart(2, '0')}`}`;
}

export interface GoalCoverage {
  goalId: string;
  goalName: string;
  funded: number;
  total: number;
}

export function goalCoverage(round: PlanningRound, fundedIds: readonly string[]): GoalCoverage[] {
  const funded = new Set(fundedIds);
  const map = new Map<string, GoalCoverage>();
  for (const x of round.initiatives) {
    if (!x.goalId) continue;
    const g = map.get(x.goalId) ?? { goalId: x.goalId, goalName: x.goalName ?? x.goalId, funded: 0, total: 0 };
    g.total++;
    if (funded.has(x.id)) g.funded++;
    map.set(x.goalId, g);
  }
  return [...map.values()];
}

export function capacityUse(round: PlanningRound, fundedIds: readonly string[]) {
  const funded = new Set(fundedIds);
  return round.capacityPools.map((k) => ({
    id: k.id,
    name: k.name,
    unitLabel: k.unitLabel,
    max: k.maxUnits,
    used: round.initiatives.filter((x) => funded.has(x.id)).reduce((a, x) => a + (x.capacityDemands?.[k.id] ?? 0), 0),
  }));
}

/** Plain-English coaching for a deferred epic. */
/** Help text in the Scan dialog: where each cost comes from. */
export const SCAN_HELP =
  'Reads open epics (or top-level work items) as you. Each cost comes from a Budget, Cost or Estimate ($) field, or an "Estimated cost:" line in the description; otherwise it is estimated and listed as a note. Nothing in Jira changes.';

/** Point totals with thousands separators: 4300 -> "4,300". */
export function fmtPoints(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function coaching(cf: EpicCounterfactual | undefined): { text: string; tryCents: number | null } {
  if (!cf) return { text: 'Trim target not calculated yet.', tryCents: null };
  if (cf.status === 'TRIM_AVAILABLE' && cf.requiredTrimCents !== null && cf.maxFundableCostCents !== null) {
    return { text: trimSentence(cf.requiredTrimCents, cf.maxFundableCostCents), tryCents: cf.maxFundableCostCents };
  }
  return { text: cf.limitingReason, tryCents: null };
}

/** How each team's payment compares with its own estimated benefit. */
export function benefitCheck(x: InitiativeSpec, f: FundedInitiativeAllocation): 'below' | 'within' | 'over' | null {
  const est = x.estimatedDepartmentBenefitCents;
  if (!est || Object.keys(est).length === 0) return null;
  const payers = Object.entries(f.copayCentsByDept).filter(([, v]) => v > 0);
  if (payers.some(([d, v]) => v > (est[d] ?? 0))) return 'over';
  if (payers.every(([d, v]) => v < (est[d] ?? 0))) return 'below';
  return 'within';
}

/** Primary team pays all, unless the epic has 2+ benefiting teams (even split). */
export function naivePayer(round: PlanningRound, x: InitiativeSpec): string {
  const ben = Object.entries(x.estimatedDepartmentBenefitCents ?? {}).filter(([, v]) => v > 0);
  if (ben.length >= 2) return `Even split across ${ben.map(([d]) => teamName(round, d)).join(', ')}`;
  return `${teamName(round, x.primaryDepartmentId)} pays 100%`;
}

/** The line naming the plan on screen, so the example picker is not mistaken for it. */
export function nowShowing(title: string, origin: string | undefined): string {
  return `Now showing: ${title} (${originLabel(origin)})`;
}

export function originLabel(origin: string | undefined): string {
  switch (origin) {
    case 'preset':
      return 'Built-in example - made-up numbers';
    case 'jira-scan':
      return 'Live Jira scan';
    case 'confluence-import':
      return 'Confluence import';
    case 'seeded':
      return 'Sample epics created in Jira';
    case 'project-cutline':
    case 'project-copy':
      return 'Saved project cutline';
    default:
      return 'Working copy';
  }
}
