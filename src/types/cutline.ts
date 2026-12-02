/**
 * Cutline domain types.
 *
 * Every money amount that crosses a JSON boundary is an integer number of
 * cents (`number`). Inside the engine, money and utilities are exact
 * rationals built on `bigint`. Exact rational values that we report are
 * strings of the form "numerator/denominator" (always with a denominator,
 * for example "5/1").
 */

/** Largest money amount accepted anywhere: $1,000,000,000.00 in cents. */
export const MAX_CENTS = 100_000_000_000;
/** Largest raw point value one team may give one initiative. */
export const MAX_POINTS = 1_000_000_000;
/** Largest capacity amount (pool size or demand). */
export const MAX_UNITS = 1_000_000_000;

export const LIMITS = {
  minDepartments: 1,
  maxDepartments: 12,
  maxCapacityPools: 4,
  minInitiatives: 1,
  maxInitiatives: 80,
} as const;

/** Ids are plain ASCII so Node and Python sort them identically. */
export const ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

export interface DepartmentSpec {
  id: string;
  name: string;
  /** This team's fair share of the total budget, in cents. */
  budgetShareCents: number;
  colorToken?: string;
}

export interface CapacityPoolSpec {
  id: string;
  name: string;
  /** For example "Legal review weeks". */
  unitLabel: string;
  maxUnits: number;
}

export interface InitiativeSpec {
  id: string;
  issueKey: string;
  title: string;
  primaryDepartmentId: string;
  costCents: number;
  /** Units used from each secondary capacity pool, keyed by pool id. */
  capacityDemands?: Record<string, number>;
  /** Ids of initiatives that must be funded whenever this one is funded. */
  blockedByIds: string[];
  /** At most one initiative per non-empty option group can be funded. */
  optionGroupId?: string;
  goalId?: string;
  goalName?: string;
  /** Raw priority points from each team, keyed by department id. */
  rawDepartmentPoints: Record<string, number>;
  /** Optional estimate of the dollar benefit each team expects, in cents. */
  estimatedDepartmentBenefitCents?: Record<string, number>;
}

export interface PlanningRound {
  roundId: string;
  title: string;
  source: 'preset' | 'live';
  presetId?: string;
  totalBudgetCents: number;
  /** Scale each team's points so they sum to 1 (defeats score inflation). */
  normalizeBallots: boolean;
  /** Run the endowment-scaling completion pass (spends leftover budget). */
  enableCompletion: boolean;
  departments: DepartmentSpec[];
  capacityPools: CapacityPoolSpec[];
  initiatives: InitiativeSpec[];
}

export type EngineErrorCode = 'INVALID_INPUT' | 'DEPENDENCY_CYCLE' | 'DEADLINE_EXCEEDED';

export interface EngineFailure {
  ok: false;
  code: EngineErrorCode;
  message: string;
  /** For DEPENDENCY_CYCLE: the ids along one cycle, in blocking order. */
  cycleIds?: string[];
  snapshotCode: null;
}

export interface FundedInitiativeAllocation {
  initiativeId: string;
  issueKey: string;
  title: string;
  costCents: number;
  /** 1-based step of the equal-shares pass that funded it. */
  selectionStep: number;
  /** Candidate bundle that won the step, e.g. "single:MKT-1" or "hub:OPS-101". */
  bundleKey: string;
  /** Exact price per unit of utility paid in that step, "num/den" cents. */
  effectiveRho: string;
  /** Exact cents each team pays, "num/den", keyed by department id. */
  exactShareCentsByDept: Record<string, string>;
  /** Whole cents each team pays; sums exactly to costCents. */
  copayCentsByDept: Record<string, number>;
  /** Initiatives in the same winning bundle that needed this one first. */
  pulledInAsBlockerFor: string[];
}

export interface CutlineAllocationResult {
  ok: true;
  roundId: string;
  /** Funded ids, ordered by selection step, then id. */
  fundedIds: string[];
  funded: FundedInitiativeAllocation[];
  /** Unfunded ids, in the round's initiative order. */
  unfundedIds: string[];
  totalBudgetCents: number;
  totalSpentCents: number;
  leftoverCents: number;
  spentCentsByDept: Record<string, number>;
  /** Endowment multiplier of the run that was kept, "num/den". */
  endowmentMultiplier: string;
  /** Number of equal-shares passes that were run. */
  passesRun: number;
  /** 64-character SHA-256 hex, or null when no plan exists. */
  snapshotCode: string | null;
}

export type CutlineSolveResult = CutlineAllocationResult | EngineFailure;

export interface NaiveDepartmentSpend {
  departmentId: string;
  spentCents: number;
}

export interface NaiveComparisonResult {
  /** Funded by naive "points per dollar" ranking, in ranking order. */
  naiveFundedIds: string[];
  naiveSpentCents: number;
  naiveSpentCentsByDept: Record<string, number>;
  /** Teams that voted but got nothing they voted for under naive ranking. */
  starvedDepartmentIds: string[];
  /** Naive picks funded while one of their required blockers is not funded. */
  unfundedBlockerViolations: { initiativeId: string; missingBlockerIds: string[] }[];
  /** Shared initiatives where an even split costs some team more than its benefit. */
  evenSplitVetoedIds: string[];
  /** Capacity pools the naive picks overbook. */
  capacityOverruns: { poolId: string; poolName: string; usedUnits: number; maxUnits: number }[];
  /** Option groups where the naive picks fund more than one option. */
  optionGroupConflicts: { optionGroupId: string; initiativeIds: string[] }[];
  /** Ranking order used by the naive method. */
  naiveRankingIds: string[];
}

/**
 * ZERO_UTILITY_GROUP: every member got nothing, yet their combined fair share
 * covers a bundle they all want. UNDER_REPRESENTED_GROUP: every member would
 * still value the bundle more than what it got even after adding any single
 * epic of the bundle (EJR+ style, up to one epic).
 */
export type EjrViolationKind = 'ZERO_UTILITY_GROUP' | 'UNDER_REPRESENTED_GROUP';

export interface EjrViolation {
  kind: EjrViolationKind;
  /** Smallest coalition found (fewest teams, then by sorted ids). */
  coalitionDeptIds: string[];
  coalitionBudgetCents: number;
  initiativeId: string;
  /** The initiative plus its unfunded blockers. */
  bundleIds: string[];
  bundleCostCents: number;
  /** Number of coalitions that could claim this bundle. */
  claimingCoalitions: number;
}

export interface ShapleySplit {
  initiativeId: string;
  game: 'benefit' | 'utility';
  playerDeptIds: string[];
  /** Value of the grand coalition: min(cost, sum of benefits) in cents. */
  coveredCents: number;
  exactShareCentsByDept: Record<string, string>;
  roundedShareCentsByDept: Record<string, number>;
}

export interface NoVetoCheck {
  initiativeId: string;
  /** Only checked when total estimated benefit is at least the cost. */
  applicable: boolean;
  satisfied: boolean;
  overBenefitDeptIds: string[];
}

export interface OrphanedGoal {
  goalId: string;
  goalName: string;
  initiativeIds: string[];
}

export interface FairnessAuditResult {
  ejrPlusSatisfied: boolean;
  ejrViolations: EjrViolation[];
  /** (2^teams - 1) * number of candidate bundles that were checked. */
  coalitionChecks: number;
  shapleyByInitiative: Record<string, ShapleySplit>;
  noVetoSatisfied: boolean;
  noVetoChecks: NoVetoCheck[];
  orphanedGoals: OrphanedGoal[];
}

export type CounterfactualStatus = 'FUNDED' | 'TRIM_AVAILABLE' | 'CAPACITY_OR_GROUP_BLOCKED' | 'ZERO_SUPPORT';

/** The specific reason behind a status that is not FUNDED or TRIM_AVAILABLE. */
export type LimitingFactor =
  | 'OPTION_GROUP'
  | 'CAPACITY_POOL'
  | 'BLOCKER_COST'
  | 'SUPPORTER_BUDGET'
  | 'NO_SUPPORT'
  | 'COST_TRIM';

export interface EpicCounterfactual {
  initiativeId: string;
  issueKey: string;
  status: CounterfactualStatus;
  currentCostCents: number;
  /** Largest whole-dollar cost found that is funded (the next dollar up is not). */
  maxFundableCostCents: number | null;
  requiredTrimCents: number | null;
  limitingFactor: LimitingFactor | null;
  limitingReason: string;
  solverCalls: number;
}

export interface BudgetBreakpointPoint {
  budgetPercent: number;
  totalBudgetCents: number;
  fundedIds: string[];
  totalSpentCents: number;
  orphanedGoalIds: string[];
}
