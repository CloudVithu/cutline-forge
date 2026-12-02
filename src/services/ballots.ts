/**
 * Applying department ballots to a round. For each department the most
 * recent ballot wins (ties go to the smaller account id), and it replaces
 * that department's points on every initiative: initiatives it does not
 * mention get 0 points from that department.
 */
import { MAX_POINTS, type PlanningRound } from '../types/cutline';
import type { BallotRecord } from '../types/workspace';

export function latestBallotByDepartment(ballots: readonly BallotRecord[]): Map<string, BallotRecord> {
  const out = new Map<string, BallotRecord>();
  for (const b of ballots) {
    const cur = out.get(b.departmentId);
    if (!cur || b.updatedAt > cur.updatedAt || (b.updatedAt === cur.updatedAt && b.accountId < cur.accountId)) {
      out.set(b.departmentId, b);
    }
  }
  return out;
}

export function sanitizePoints(points: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(points)) {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < 0) continue;
    out[k] = Math.min(MAX_POINTS, Math.round(n));
  }
  return out;
}

/** Returns a copy of the round with ballots applied, plus notes about ignored ballots. */
export function applyBallots(round: PlanningRound, ballots: readonly BallotRecord[]): { round: PlanningRound; notes: string[] } {
  const notes: string[] = [];
  const depts = new Set(round.departments.map((d) => d.id));
  const latest = latestBallotByDepartment(ballots);
  const applied = [...latest.values()].filter((b) => {
    if (depts.has(b.departmentId)) return true;
    notes.push(`A ballot for team "${b.departmentId}" was ignored because that team is not in this plan.`);
    return false;
  });
  if (applied.length === 0) return { round, notes };
  const initiatives = round.initiatives.map((x) => {
    const pts = { ...x.rawDepartmentPoints };
    for (const b of applied) {
      const v = b.pointsByInitiative[x.id] ?? 0;
      if (v > 0) pts[b.departmentId] = v;
      else delete pts[b.departmentId];
    }
    return { ...x, rawDepartmentPoints: pts };
  });
  notes.push(`Ballots applied for: ${applied.map((b) => b.departmentId).sort().join(', ')}.`);
  return { round: { ...round, initiatives }, notes };
}
