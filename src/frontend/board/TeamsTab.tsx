import { useEffect, useMemo, useState } from 'react';
import { formatCentsExact } from '../../engine/money';
import type { CutlineAllocationResult, PlanningRound } from '../../types/cutline';
import type { BootstrapState, PlanReply } from '../shared/types';
import { teamClass } from '../shared/teams';
import { fmt, fmtPoints } from './derive';

interface Props {
  round: PlanningRound;
  result: CutlineAllocationResult;
  origin: string;
  projectKey: string | null;
  project: BootstrapState['project'];
  busy: boolean;
  onUpdate: (params: Record<string, unknown>, success?: string) => Promise<PlanReply | null>;
  onBallot: (projectKey: string, departmentId: string, points: Record<string, number>) => Promise<void>;
}

function pointsOf(round: PlanningRound, deptId: string): Record<string, number> {
  return Object.fromEntries(round.initiatives.map((x) => [x.id, x.rawDepartmentPoints[deptId] ?? 0]));
}

/** Did anything a team would notice change between two results? */
function sameOutcome(a: CutlineAllocationResult, b: CutlineAllocationResult): { sameSet: boolean; copayDiffCents: number } {
  const sameSet = [...a.fundedIds].sort().join() === [...b.fundedIds].sort().join();
  let diff = 0;
  for (const f of a.funded) {
    const g = b.funded.find((x) => x.initiativeId === f.initiativeId);
    for (const [d, v] of Object.entries(f.copayCentsByDept)) diff += Math.abs(v - (g?.copayCentsByDept[d] ?? 0));
  }
  for (const g of b.funded) if (!a.fundedIds.includes(g.initiativeId)) diff += g.costCents;
  return { sameSet, copayDiffCents: diff };
}

export function TeamsTab({ round, result, origin, projectKey, project, busy, onUpdate, onBallot }: Props) {
  const [teamId, setTeamId] = useState(round.departments[0]?.id ?? '');
  const team = round.departments.find((d) => d.id === teamId) ?? round.departments[0]!;
  const original = useMemo(() => pointsOf(round, team.id), [round, team.id]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [inflation, setInflation] = useState<string | null>(null);
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [shares, setShares] = useState<Record<string, string>>({});

  useEffect(() => {
    setDraft(Object.fromEntries(Object.entries(original).map(([k, v]) => [k, String(v)])));
  }, [original]);
  useEffect(() => {
    setCosts(Object.fromEntries(round.initiatives.map((x) => [x.id, String(x.costCents / 100)])));
    setShares(Object.fromEntries(round.departments.map((d) => [d.id, String(d.budgetShareCents / 100)])));
  }, [round]);

  const draftPoints = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, Math.max(0, Math.round(Number(v) || 0))]));
  const changed = Object.keys(draftPoints).some((k) => draftPoints[k] !== original[k]);
  const totalPoints = Object.values(original).reduce((a, b) => a + b, 0);

  async function testInflation() {
    const before = result;
    const inflated = Object.fromEntries(Object.entries(original).map(([k, v]) => [k, v * 10]));
    const reply = await onUpdate({ departmentPoints: { [team.id]: inflated } }, `${team.name}'s points were multiplied by 10 on your copy.`);
    if (!reply?.ok || !reply.result?.ok) return;
    const cmp = sameOutcome(before, reply.result);
    if (round.normalizeBallots) {
      setInflation(
        cmp.sameSet && cmp.copayDiffCents === 0
          ? `Score inflation test: ${team.name} scored everything 10 times higher. With "Normalize team points" on, the funded epics are the same and co-pays changed by $0.00. Inflating scores buys nothing. Use Undo to go back.`
          : `Score inflation test: the outcome changed by ${formatCentsExact(cmp.copayDiffCents)}. This should not happen with normalized points; please report it.`,
      );
    } else {
      setInflation(
        `Score inflation test with "Normalize team points" OFF: ${cmp.sameSet ? 'the same epics are funded' : 'the funded epics changed'}, and co-pays moved by ${formatCentsExact(cmp.copayDiffCents)}. Turn normalization on to make inflation pointless. Use Undo to go back.`,
      );
    }
  }

  const canOfficial = projectKey !== null && origin === 'project-cutline';
  const projectBallots = project && project.projectKey === projectKey ? project.ballots : [];

  return (
    <div className="stack">
      <div className="panel">
        <div className="eyebrow">Teams</div>
        <div className="row" role="tablist" aria-label="Choose a team">
          {round.departments.map((d, i) => (
            <button key={d.id} role="tab" aria-selected={d.id === team.id} onClick={() => setTeamId(d.id)} className="teamtab">
              <span className={`swatch ${teamClass(i)}`} aria-hidden="true" /> {d.name}
            </button>
          ))}
        </div>
        <p className="soft teamline">
          <strong>{team.name}</strong> has a fair share of <span className="money">{fmt(team.budgetShareCents)}</span> and gave {fmtPoints(totalPoints)} priority points in total.
          {round.normalizeBallots ? ' Points are scaled so every team has the same total say.' : ' Points are used as entered (normalization is off).'}
        </p>
      </div>

      <div className="grid2">
        <div className="panel">
          <h2>Try on my working copy</h2>
          <p className="faint">Changes nothing for anyone else and nothing in Jira. Undo is always one click away.</p>
          <table>
            <thead>
              <tr>
                <th>Epic</th>
                <th className="num">{team.name} points</th>
              </tr>
            </thead>
            <tbody>
              {round.initiatives.map((x) => (
                <tr key={x.id}>
                  <td>
                    <span className="epic-key">{x.issueKey}</span> {x.title}
                    {result.fundedIds.includes(x.id) ? <span className="pill funded">Funded</span> : null}
                  </td>
                  <td className="num">
                    <input
                      className="points"
                      type="number"
                      min={0}
                      aria-label={`${team.name} points for ${x.issueKey}`}
                      value={draft[x.id] ?? '0'}
                      onChange={(e) => setDraft({ ...draft, [x.id]: e.target.value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <button className="primary" disabled={busy || !changed} onClick={() => onUpdate({ departmentPoints: { [team.id]: draftPoints } }, `${team.name}'s points were updated on your copy.`)}>
              Try {team.name} points on my copy
            </button>
            <button disabled={busy || totalPoints === 0} onClick={testInflation}>
              Test 10x score inflation
            </button>
          </div>
          {inflation ? <div className="banner good">{inflation}</div> : null}
        </div>

        <div className="stack">
          <div className="panel">
            <h2>Submit official team ballot for project</h2>
            {canOfficial ? (
              <>
                <p className="soft">
                  Submits the {team.name} points typed in the table as your signed-in ballot on the shared {projectKey} cutline. You do not need to save them first. For each team, the most recent ballot counts.
                </p>
                <button className="primary" disabled={busy} onClick={() => onBallot(projectKey!, team.id, draftPoints)}>
                  Submit {team.name} ballot to {projectKey}
                </button>
              </>
            ) : (
              <p className="soft">
                To vote officially, open the saved project cutline first (Source: "Load saved project cutline"). Then pick your team here and submit its points.
              </p>
            )}
            {projectBallots.length > 0 ? (
              <>
                <h3>Recorded ballots</h3>
                <table>
                  <tbody>
                    {projectBallots.map((b) => (
                      <tr key={`${b.departmentId}-${b.updatedAt}-${b.displayName}`}>
                        <td>{round.departments.find((d) => d.id === b.departmentId)?.name ?? b.departmentId}</td>
                        <td>
                          {b.displayName}
                          {b.mine ? ' (you)' : ''}
                        </td>
                        <td className="faint">{b.updatedAt.replace('T', ' ').slice(0, 16)} UTC</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : null}
          </div>

          <div className="panel">
            <h2>Costs and fair shares</h2>
            <details>
              <summary>Edit team fair shares</summary>
              <table>
                <tbody>
                  {round.departments.map((d) => (
                    <tr key={d.id}>
                      <td>{d.name}</td>
                      <td className="num">
                        <input type="number" min={0} aria-label={`${d.name} fair share in dollars`} value={shares[d.id] ?? ''} onChange={(e) => setShares({ ...shares, [d.id]: e.target.value })} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                disabled={busy}
                onClick={() =>
                  onUpdate({ departmentShareDollars: Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, Number(v)])) }, 'Team fair shares were updated; the total budget is their sum.')
                }
              >
                Save fair shares
              </button>
            </details>
            <details>
              <summary>Edit epic costs</summary>
              <table>
                <tbody>
                  {round.initiatives.map((x) => (
                    <tr key={x.id}>
                      <td>
                        <span className="epic-key">{x.issueKey}</span> {x.title}
                      </td>
                      <td className="num">
                        <input type="number" min={0} aria-label={`${x.issueKey} cost in dollars`} value={costs[x.id] ?? ''} onChange={(e) => setCosts({ ...costs, [x.id]: e.target.value })} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                disabled={busy}
                onClick={() =>
                  onUpdate(
                    {
                      initiativeCostDollars: Object.fromEntries(
                        Object.entries(costs)
                          .filter(([k, v]) => Math.round(Number(v) * 100) !== round.initiatives.find((x) => x.id === k)?.costCents)
                          .map(([k, v]) => [k, Number(v)]),
                      ),
                    },
                    'Epic costs were updated on your copy.',
                  )
                }
              >
                Save costs
              </button>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}
