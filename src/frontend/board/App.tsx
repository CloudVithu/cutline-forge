import { useCallback, useEffect, useState } from 'react';
import { formatCents, formatCentsExact } from '../../engine/money';
import type { CutlineAllocationResult, PlanningRound } from '../../types/cutline';
import { call } from '../shared/call';
import { replyText, type ActionReply, type BoardState } from '../shared/types';

const SHOCKS = [-25, -15, -10, 10, 25];

function teamName(round: PlanningRound, id: string): string {
  return round.departments.find((d) => d.id === id)?.name ?? id;
}

function whoPays(round: PlanningRound, copay: Record<string, number>): string {
  return Object.entries(copay)
    .filter(([, v]) => v > 0)
    .map(([d, v]) => `${teamName(round, d)} ${formatCentsExact(v)}`)
    .join(', ');
}

function EpicTable({ round, result }: { round: PlanningRound; result: CutlineAllocationResult }) {
  const byId = new Map(result.funded.map((f) => [f.initiativeId, f] as const));
  const ordered = [
    ...result.funded.map((f) => round.initiatives.find((x) => x.id === f.initiativeId)!),
    ...round.initiatives.filter((x) => !byId.has(x.id)),
  ];
  return (
    <table>
      <thead>
        <tr>
          <th>Epic</th>
          <th className="num">Cost</th>
          <th>Status</th>
          <th>Who pays</th>
        </tr>
      </thead>
      <tbody>
        {ordered.map((x, i) => {
          const f = byId.get(x.id);
          const lastFunded = i === result.funded.length - 1;
          return (
            <tr key={x.id} className={lastFunded ? 'cutline' : undefined}>
              <td>
                <strong>{x.issueKey}</strong> {x.title}
              </td>
              <td className="num">{formatCents(x.costCents)}</td>
              <td>
                {f ? <span className="pill funded">Funded</span> : <span className="pill deferred">Below the cutline</span>}{' '}
                {f && f.pulledInAsBlockerFor.length > 0 ? (
                  <span className="pill blocker">Required by {f.pulledInAsBlockerFor.join(', ')}</span>
                ) : null}
              </td>
              <td>{f ? whoPays(round, f.copayCentsByDept) : ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function App() {
  const [board, setBoard] = useState<BoardState | null>(null);
  const [presetId, setPresetId] = useState('q3-gtm-ops');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shock, setShock] = useState<ActionReply | null>(null);

  useEffect(() => {
    call<BoardState>('getBoard')
      .then((b) => {
        setBoard(b);
        if (b.active?.presetId) setPresetId(b.active.presetId);
      })
      .catch((e: unknown) => setError(String(e)));
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    setShock(null);
    try {
      const r = await call<{ response: ActionReply; board: BoardState }>('loadPreset', { presetId });
      if (!r.response.ok) setError(replyText(r.response));
      setBoard(r.board);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [presetId]);

  const simulate = useCallback(async (pct: number) => {
    setBusy(true);
    try {
      setShock(await call<ActionReply>('simulate', { budgetChangePercent: pct }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const active = board?.active ?? null;
  const result = active && active.result.ok ? active.result : null;

  return (
    <div className="page">
      <h1>Cutline budget planner</h1>
      <p className="lede">
        Every team gets a fair share of the budget. Epics are funded in the order the teams who want them can best afford
        them, shared costs are split to the cent, and required blockers are always funded first.
      </p>
      <div className="toolbar">
        <select value={presetId} onChange={(e) => setPresetId(e.target.value)} aria-label="Example plan">
          {(board?.presets ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button className="primary" onClick={load} disabled={busy || !board}>
          {active ? 'Load this example' : 'Load example plan'}
        </button>
        <span className="muted">Examples use made-up numbers.</span>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {!board ? <p className="muted">Loading...</p> : null}
      {board && !active ? <p>No plan is active yet. Pick an example and load it to see the cutline.</p> : null}
      {active && !active.result.ok ? <p className="error">{active.result.message}</p> : null}
      {active && result ? (
        <>
          <p className="headline">
            {result.fundedIds.length} of {active.round.initiatives.length} epics funded, {formatCents(result.totalSpentCents)} of{' '}
            {formatCents(result.totalBudgetCents)} used.
          </p>
          <p className="muted">{board?.presets.find((p) => p.id === active.presetId)?.summary}</p>
          <h2>Epics</h2>
          <EpicTable round={active.round} result={result} />
          <div className="grid">
            <div className="card">
              <h2>Team spending</h2>
              <table>
                <thead>
                  <tr>
                    <th>Team</th>
                    <th className="num">Fair share</th>
                    <th className="num">Spent</th>
                  </tr>
                </thead>
                <tbody>
                  {active.round.departments.map((d) => (
                    <tr key={d.id}>
                      <td>{d.name}</td>
                      <td className="num">{formatCents(d.budgetShareCents)}</td>
                      <td className="num">{formatCentsExact(result.spentCentsByDept[d.id] ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">
                Spending can pass a team's fair share when leftover budget is shared out at the end (endowment multiplier{' '}
                {result.endowmentMultiplier}).
              </p>
            </div>
            {active.naive ? (
              <div className="card">
                <h2>Compared with naive voting</h2>
                <p>
                  Naive points-per-dollar ranking funds {active.naive.naiveFundedIds.length} epics for{' '}
                  {formatCents(active.naive.naiveSpentCents)}.
                </p>
                <ul>
                  {active.naive.starvedDepartmentIds.length > 0 ? (
                    <li className="problem">
                      Gets nothing it asked for: {active.naive.starvedDepartmentIds.map((d) => teamName(active.round, d)).join(', ')}
                    </li>
                  ) : null}
                  {active.naive.evenSplitVetoedIds.map((id) => (
                    <li key={id} className="problem">
                      {id} killed: an even split costs one team more than it gains
                    </li>
                  ))}
                  {active.naive.unfundedBlockerViolations.map((v) => (
                    <li key={v.initiativeId} className="problem">
                      {v.initiativeId} funded without its blocker {v.missingBlockerIds.join(', ')}
                    </li>
                  ))}
                  {active.naive.capacityOverruns.map((o) => (
                    <li key={o.poolId} className="problem">
                      {o.poolName} overbooked: {o.usedUnits} of {o.maxUnits}
                    </li>
                  ))}
                </ul>
                {active.audit ? (
                  <p className={active.audit.ejrPlusSatisfied ? 'ok' : 'problem'}>
                    {active.audit.ejrPlusSatisfied
                      ? 'Cutline fairness check passed: no group of teams could have paid for an epic they all wanted and got less.'
                      : `Cutline fairness check found ${active.audit.ejrViolations.length} under-served group(s).`}{' '}
                    <span className="muted">(EJR+ style check over every group of teams)</span>
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="card">
              <h2>What if the budget changes?</h2>
              <div className="toolbar">
                {SHOCKS.map((p) => (
                  <button key={p} onClick={() => simulate(p)} disabled={busy}>
                    {p > 0 ? `+${p}` : p}%
                  </button>
                ))}
              </div>
              {shock ? <p className="summary">{replyText(shock)}</p> : <p className="muted">Simulations change nothing in Jira or Confluence.</p>}
            </div>
          </div>
          <p className="muted">
            Snapshot code: <span className="code">{result.snapshotCode ?? 'No snapshot code exists for this plan.'}</span>
          </p>
        </>
      ) : null}
    </div>
  );
}
