/**
 * Annual marketing mix: Demand Gen inflates its scores 100x, two agency
 * options compete in one option group, and creative studio time is limited.
 * The numbers are made up for the demo.
 */
import type { PlanningRound } from '../types/cutline';
import { dollars, epic, team } from './builder';

const AWARENESS: [string, string] = ['goal-awareness', 'Grow brand awareness'];
const PIPELINE: [string, string] = ['goal-pipeline', 'Fill the sales pipeline'];
const LAUNCH: [string, string] = ['goal-launch', 'Land the spring launch'];

export const annualMarketingMix: PlanningRound = {
  roundId: 'preset-annual-marketing-mix',
  title: 'Annual marketing mix',
  source: 'preset',
  presetId: 'annual-marketing-mix',
  totalBudgetCents: dollars(2_400_000),
  normalizeBallots: true,
  enableCompletion: true,
  departments: [
    team('BRAND', 'Brand', 700_000, 'purple'),
    team('DEMAND', 'Demand Gen', 800_000, 'blue'),
    team('PMM', 'Product Marketing', 500_000, 'teal'),
    team('EVENTS', 'Field Events', 400_000, 'orange'),
  ],
  capacityPools: [{ id: 'studio', name: 'Creative studio', unitLabel: 'studio weeks', maxUnits: 20 }],
  initiatives: [
    epic('MIX-1', 'Retain current creative agency', 'BRAND', 600_000, { BRAND: 5, PMM: 2 }, { group: 'agency', goal: AWARENESS }),
    epic('MIX-2', 'Switch to a new creative agency', 'BRAND', 520_000, { BRAND: 6, EVENTS: 1 }, { group: 'agency', goal: AWARENESS }),
    epic('MIX-3', 'Always-on paid social', 'DEMAND', 450_000, { DEMAND: 900 }, { goal: PIPELINE, demand: { studio: 6 } }),
    epic('MIX-4', 'Webinar program', 'DEMAND', 220_000, { DEMAND: 800, PMM: 3 }, { goal: PIPELINE, demand: { studio: 3 } }),
    epic('MIX-5', 'Intent data subscription', 'DEMAND', 180_000, { DEMAND: 700 }, { goal: PIPELINE }),
    epic('MIX-6', 'Spring launch campaign', 'PMM', 380_000, { PMM: 9, BRAND: 3, DEMAND: 100 }, { goal: LAUNCH, demand: { studio: 8 } }),
    epic('MIX-7', 'Competitive battlecards', 'PMM', 90_000, { PMM: 6 }, { goal: LAUNCH }),
    epic('MIX-8', 'Customer advisory board', 'PMM', 150_000, { PMM: 4, EVENTS: 2 }, { goal: LAUNCH }),
    epic('MIX-9', 'Flagship user conference', 'EVENTS', 900_000, { EVENTS: 9, BRAND: 2, DEMAND: 200 }, { goal: AWARENESS, demand: { studio: 7 } }),
    epic('MIX-10', 'Regional roadshows', 'EVENTS', 260_000, { EVENTS: 6, DEMAND: 100 }, { goal: PIPELINE }),
    epic('MIX-11', 'Brand tracking study', 'BRAND', 120_000, { BRAND: 4 }, { goal: AWARENESS }),
    epic('MIX-12', 'Website redesign', 'BRAND', 480_000, { BRAND: 7, DEMAND: 300, PMM: 2 }, { goal: AWARENESS, demand: { studio: 9 } }),
  ],
};
