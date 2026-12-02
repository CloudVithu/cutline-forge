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
  /** Plain-English answer from actions. */
  summary?: string;
  /** Plain-English answer from Phase 2 handlers and refusals. */
  message?: string;
  snapshotCode?: string;
}

/** The text to show for a reply, whichever field it came in. */
export function replyText(r: ActionReply): string {
  return r.summary ?? r.message ?? (r.ok ? 'Done.' : 'Cutline could not answer.');
}
