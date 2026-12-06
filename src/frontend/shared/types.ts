/** Shapes returned by the ui-resolver functions. Browser-safe: types only. */
import type {
  BudgetBreakpointPoint,
  CutlineSolveResult,
  EpicCounterfactual,
  FairnessAuditResult,
  NaiveComparisonResult,
  PlanningRound,
} from '../../types/cutline';
import type { WorkingOrigin } from '../../types/workspace';

export interface PresetSummary {
  id: string;
  title: string;
  summary: string;
}

/** Everything the board needs to draw one plan. */
export interface EvalBundle {
  round: PlanningRound;
  result: CutlineSolveResult;
  audit: FairnessAuditResult | null;
  naive: NaiveComparisonResult | null;
  counterfactuals: EpicCounterfactual[];
  counterfactualsComplete: boolean;
  budgetCurve: BudgetBreakpointPoint[];
}

export interface BoardState {
  presets: PresetSummary[];
  active: ({ presetId: string | null } & EvalBundle) | null;
}

export interface CallerProfileView {
  accountId: string;
  displayName: string;
  canBrowse: boolean;
  canCreateIssues: boolean;
  canEditIssues: boolean;
  canAdministerProject: boolean;
  isJiraAdmin: boolean;
}

export interface BootstrapState {
  ok: boolean;
  signedIn: boolean;
  profile: CallerProfileView | null;
  profileError: string | null;
  presets: PresetSummary[];
  working: (EvalBundle & { title: string; origin: WorkingOrigin; presetId: string | null; projectKey: string | null; warnings: string[] }) | null;
  canUndo: boolean;
  project: {
    projectKey: string;
    hasRound: boolean;
    title: string | null;
    savedBy: string | null;
    savedAt: string | null;
    ballots: { departmentId: string; displayName: string; updatedAt: string; mine: boolean }[];
  } | null;
}

/** A resolver answer that carries a new plan. */
export type PlanReply = Partial<EvalBundle> & {
  ok: boolean;
  code?: string;
  message?: string;
  canUndo?: boolean;
  warnings?: string[];
  notes?: string[];
  /** Set when the action changed Jira or Confluence; Cutline's Undo cannot reverse that. */
  writesOutsideCutline?: boolean;
  /** On undo: where the restored working copy came from, and its project. */
  origin?: string;
  projectKey?: string | null;
};

export interface ActionReply {
  ok: boolean;
  code?: string;
  /** Plain-English answer from actions. */
  summary?: string;
  /** Plain-English answer from Phase 2 handlers and refusals. */
  message?: string;
  snapshotCode?: string;
  details?: Record<string, unknown>;
}

/** The text to show for a reply, whichever field it came in. */
export function replyText(r: { ok: boolean; summary?: string; message?: string }): string {
  return r.summary ?? r.message ?? (r.ok ? 'Done.' : 'Cutline could not answer.');
}
