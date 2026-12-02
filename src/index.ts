/**
 * Forge function entry points. Handler names here must match the
 * `handler` values in manifest.yml.
 */
import { privacy } from '@forge/api';
import { WhereConditions, kvs } from '@forge/kvs';
import {
  compareNaiveRanking as compareNaiveRankingAction,
  evaluateCutlineRound as evaluateCutlineRoundAction,
  explainEpicFunding as explainEpicFundingAction,
  loadPlanningPreset as loadPlanningPresetAction,
  simulateBudgetShock as simulateBudgetShockAction,
} from './services/actions';
import { forgeStore } from './services/forgeStore';
import { ACCOUNT_PREFIX, runPrivacyCycle, type StoredAccount } from './services/privacy';

export { uiResolverHandler as uiResolver } from './resolvers/uiResolver';

type ActionPayload = Record<string, unknown>;
const env = { store: forgeStore };

export const evaluateCutlineRound = (payload: ActionPayload) => evaluateCutlineRoundAction(payload, env);
export const simulateBudgetShock = (payload: ActionPayload) => simulateBudgetShockAction(payload, env);
export const explainEpicFunding = (payload: ActionPayload) => explainEpicFundingAction(payload, env);
export const compareNaiveRanking = (payload: ActionPayload) => compareNaiveRankingAction(payload, env);
export const loadPlanningPreset = (payload: ActionPayload) => loadPlanningPresetAction(payload, env);

export const privacyCycle = async () =>
  runPrivacyCycle({
    async listAccounts() {
      const out: StoredAccount[] = [];
      let cursor: string | undefined;
      do {
        let q = kvs.query().where('key', WhereConditions.beginsWith(ACCOUNT_PREFIX)).limit(100);
        if (cursor) q = q.cursor(cursor);
        const page = await q.getMany<StoredAccount>();
        for (const r of page.results) out.push(r.value);
        cursor = page.nextCursor;
      } while (cursor);
      return out;
    },
    report: (accounts) => privacy.reportPersonalData(accounts),
    deleteAccount: (accountId) => kvs.delete(`${ACCOUNT_PREFIX}${accountId}`),
  });
