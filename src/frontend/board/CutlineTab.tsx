import { useState } from 'react';
import { formatCentsExact } from '../../engine/money';
import type { CutlineAllocationResult, EpicCounterfactual, NaiveComparisonResult, PlanningRound } from '../../types/cutline';
import { CoPayBar, TeamChip, sharesFrom } from '../shared/teams';
import { benefitCheck, capacityUse, coaching, fmt, goalCoverage, headline, naivePayer, teamIndex, teamName } from './derive';

interface Props {
  round: PlanningRound;
  result: CutlineAllocationResult;
  naive: NaiveComparisonResult | null;
  counterfactuals: EpicCounterfactual[];
  counterfactualsComplete: boolean;
  busy: boolean;
  onTry: (initiativeId: string, cents: number) => void;
  onCalculateTrims: () => void;
}

export function CutlineTab(props: Props) {
  const { round, result } = props;
  const [view, setView] = useState<'cutline' | 'naive'>('cutline');
  const goals = goalCoverage(round, result.fundedIds);
  const pools = capacityUse(round, result.fundedIds);
  return (
    <div className="stack">
      <div className="panel">
        <p className="headline">{headline(round, result)}</p>
        <p className="soft">Every team gets its fair share of the budget, shared costs are split to the cent, and required blockers are always funded first.</p>
        {goals.length > 0 ? (
          <div className="row" aria-label="Strategic goals">
            {goals.map((g) =>
              g.funded > 0 ? (
                <span key={g.goalId} className="pill funded">
                  {g.goalName}: {g.funded} of {g.total} funded
                </span>
              ) : (
                <span key={g.goalId} className="pill bad">
                  {g.goalName}: nothing funded
                </span>
              ),
            )}
          </div>
        ) : null}
        {pools.length > 0 ? (
          <div className="meters">
            {pools.map((p) => (
              <div key={p.id} className={`meter${p.used > p.max ? ' over' : ''}`}>
                <div className="spread">
                  <span>{p.name}</span>
                  <span className="num">
                    {p.used} / {p.max} {p.unitLabel}
                  </span>
                </div>
                <svg className="track" viewBox="0 0 100 8" preserveAspectRatio="none" width="100%" height="8" aria-hidden="true">
                  <rect className="fillrect" x={0} y={0} width={Math.min(100, (p.used / Math.max(1, p.max)) * 100)} height={8} />
                </svg>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="spread">
        <div className="segmented" role="group" aria-label="Choose a view">
          <button aria-pressed={view === 'cutline'} onClick={() => setView('cutline')}>
            Cutline fair split
          </button>
          <button aria-pressed={view === 'naive'} onClick={() => setView('naive')} disabled={!props.naive}>
            Compare with naive voting
          </button>
        </div>
        {!props.counterfactualsComplete && result.unfundedIds.length > 0 ? (
          <button onClick={props.onCalculateTrims} disabled={props.busy}>
            Calculate trim targets
          </button>
        ) : null}
      </div>

      {view === 'cutline' ? <CutlineTable {...props} /> : <NaiveContrast round={round} result={result} naive={props.naive!} />}
    </div>
  );
}

function CutlineTable({ round, result, counterfactuals, busy, onTry }: Props) {
  const idx = teamIndex(round);
  const byId = new Map(round.initiatives.map((x) => [x.id, x] as const));
  const deferred = round.initiatives.filter((x) => !result.fundedIds.includes(x.id));
  const cfs = new Map(counterfactuals.map((c) => [c.initiativeId, c] as const));
  return (
    <div className="panel">
      <table>
        <thead>
          <tr>
            <th>Epic</th>
            <th>Owning team</th>
            <th className="num">Cost</th>
            <th>Who pays (shared cost split)</th>
          </tr>
        </thead>
        <tbody>
          {result.funded.map((f) => {
            const x = byId.get(f.initiativeId)!;
            const check = benefitCheck(x, f);
            return (
              <tr key={f.initiativeId}>
                <td>
                  <div>
                    <span className="epic-key">{f.issueKey}</span> {f.title}
                  </div>
                  <div className="row">
                    <span className="pill funded">Funded</span>
                    {f.pulledInAsBlockerFor.length > 0 ? <span className="pill warn">Required by {f.pulledInAsBlockerFor.join(', ')}</span> : null}
                    {check === 'below' ? <span className="pill neutral">Each team pays less than its own estimated benefit</span> : null}
                    {check === 'within' ? <span className="pill neutral">No team pays more than its estimated benefit</span> : null}
                    {check === 'over' ? <span className="pill bad">A team pays more than its estimated benefit</span> : null}
                  </div>
                </td>
                <td>
                  <TeamChip name={teamName(round, x.primaryDepartmentId)} index={idx.get(x.primaryDepartmentId) ?? 0} />
                </td>
                <td className="num money">{fmt(f.costCents)}</td>
                <td className="whopays">
                  <CoPayBar shares={sharesFrom(round.departments, f.copayCentsByDept)} total={f.costCents} />
                </td>
              </tr>
            );
          })}
          <tr className="divider">
            <td colSpan={4}>
              <div className="cutline">
                Cutline: {fmt(result.totalSpentCents)} of {fmt(result.totalBudgetCents)} used
              </div>
            </td>
          </tr>
          {deferred.map((x) => {
            const c = coaching(cfs.get(x.id));
            return (
              <tr key={x.id} className="belowrow">
                <td>
                  <div>
                    <span className="epic-key">{x.issueKey}</span> {x.title}
                  </div>
                  <div className="row">
                    <span className="pill below">Below the cutline</span>
                    <span className={c.tryCents !== null ? 'pill trim' : 'pill neutral'}>{c.text}</span>
                    {c.tryCents !== null ? (
                      <button onClick={() => onTry(x.id, c.tryCents!)} disabled={busy}>
                        Try {formatCentsExact(c.tryCents)} on my copy
                      </button>
                    ) : null}
                  </div>
                </td>
                <td>
                  <TeamChip name={teamName(round, x.primaryDepartmentId)} index={idx.get(x.primaryDepartmentId) ?? 0} />
                </td>
                <td className="num money">{fmt(x.costCents)}</td>
                <td className="faint">Not funded this round</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function NaiveContrast({ round, result, naive }: { round: PlanningRound; result: CutlineAllocationResult; naive: NaiveComparisonResult }) {
  const byId = new Map(round.initiatives.map((x) => [x.id, x] as const));
  const key = (id: string) => byId.get(id)?.issueKey ?? id;
  const wants = (dept: string) => round.initiatives.filter((x) => (x.rawDepartmentPoints[dept] ?? 0) > 0).map((x) => x.id);
  const teamsServed = round.departments.filter((d) => wants(d.id).length > 0);
  const servedByCutline = teamsServed.filter((d) => result.fundedIds.some((id) => wants(d.id).includes(id)));
  const vetoed = new Set(naive.evenSplitVetoedIds);
  const missing = new Map(naive.unfundedBlockerViolations.map((v) => [v.initiativeId, v.missingBlockerIds] as const));
  const naiveFunded = new Set(naive.naiveFundedIds);
  return (
    <div className="contrast">
      <div className="panel">
        <h2>Naive voting (points per $)</h2>
        <p className="soft">
          Rank by raw points per dollar, ignore Blocks links, and split shared costs evenly. Funds {naive.naiveFundedIds.length} epics for {fmt(naive.naiveSpentCents)}.
        </p>
        <ul className="issue-list">
          {naive.starvedDepartmentIds.map((d) => (
            <li key={`s-${d}`}>
              <span className="mark-bad">Problem:</span> {teamName(round, d)} gets nothing it asked for.
            </li>
          ))}
          {naive.evenSplitVetoedIds.map((id) => (
            <li key={`v-${id}`}>
              <span className="mark-bad">Problem:</span> {key(id)} {byId.get(id)?.title} ({fmt(byId.get(id)?.costCents ?? 0)}) is killed: an even split costs one team more than it gains.
            </li>
          ))}
          {naive.unfundedBlockerViolations.map((v) => (
            <li key={`b-${v.initiativeId}`}>
              <span className="mark-bad">Problem:</span> {key(v.initiativeId)} is funded without its required blocker {v.missingBlockerIds.map(key).join(', ')}.
            </li>
          ))}
          {naive.capacityOverruns.map((o) => (
            <li key={`c-${o.poolId}`}>
              <span className="mark-bad">Problem:</span> {o.poolName} is overbooked ({o.usedUnits} of {o.maxUnits}).
            </li>
          ))}
          {naive.optionGroupConflicts.map((g) => (
            <li key={`g-${g.optionGroupId}`}>
              <span className="mark-bad">Problem:</span> more than one option funded in "{g.optionGroupId}": {g.initiativeIds.map(key).join(', ')}.
            </li>
          ))}
        </ul>
        <h3>Naive ranking</h3>
        <table>
          <tbody>
            {naive.naiveRankingIds.map((id) => {
              const x = byId.get(id)!;
              return (
                <tr key={id}>
                  <td>
                    <span className="epic-key">{x.issueKey}</span> {x.title}
                    <div className="faint">{naivePayer(round, x)}</div>
                  </td>
                  <td>
                    {naiveFunded.has(id) ? <span className="pill funded">Funded</span> : <span className="pill below">Not funded</span>}{' '}
                    {missing.has(id) ? <span className="pill bad">No blocker {missing.get(id)!.map(key).join(', ')}</span> : null}
                    {vetoed.has(id) ? <span className="pill bad">Vetoed by even split</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>Cutline fair split</h2>
        <p className="soft">{headline(round, result)}</p>
        <ul className="issue-list">
          <li>
            <span className="mark-good">Fixed:</span> {servedByCutline.length} of {teamsServed.length} teams that asked for something get at least one epic they want.
          </li>
          {naive.evenSplitVetoedIds
            .filter((id) => result.fundedIds.includes(id))
            .map((id) => (
              <li key={`v-${id}`}>
                <span className="mark-good">Fixed:</span> {key(id)} is funded, and each team pays in line with how much it wants it.
              </li>
            ))}
          {naive.unfundedBlockerViolations.map((v) => (
            <li key={`b-${v.initiativeId}`}>
              <span className="mark-good">Fixed:</span>{' '}
              {result.fundedIds.includes(v.initiativeId)
                ? `${key(v.initiativeId)} is funded together with ${v.missingBlockerIds.map(key).join(', ')} (Required by ${key(v.initiativeId)}).`
                : `${key(v.initiativeId)} is not funded without its blocker.`}
            </li>
          ))}
          {naive.capacityOverruns.map((o) => (
            <li key={`c-${o.poolId}`}>
              <span className="mark-good">Fixed:</span> {o.poolName} stays within its {o.maxUnits} limit.
            </li>
          ))}
        </ul>
        <h3>Funded by Cutline</h3>
        <table>
          <tbody>
            {result.funded.map((f) => (
              <tr key={f.initiativeId}>
                <td>
                  <span className="epic-key">{f.issueKey}</span> {f.title}
                  {f.pulledInAsBlockerFor.length > 0 ? <div className="pill warn">Required by {f.pulledInAsBlockerFor.join(', ')}</div> : null}
                </td>
                <td className="whopays">
                  <CoPayBar shares={sharesFrom(round.departments, f.copayCentsByDept)} total={f.costCents} legend={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
