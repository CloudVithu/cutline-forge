/** Resolver functions for the Jira global page, project page and issue panel. */
import Resolver from '@forge/resolver';
import { auditRound, computeNaiveBaseline } from '../engine/fairnessAudit';
import { solveCutline } from '../engine/mesDag';
import { PRESETS } from '../presets';
import {
  ACTIVE_ROUND_KEY,
  explainEpicFunding,
  loadPlanningPreset,
  simulateBudgetShock,
  type ActiveRoundRecord,
} from '../services/actions';
import { forgeStore } from '../services/forgeStore';

const env = { store: forgeStore };

async function boardState() {
  const saved = await forgeStore.get<ActiveRoundRecord>(ACTIVE_ROUND_KEY);
  const presets = PRESETS.map((p) => ({ id: p.id, title: p.title, summary: p.summary }));
  if (!saved?.round) return { presets, active: null };
  const result = solveCutline(saved.round);
  if (!result.ok) return { presets, active: { presetId: saved.presetId, round: saved.round, result, audit: null, naive: null } };
  return {
    presets,
    active: {
      presetId: saved.presetId,
      round: saved.round,
      result,
      audit: auditRound(saved.round, result),
      naive: computeNaiveBaseline(saved.round),
    },
  };
}

const resolver = new Resolver();

resolver.define('getBoard', async () => boardState());

resolver.define('loadPreset', async (req) => {
  const payload = (req.payload ?? {}) as { presetId?: string };
  const response = await loadPlanningPreset({ presetId: payload.presetId }, env);
  return { response, board: await boardState() };
});

resolver.define('simulate', async (req) => {
  const payload = (req.payload ?? {}) as { budgetChangePercent?: number };
  return simulateBudgetShock({ budgetChangePercent: payload.budgetChangePercent }, env);
});

resolver.define('explainIssue', async (req) => {
  const ctx = req.context as { extension?: { issue?: { key?: string } } };
  const issueKey = ctx.extension?.issue?.key;
  if (!issueKey) return { ok: false, summary: 'Open this panel from a Jira issue to check its funding.' };
  const saved = await forgeStore.get<ActiveRoundRecord>(ACTIVE_ROUND_KEY);
  if (!saved?.round) {
    return { ok: false, summary: 'No Cutline plan is active yet. Open the Cutline budget planner page and load a plan first.' };
  }
  return explainEpicFunding({ issueKey }, env);
});

export const uiResolverHandler = resolver.getDefinitions();
