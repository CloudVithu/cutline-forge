/** Stored records for working copies, shared project rounds and ballots. */
import type { PlanningRound } from './cutline';

export type WorkingOrigin = 'preset' | 'jira-scan' | 'confluence-import' | 'seeded' | 'project-copy' | 'project-cutline';

export interface WorkingRoundRecord {
  round: PlanningRound;
  origin: WorkingOrigin;
  presetId: string | null;
  projectKey: string | null;
  sourcePageId: string | null;
  warnings: string[];
  updatedAt: string;
}

export interface BallotRecord {
  accountId: string;
  displayName: string;
  departmentId: string;
  /** Raw priority points by initiative id (issue key for live rounds). */
  pointsByInitiative: Record<string, number>;
  updatedAt: string;
}

export interface ProjectBallotsRecord {
  projectKey: string;
  /** Keyed by the voter's account id. */
  ballots: Record<string, BallotRecord>;
}

export interface ProjectRoundRecord {
  projectKey: string;
  round: PlanningRound;
  savedBy: { accountId: string; displayName: string } | null;
  savedAt: string;
  snapshotCode: string | null;
}
