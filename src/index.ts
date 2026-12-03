/**
 * Forge function entry points. Handler names here must match the
 * `handler` values in manifest.yml.
 */
import { privacy } from '@forge/api';
import { createUserProductApi } from './adapters/forgeUserApi';
import {
  compareNaiveRanking as compareNaiveRankingAction,
  evaluateCutlineRound as evaluateCutlineRoundAction,
  explainEpicFunding as explainEpicFundingAction,
  loadPlanningPreset as loadPlanningPresetAction,
  simulateBudgetShock as simulateBudgetShockAction,
  type ActionEnv,
} from './services/actions';
import { resolveCallerAccountId, type InvocationContext } from './services/caller';
import { forgeStore } from './services/forgeStore';
import { runPrivacyCycle } from './services/privacy';

export { uiResolverHandler as uiResolver } from './resolvers/uiResolver';

type ActionPayload = { [input: string]: unknown };

/**
 * Rovo and MCP actions get the caller from the invocation context (second
 * argument, or the platform-supplied payload.context), never from inputs.
 */
async function actionEnv(payload: ActionPayload, context?: InvocationContext): Promise<ActionEnv> {
  const ctx = context ?? (payload?.context as InvocationContext | undefined) ?? {};
  const accountId = await resolveCallerAccountId(ctx, createUserProductApi());
  return { store: forgeStore, accountId };
}

export const evaluateCutlineRound = async (payload: ActionPayload, context?: InvocationContext) =>
  evaluateCutlineRoundAction(payload, await actionEnv(payload, context));
export const simulateBudgetShock = async (payload: ActionPayload, context?: InvocationContext) =>
  simulateBudgetShockAction(payload, await actionEnv(payload, context));
export const explainEpicFunding = async (payload: ActionPayload, context?: InvocationContext) =>
  explainEpicFundingAction(payload, await actionEnv(payload, context));
export const compareNaiveRanking = async (payload: ActionPayload, context?: InvocationContext) =>
  compareNaiveRankingAction(payload, await actionEnv(payload, context));
export const loadPlanningPreset = async (payload: ActionPayload, context?: InvocationContext) =>
  loadPlanningPresetAction(payload, await actionEnv(payload, context));

export const privacyCycle = async () => {
  const counts = await runPrivacyCycle({ store: forgeStore, report: (accounts) => privacy.reportPersonalData(accounts) });
  // Aggregate numbers only: no account ids, names or project keys in logs.
  console.info('cutline privacy cycle', counts);
  return counts;
};
