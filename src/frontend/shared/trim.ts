import { formatCentsExact } from '../../engine/money';

/** The one trim sentence the board and the Jira panel both show; a trim of more than half the cost says so. */
export function trimSentence(requiredTrimCents: number, maxFundableCostCents: number): string {
  const base = `Trim ${formatCentsExact(requiredTrimCents)} (to ${formatCentsExact(maxFundableCostCents)}) to make the cut`;
  const share = Math.round((100 * requiredTrimCents) / (requiredTrimCents + maxFundableCostCents));
  return share > 50 ? `${base}: ${share}% of its cost, so in practice defer it unless the budget grows` : base;
}
