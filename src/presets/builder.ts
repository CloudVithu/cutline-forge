/** Small helpers that keep the preset files readable. */
import type { DepartmentSpec, InitiativeSpec } from '../types/cutline';

export const dollars = (d: number): number => Math.round(d * 100);

export function team(id: string, name: string, shareDollars: number, colorToken?: string): DepartmentSpec {
  const t: DepartmentSpec = { id, name, budgetShareCents: dollars(shareDollars) };
  if (colorToken) t.colorToken = colorToken;
  return t;
}

export interface EpicOptions {
  blockedBy?: string[];
  group?: string;
  goal?: [string, string];
  demand?: Record<string, number>;
  /** Estimated benefit per team, in dollars. */
  benefit?: Record<string, number>;
}

export function epic(
  key: string,
  title: string,
  primary: string,
  costDollars: number,
  points: Record<string, number>,
  opts: EpicOptions = {},
): InitiativeSpec {
  const x: InitiativeSpec = {
    id: key,
    issueKey: key,
    title,
    primaryDepartmentId: primary,
    costCents: dollars(costDollars),
    blockedByIds: opts.blockedBy ?? [],
    rawDepartmentPoints: points,
  };
  if (opts.group) x.optionGroupId = opts.group;
  if (opts.goal) {
    x.goalId = opts.goal[0];
    x.goalName = opts.goal[1];
  }
  if (opts.demand) x.capacityDemands = opts.demand;
  if (opts.benefit) {
    x.estimatedDepartmentBenefitCents = Object.fromEntries(Object.entries(opts.benefit).map(([k, v]) => [k, dollars(v)]));
  }
  return x;
}
