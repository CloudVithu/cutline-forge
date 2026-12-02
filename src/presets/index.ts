/** Built-in example planning rounds. All numbers are made up for demos. */
import type { PlanningRound } from '../types/cutline';
import { annualMarketingMix } from './annualMarketingMix';
import { balancedConsensus } from './balancedConsensus';
import { q3GtmOps } from './q3GtmOps';
import { sharedOpsEnablement } from './sharedOpsEnablement';

export interface PresetInfo {
  id: string;
  title: string;
  /** One plain-English sentence about what the example shows. */
  summary: string;
  round: PlanningRound;
}

export const DEFAULT_PRESET_ID = 'q3-gtm-ops';

export const PRESETS: readonly PresetInfo[] = [
  {
    id: 'q3-gtm-ops',
    title: 'Q3 six-team planning ($900K)',
    summary:
      'Six teams bring $1.8M of epics to a $900K meeting. Naive voting starves HR and Legal, kills a shared $80K Customer Proof Hub, and funds the EMEA roadshow without its required blocker.',
    round: q3GtmOps,
  },
  {
    id: 'annual-marketing-mix',
    title: 'Annual marketing mix ($2.4M)',
    summary:
      'Demand Gen scores everything 100 times higher than the other teams. Cutline scales each team to the same voting weight, picks at most one agency, and respects studio capacity.',
    round: annualMarketingMix,
  },
  {
    id: 'shared-ops-enablement',
    title: 'Shared operations enablement ($600K)',
    summary:
      'A single sign-on rollout blocks three team projects. Cutline funds it once for everyone who needs it and splits shared tool costs across the teams that benefit.',
    round: sharedOpsEnablement,
  },
  {
    id: 'balanced-consensus',
    title: 'Balanced consensus ($500K)',
    summary: 'Teams mostly agree and nobody inflates scores, so Cutline and naive ranking land close together.',
    round: balancedConsensus,
  },
];

export function getPreset(id: string): PresetInfo | undefined {
  return PRESETS.find((p) => p.id === id);
}

/** A deep copy, so callers can change it safely. */
export function clonePresetRound(id: string): PlanningRound | undefined {
  const p = getPreset(id);
  return p ? (JSON.parse(JSON.stringify(p.round)) as PlanningRound) : undefined;
}
