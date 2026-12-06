/** Typed wrappers around the ui-resolver functions. */
import type { EpicCounterfactual } from '../../types/cutline';
import { call } from '../shared/call';
import type { ActionReply, BootstrapState, PlanReply } from '../shared/types';

export interface Reply {
  ok: boolean;
  code?: string;
  message?: string;
  [k: string]: unknown;
}

export const api = {
  bootstrap: () => call<BootstrapState>('getBootstrapState'),
  loadPreset: (presetId: string) => call<PlanReply>('loadPresetRound', { presetId }),
  loadProjectCutline: (projectKey: string) => call<PlanReply & { savedBy?: string | null; savedAt?: string }>('loadProjectCutline', { projectKey }),
  listProjects: () => call<Reply & { projects?: { key: string; name: string }[]; truncated?: boolean }>('listJiraProjects'),
  listSpaces: () => call<Reply & { available?: boolean; spaces?: { id: string; key: string; name: string }[]; warning?: string | null }>('listConfluenceSpaces'),
  scan: (projectKey: string, totalBudgetDollars: number, jqlFilter: string) =>
    call<PlanReply & { issueSource?: string }>('scanLiveJiraProject', { projectKey, totalBudgetDollars, jqlFilter }),
  importPage: (pageIdOrUrl: string) => call<PlanReply & { pageTitle?: string }>('importConfluenceQbrPage', { pageIdOrUrl }),
  update: (params: Record<string, unknown>) => call<PlanReply>('updateRoundParameters', params),
  trim: (initiativeId: string, newCostDollars: number) => call<PlanReply>('simulateScopeTrimOnCopy', { initiativeId, newCostDollars }),
  undo: () => call<PlanReply>('undoWorkingCopy'),
  deferred: (initiativeIds?: string[]) =>
    call<Reply & { counterfactuals?: EpicCounterfactual[]; complete?: boolean }>('computeDeferredCounterfactuals', initiativeIds ? { initiativeIds } : {}),
  ballot: (projectKey: string, departmentId: string, pointsByInitiative: Record<string, number>) =>
    call<PlanReply>('submitDepartmentBallot', { projectKey, departmentId, pointsByInitiative }),
  saveProject: (projectKey: string) => call<Reply & { snapshotCode?: string | null; notes?: string[] }>('saveProjectCutline', { projectKey, confirm: true }),
  clearProject: (projectKey: string) => call<Reply>('clearProjectCutline', { projectKey, confirm: true }),
  seed: (projectKey: string, presetId: string) => call<PlanReply & { createdKeys?: Record<string, string> }>('seedSampleJiraEpics', { projectKey, presetId, confirm: true }),
  sync: (projectKey?: string) =>
    call<Reply & { results?: { issueKey: string; error: string | null }[] }>('syncCutlineToJira', projectKey ? { projectKey, confirm: true } : { confirm: true }),
  publish: (params: { spaceId: string; title: string; existingPageId?: string; parentPageId?: string; projectKey?: string }) =>
    call<Reply & { pageId?: string; version?: number; webui?: string | null; url?: string | null }>('publishToConfluence', { ...params, confirm: true }),
  deleteMine: () => call<Reply>('deleteMyWorkingData'),
  simulate: (budgetChangePercent: number) => call<ActionReply>('simulate', { budgetChangePercent }),
};
