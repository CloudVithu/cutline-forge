/**
 * Shared operations enablement: one single sign-on rollout blocks three
 * team projects, and shared tools have benefit estimates from several teams.
 * The numbers are made up for the demo.
 */
import type { PlanningRound } from '../types/cutline';
import { dollars, epic, team } from './builder';

const ACCESS: [string, string] = ['goal-access', 'One login for every tool'];
const SPEED: [string, string] = ['goal-speed', 'Faster quote-to-cash'];
const SERVICE: [string, string] = ['goal-service', 'Faster support answers'];

export const sharedOpsEnablement: PlanningRound = {
  roundId: 'preset-shared-ops-enablement',
  title: 'Shared operations enablement',
  source: 'preset',
  presetId: 'shared-ops-enablement',
  totalBudgetCents: dollars(600_000),
  normalizeBallots: true,
  enableCompletion: true,
  departments: [
    team('IT', 'IT', 150_000, 'blue'),
    team('SOPS', 'Sales Ops', 150_000, 'purple'),
    team('SUPOPS', 'Support Ops', 120_000, 'teal'),
    team('FINOPS', 'Finance Ops', 100_000, 'green'),
    team('PEOPLE', 'People Ops', 80_000, 'orange'),
  ],
  capacityPools: [{ id: 'it-eng', name: 'IT engineering', unitLabel: 'engineer weeks', maxUnits: 30 }],
  initiatives: [
    epic('ENB-1', 'Single sign-on rollout', 'IT', 70_000, { IT: 3 }, { goal: ACCESS, demand: { 'it-eng': 8 } }),
    epic('ENB-2', 'CRM to billing sync', 'SOPS', 120_000, { SOPS: 8, FINOPS: 5 }, {
      blockedBy: ['ENB-1'],
      goal: SPEED,
      demand: { 'it-eng': 6 },
      benefit: { SOPS: 90_000, FINOPS: 70_000 },
    }),
    epic('ENB-3', 'Support console upgrade', 'SUPOPS', 110_000, { SUPOPS: 10, IT: 1 }, { blockedBy: ['ENB-1'], goal: SERVICE, demand: { 'it-eng': 5 } }),
    epic('ENB-4', 'HR system access automation', 'PEOPLE', 70_000, { PEOPLE: 10, IT: 3 }, {
      blockedBy: ['ENB-1'],
      goal: ACCESS,
      demand: { 'it-eng': 4 },
      benefit: { PEOPLE: 60_000, IT: 35_000 },
    }),
    epic('ENB-5', 'Shared analytics warehouse', 'IT', 180_000, { IT: 2, SOPS: 4, SUPOPS: 3, FINOPS: 4 }, {
      goal: SPEED,
      demand: { 'it-eng': 10 },
      benefit: { IT: 60_000, SOPS: 70_000, SUPOPS: 80_000, FINOPS: 60_000 },
    }),
    epic('ENB-6', 'Quote approval workflow', 'SOPS', 75_000, { SOPS: 6 }, { goal: SPEED }),
    epic('ENB-7', 'Support macros library', 'SUPOPS', 40_000, { SUPOPS: 5 }, { goal: SERVICE }),
    epic('ENB-8', 'Expense tool rollout', 'FINOPS', 85_000, { FINOPS: 6, PEOPLE: 2 }, { goal: SPEED }),
    epic('ENB-9', 'Onboarding checklist bot', 'PEOPLE', 50_000, { PEOPLE: 2 }, { goal: ACCESS }),
    epic('ENB-10', 'Device management upgrade', 'IT', 95_000, { IT: 6 }, { goal: ACCESS, demand: { 'it-eng': 6 } }),
  ],
};
