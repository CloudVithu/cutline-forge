/** Shapes returned by the ui-resolver functions. */
import type {
  CutlineSolveResult,
  FairnessAuditResult,
  NaiveComparisonResult,
  PlanningRound,
} from '../../types/cutline';

export interface PresetSummary {
  id: string;
  title: string;
  summary: string;
}

export interface BoardState {
  presets: PresetSummary[];
  active: {
    presetId: string | null;
    round: PlanningRound;
    result: CutlineSolveResult;
    audit: FairnessAuditResult | null;
    naive: NaiveComparisonResult | null;
  } | null;
}

export interface ActionReply {
  ok: boolean;
  summary: string;
  snapshotCode?: string;
}
