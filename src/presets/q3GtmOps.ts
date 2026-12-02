/**
 * Flagship example: six teams bring $1.8M of "P0 Critical" epics to a
 * $900K Q3 planning meeting. The numbers are made up for the demo.
 */
import type { PlanningRound } from '../types/cutline';
import { dollars, epic, team } from './builder';

const PIPELINE: [string, string] = ['goal-pipeline', 'Grow EMEA pipeline'];
const RETENTION: [string, string] = ['goal-retention', 'Keep more customers'];
const PEOPLE: [string, string] = ['goal-people', 'Hire and grow great managers'];
const COMPLIANCE: [string, string] = ['goal-compliance', 'Stay audit-ready'];
const CLOSE: [string, string] = ['goal-close', 'Close the books faster'];

export const q3GtmOps: PlanningRound = {
  roundId: 'preset-q3-gtm-ops',
  title: 'Q3 go-to-market and operations plan',
  source: 'preset',
  presetId: 'q3-gtm-ops',
  totalBudgetCents: dollars(900_000),
  normalizeBallots: true,
  enableCompletion: true,
  departments: [
    team('MKT', 'Marketing', 200_000, 'purple'),
    team('SALES', 'Sales', 200_000, 'blue'),
    team('CS', 'Customer Support', 150_000, 'teal'),
    team('HR', 'HR', 100_000, 'orange'),
    team('LEGAL', 'Legal', 100_000, 'red'),
    team('FIN', 'Finance', 150_000, 'green'),
  ],
  capacityPools: [{ id: 'legal-review', name: 'Legal review', unitLabel: 'Legal review weeks', maxUnits: 8 }],
  initiatives: [
    epic('MKT-201', 'EMEA roadshow', 'MKT', 160_000, { MKT: 200, SALES: 60 }, { blockedBy: ['OPS-101'], goal: PIPELINE }),
    epic('OPS-101', 'Event vendor compliance onboarding', 'FIN', 35_000, {}, { goal: COMPLIANCE, demand: { 'legal-review': 1 } }),
    epic('MKT-202', 'Brand refresh', 'MKT', 292_000, { MKT: 100 }, { goal: PIPELINE }),
    epic('MKT-203', 'Paid search expansion', 'MKT', 120_000, { MKT: 100, SALES: 20 }, { goal: PIPELINE }),
    epic('SALES-301', 'CPQ pricing tool', 'SALES', 150_000, { SALES: 100, FIN: 3 }, { goal: PIPELINE }),
    epic('SALES-302', 'Partner portal', 'SALES', 140_000, { SALES: 100, MKT: 30 }, { goal: PIPELINE }),
    epic('SALES-303', 'Sales enablement content', 'SALES', 60_000, { SALES: 80, MKT: 40 }, { goal: PIPELINE }),
    epic(
      'CS-401',
      'Customer Proof Hub',
      'CS',
      80_000,
      { MKT: 60, SALES: 60, CS: 8 },
      { goal: RETENTION, demand: { 'legal-review': 1 }, benefit: { MKT: 50_000, SALES: 40_000, CS: 15_000 } },
    ),
    epic('CS-402', 'Support chatbot', 'CS', 180_000, { CS: 100 }, { goal: RETENTION }),
    epic('CS-403', 'Knowledge base revamp', 'CS', 90_000, { CS: 100 }, { goal: RETENTION }),
    epic('HR-108', 'Manager training program', 'HR', 95_000, { HR: 5 }, { goal: PEOPLE }),
    epic('HR-109', 'Recruiting pipeline revamp', 'HR', 78_000, { HR: 8 }, { goal: PEOPLE }),
    epic('LEGAL-501', 'Contract review automation', 'LEGAL', 85_000, { LEGAL: 6, SALES: 10 }, { goal: COMPLIANCE, demand: { 'legal-review': 3 } }),
    epic('LEGAL-502', 'GDPR data map refresh', 'LEGAL', 80_000, { LEGAL: 8 }, { goal: COMPLIANCE, demand: { 'legal-review': 4 } }),
    epic('FIN-601', 'Month-end close automation', 'FIN', 110_000, { FIN: 5 }, { goal: CLOSE }),
    epic('FIN-602', 'Spend dashboards', 'FIN', 45_000, { FIN: 3, MKT: 10 }, { goal: CLOSE }),
  ],
};
