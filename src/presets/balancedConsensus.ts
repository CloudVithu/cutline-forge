/**
 * Balanced consensus: teams mostly agree and nobody inflates scores. Cutline
 * and naive ranking land close to each other here, which is the point: the
 * method only changes the answer when the room is unfair.
 * The numbers are made up for the demo.
 */
import type { PlanningRound } from '../types/cutline';
import { dollars, epic, team } from './builder';

const GROWTH: [string, string] = ['goal-growth', 'Grow revenue'];
const QUALITY: [string, string] = ['goal-quality', 'Raise customer satisfaction'];

export const balancedConsensus: PlanningRound = {
  roundId: 'preset-balanced-consensus',
  title: 'Balanced consensus plan',
  source: 'preset',
  presetId: 'balanced-consensus',
  totalBudgetCents: dollars(500_000),
  normalizeBallots: true,
  enableCompletion: true,
  departments: [
    team('MKT', 'Marketing', 125_000, 'purple'),
    team('SALES', 'Sales', 125_000, 'blue'),
    team('CS', 'Customer Support', 125_000, 'teal'),
    team('FIN', 'Finance', 125_000, 'green'),
  ],
  capacityPools: [],
  initiatives: [
    epic('BAL-1', 'Customer health score', 'CS', 90_000, { MKT: 4, SALES: 5, CS: 6, FIN: 3 }, { goal: QUALITY }),
    epic('BAL-2', 'Pricing page refresh', 'MKT', 60_000, { MKT: 6, SALES: 5, CS: 2, FIN: 3 }, { goal: GROWTH }),
    epic('BAL-3', 'Renewal reminders', 'SALES', 45_000, { MKT: 2, SALES: 6, CS: 5, FIN: 4 }, { goal: GROWTH }),
    epic('BAL-4', 'Self-serve invoices', 'FIN', 70_000, { MKT: 1, SALES: 3, CS: 5, FIN: 6 }, { goal: QUALITY }),
    epic('BAL-5', 'Win-loss interviews', 'MKT', 40_000, { MKT: 5, SALES: 5, CS: 1, FIN: 1 }, { goal: GROWTH }),
    epic('BAL-6', 'Help center search', 'CS', 85_000, { MKT: 2, SALES: 2, CS: 6, FIN: 1 }, { goal: QUALITY }),
    epic('BAL-7', 'Usage-based billing pilot', 'FIN', 120_000, { MKT: 2, SALES: 4, CS: 1, FIN: 6 }, { goal: GROWTH }),
    epic('BAL-8', 'Partner referral program', 'SALES', 95_000, { MKT: 4, SALES: 6, CS: 1, FIN: 2 }, { goal: GROWTH }),
    epic('BAL-9', 'Onboarding emails', 'MKT', 35_000, { MKT: 5, SALES: 3, CS: 4, FIN: 1 }, { goal: QUALITY }),
    epic('BAL-10', 'Churn early warning', 'CS', 75_000, { MKT: 2, SALES: 4, CS: 6, FIN: 3 }, { goal: QUALITY }),
  ],
};
