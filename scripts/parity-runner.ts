/**
 * Batch entry point for scripts/verify_mes_parity.py.
 * Reads {"rounds": PlanningRound[]} as JSON on stdin and writes one result
 * per round as JSON on stdout.
 */
import { solveCutline } from '../src/engine/mesDag';
import { computeShapleySplits } from '../src/engine/fairnessAudit';
import type { PlanningRound } from '../src/types/cutline';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const input = JSON.parse(await readStdin()) as { rounds: PlanningRound[] };
const results = input.rounds.map((round) => {
  const res = solveCutline(round, { skipSnapshot: true });
  if (!res.ok) return { ok: false, code: res.code, cycleIds: res.cycleIds ?? null };
  return {
    ok: true,
    fundedIds: res.fundedIds,
    endowmentMultiplier: res.endowmentMultiplier,
    funded: res.funded.map((f) => ({
      id: f.initiativeId,
      step: f.selectionStep,
      bundleKey: f.bundleKey,
      rho: f.effectiveRho,
      exact: f.exactShareCentsByDept,
      copay: f.copayCentsByDept,
    })),
    shapley: computeShapleySplits(round, res.fundedIds),
  };
});
process.stdout.write(JSON.stringify({ results }));
