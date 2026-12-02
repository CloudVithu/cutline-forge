/**
 * Deterministic snapshot code: SHA-256 over canonical JSON (object keys
 * sorted, arrays kept in order, undefined fields dropped) of the round, the
 * funded ids, and every whole-cent co-pay.
 */
import { createHash } from 'node:crypto';
import type { CutlineAllocationResult, PlanningRound } from '../types/cutline';

export const SNAPSHOT_PATTERN = /^[0-9a-f]{64}$/;

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  switch (typeof value) {
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number');
      return JSON.stringify(value);
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'object': {
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported type ${typeof value}`);
  }
}

/** Returns the snapshot code, or null when there is no funded plan. */
export function computeSnapshotCode(
  round: PlanningRound,
  result: Pick<CutlineAllocationResult, 'ok' | 'fundedIds' | 'funded'>,
): string | null {
  if (!result.ok || result.fundedIds.length === 0) return null;
  const copayCentsByDept: Record<string, Record<string, number>> = {};
  for (const f of result.funded) copayCentsByDept[f.initiativeId] = f.copayCentsByDept;
  const payload = canonicalJson({ round, fundedIds: result.fundedIds, copayCentsByDept });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}
