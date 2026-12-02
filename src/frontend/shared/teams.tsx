/** Team colours (12-colour, colour-blind-safe cycle) and the stacked co-pay bar. */
import { formatCentsExact } from '../../engine/money';
import type { DepartmentSpec } from '../../types/cutline';

export const TEAM_COLOURS = 12;

export function teamClass(index: number): string {
  return `t${((index % TEAM_COLOURS) + TEAM_COLOURS) % TEAM_COLOURS}`;
}

export function TeamChip({ name, index }: { name: string; index: number }) {
  return (
    <span className="teamchip">
      <span className={`swatch ${teamClass(index)}`} aria-hidden="true" />
      <span>{name}</span>
    </span>
  );
}

export interface Share {
  departmentId: string;
  team: string;
  index: number;
  cents: number;
}

export function sharesFrom(departments: DepartmentSpec[], copay: Record<string, number>): Share[] {
  return departments
    .map((d, index) => ({ departmentId: d.id, team: d.name, index, cents: copay[d.id] ?? 0 }))
    .filter((s) => s.cents > 0);
}

/**
 * Stacked bar of who pays, drawn as SVG so widths are attributes (no inline
 * styles). Colour is never the only signal: the legend names every team.
 */
export function CoPayBar({ shares, total, legend = true }: { shares: Share[]; total: number; legend?: boolean }) {
  const sum = shares.reduce((a, s) => a + s.cents, 0) || 1;
  let x = 0;
  const label = shares.map((s) => `${s.team} ${formatCentsExact(s.cents)}`).join(', ');
  return (
    <div>
      <svg className="copaybar" viewBox="0 0 1000 10" preserveAspectRatio="none" role="img" aria-label={`Who pays: ${label || 'nobody'}`}>
        {shares.map((s, i) => {
          const w = (s.cents / sum) * 1000;
          const rect = <rect key={s.departmentId} className={teamClass(s.index)} x={x} y={0} width={w} height={10} />;
          const gap = i < shares.length - 1 ? <rect key={`${s.departmentId}-gap`} className="gap" x={x + w - 2} y={0} width={2} height={10} /> : null;
          x += w;
          return [rect, gap];
        })}
      </svg>
      {legend ? (
        <div className="copaylegend">
          {shares.length === 0 ? <span>{total === 0 ? 'No cost split ($0.00)' : 'Nobody pays'}</span> : null}
          {shares.map((s) => (
            <span key={s.departmentId}>
              <span className={`swatch ${teamClass(s.index)}`} aria-hidden="true" />
              {s.team} <span className="money">{formatCentsExact(s.cents)}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
