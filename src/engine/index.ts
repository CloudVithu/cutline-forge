/** Public engine surface. */
import type { CutlineSolveResult, FairnessAuditResult, NaiveComparisonResult, PlanningRound } from '../types/cutline';
import { auditRound, computeNaiveBaseline } from './fairnessAudit';
import { solveCutline, type SolveOptions } from './mesDag';

export { solveCutline, DeadlineExceededError, waterFillPrice } from './mesDag';
export { auditRound, computeNaiveBaseline, computeShapleySplits, verifyEjrPlus, checkNoVeto, findOrphanedGoals } from './fairnessAudit';
export { computeEpicCounterfactuals, computeBudgetCurve } from './counterfactuals';
export { computeSnapshotCode, canonicalJson, SNAPSHOT_PATTERN } from './snapshot';
export { Rational, controlledHamiltonRound } from './rational';
export { formatCents, formatCentsExact } from './money';

export interface FullEvaluation {
  result: CutlineSolveResult;
  audit: FairnessAuditResult | null;
  naive: NaiveComparisonResult | null;
}

/** Solve, then audit and compare with the naive baseline when the plan is valid. */
export function evaluateRound(round: PlanningRound, options: SolveOptions = {}): FullEvaluation {
  const result = solveCutline(round, options);
  if (!result.ok) return { result, audit: null, naive: null };
  return { result, audit: auditRound(round, result), naive: computeNaiveBaseline(round) };
}
