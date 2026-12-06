import { useEffect, useState } from 'react';
import { formatCentsExact } from '../../engine/money';
import type { CutlineAllocationResult, EpicCounterfactual, FairnessAuditResult, PlanningRound } from '../../types/cutline';
import type { BootstrapState } from '../shared/types';
import { teamClass } from '../shared/teams';
import { api } from './api';
import { Confirm } from './Dialog';
import { fmt, headline, teamName } from './derive';

interface Props {
  round: PlanningRound;
  result: CutlineAllocationResult;
  audit: FairnessAuditResult | null;
  counterfactuals: EpicCounterfactual[];
  projectKey: string | null;
  boot: BootstrapState | null;
  busy: boolean;
  run: (label: string, fn: () => Promise<{ ok: boolean; message?: string; code?: string }>, success: (r: never) => string) => Promise<void>;
  onDeleted: () => void;
}

function ratioText(r: string): string {
  const [n, d] = r.split('/');
  return d === '1' ? n! : `${n} / ${d}`;
}

function multiplierText(r: string): string {
  const [n, d] = r.split('/').map(Number);
  return String(Math.round((n! / d!) * 100) / 100);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

type Pending = 'save' | 'clear' | 'sync' | 'publish' | 'delete' | null;

export function MathTab({ round, result, audit, counterfactuals, projectKey, boot, busy, run, onDeleted }: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [targetProject, setTargetProject] = useState(projectKey ?? boot?.project?.projectKey ?? '');
  const [projects, setProjects] = useState<{ key: string; name: string }[] | null>(null);
  const [spaces, setSpaces] = useState<{ id: string; key: string; name: string }[] | null>(null);
  const [spaceWarning, setSpaceWarning] = useState<string | null>(null);
  const [spaceId, setSpaceId] = useState('');
  const [pageTitle, setPageTitle] = useState(`Cutline decision: ${round.title}`);
  const [existingPageId, setExistingPageId] = useState('');
  // A new plan gets a fresh default page title.
  useEffect(() => {
    setPageTitle(`Cutline decision: ${round.title}`);
  }, [round.title]);

  const isPreset = round.source === 'preset';
  const summaryJson = JSON.stringify(
    {
      plan: round.title,
      headline: headline(round, result),
      snapshotCode: result.snapshotCode,
      funded: result.funded.map((f) => ({ issueKey: f.issueKey, title: f.title, costCents: f.costCents, copayCentsByTeam: f.copayCentsByDept, requiredBy: f.pulledInAsBlockerFor })),
      belowTheCutline: counterfactuals.map((c) => ({ issueKey: c.issueKey, status: c.status, requiredTrimCents: c.requiredTrimCents, reason: c.limitingReason })),
      teamSpendingCents: result.spentCentsByDept,
    },
    null,
    2,
  );

  async function loadProjects() {
    if (projects) return;
    const r = await api.listProjects();
    setProjects(r.ok ? (r.projects ?? []) : []);
  }
  async function loadSpaces() {
    const r = await api.listSpaces();
    setSpaces(r.spaces ?? []);
    setSpaceWarning(r.available === false ? (r.warning ?? 'Confluence is not available on this site.') : null);
    if (r.spaces && r.spaces[0] && !spaceId) setSpaceId(r.spaces[0].id);
  }

  function download() {
    const blob = new Blob([summaryJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cutline-${result.snapshotCode?.slice(0, 12) ?? 'plan'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const shared = result.funded.filter((f) => audit?.shapleyByInitiative[f.initiativeId]);
  const projectChoice = (
    <label className="field">
      <span>Jira space (project)</span>
      <div className="row">
        <input type="text" value={targetProject} onChange={(e) => setTargetProject(e.target.value.toUpperCase())} placeholder="e.g. OPS" aria-label="Jira project key" />
        <select aria-label="Pick a project" onFocus={loadProjects} value="" onChange={(e) => e.target.value && setTargetProject(e.target.value)}>
          <option value="">Pick from list...</option>
          {(projects ?? []).map((p) => (
            <option key={p.key} value={p.key}>
              {p.key} - {p.name}
            </option>
          ))}
        </select>
      </div>
    </label>
  );

  return (
    <div className="stack">
      <div className="grid2">
        <div className="panel">
          <h2>Team spending ledger</h2>
          <table>
            <thead>
              <tr>
                <th>Team</th>
                <th className="num">Fair share</th>
                <th className="num">Spent</th>
                <th className="num">Epics co-funded</th>
              </tr>
            </thead>
            <tbody>
              {round.departments.map((d, i) => (
                <tr key={d.id}>
                  <td>
                    <span className={`swatch ${teamClass(i)}`} aria-hidden="true" /> {d.name}
                  </td>
                  <td className="num money">{fmt(d.budgetShareCents)}</td>
                  <td className="num money">{formatCentsExact(result.spentCentsByDept[d.id] ?? 0)}</td>
                  <td className="num">{result.funded.filter((f) => (f.copayCentsByDept[d.id] ?? 0) > 0).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="faint">
            {result.endowmentMultiplier === '1/1'
              ? 'No leftover-budget pass was needed: every team spent within its fair share.'
              : `Leftover budget was shared out by re-running the method with every share scaled by ${multiplierText(result.endowmentMultiplier)} (the endowment multiplier, exactly ${ratioText(result.endowmentMultiplier)}), keeping everything already funded. That is why a team can spend a little more than its fair share; the real total budget is never exceeded.`}
          </p>
        </div>

        <div className="panel">
          <h2>Plan snapshot code</h2>
          <p className="soft">This code changes if any input, funded epic or cent of the split changes. Quote it when you approve the plan.</p>
          <div className="code">{result.snapshotCode ?? 'No snapshot code exists for this plan.'}</div>
          <div className="row">
            <button disabled={!result.snapshotCode} onClick={async () => setCopied((await copyText(result.snapshotCode!)) ? 'Snapshot code copied.' : 'Copy failed; select the code and copy it.')}>
              Copy code
            </button>
            <button onClick={download}>Download JSON summary</button>
            <button onClick={async () => setCopied((await copyText(summaryJson)) ? 'JSON summary copied.' : 'Copy failed.')}>Copy JSON</button>
            {copied ? <span className="faint">{copied}</span> : null}
          </div>
        </div>
      </div>

      <div className="panel">
        <h2>Fairness and math audit</h2>
        {audit ? (
          <>
            <p className={audit.ejrPlusSatisfied ? 'mark-good' : 'mark-bad'}>
              {audit.ejrPlusSatisfied
                ? 'Fairness check passed: no group of teams could have paid for an epic they all wanted from their combined fair share and got less.'
                : `Fairness check flagged ${audit.ejrViolations.length} group(s) of teams that got less than their fair share could buy.`}
            </p>
            <p className="faint">
              EJR+ style coalition check (up to one epic), {audit.coalitionChecks.toLocaleString('en-US')} coalition and bundle combinations checked exhaustively.
            </p>
            {audit.ejrViolations.length > 0 ? (
              <table>
                <tbody>
                  {audit.ejrViolations.map((v) => (
                    <tr key={v.initiativeId}>
                      <td>{v.coalitionDeptIds.map((d) => teamName(round, d)).join(' + ')}</td>
                      <td>
                        could fund {v.bundleIds.join(', ')} ({fmt(v.bundleCostCents)}) from {fmt(v.coalitionBudgetCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <h3>No-veto check (teams with benefit estimates)</h3>
            {audit.noVetoChecks.length === 0 ? (
              <p className="faint">No funded epic has benefit estimates.</p>
            ) : (
              <table>
                <tbody>
                  {audit.noVetoChecks.map((c) => (
                    <tr key={c.initiativeId}>
                      <td className="epic-key">{c.initiativeId}</td>
                      <td>
                        {!c.applicable ? (
                          <span className="pill neutral">Not applicable: estimated benefits are below the cost</span>
                        ) : c.satisfied ? (
                          <span className="pill funded">No team pays more than its estimated benefit</span>
                        ) : (
                          <span className="pill bad">Over benefit: {c.overBenefitDeptIds.map((d) => teamName(round, d)).join(', ')}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h3>Equal Shares vs. Shapley co-pays on shared epics</h3>
            <p className="faint">Cutline charges by Equal Shares (in line with each team's priority). Shapley values split by each team's estimated benefit, shown for comparison only.</p>
            {shared.length === 0 ? (
              <p className="faint">No funded epic is shared by two or more teams.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Epic</th>
                    <th>Team</th>
                    <th className="num">Equal Shares (charged)</th>
                    <th className="num">Shapley (comparison)</th>
                  </tr>
                </thead>
                <tbody>
                  {shared.flatMap((f) => {
                    const s = audit.shapleyByInitiative[f.initiativeId]!;
                    const teams = round.departments.filter((d) => (f.copayCentsByDept[d.id] ?? 0) > 0 || (s.roundedShareCentsByDept[d.id] ?? 0) > 0);
                    return teams.map((d, i) => (
                      <tr key={`${f.initiativeId}-${d.id}`}>
                        <td>{i === 0 ? <span className="epic-key">{f.issueKey}</span> : ''}</td>
                        <td>{d.name}</td>
                        <td className="num money">{formatCentsExact(f.copayCentsByDept[d.id] ?? 0)}</td>
                        <td className="num money">{formatCentsExact(s.roundedShareCentsByDept[d.id] ?? 0)}</td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            )}
          </>
        ) : (
          <p className="faint">No audit for this plan.</p>
        )}
        <details>
          <summary>Step-by-step selection trace (Method of Equal Shares)</summary>
          <p className="faint">
            Each step funds the bundle the supporting teams can afford at the lowest price per point of priority (rho). Exact amounts are fractions of a cent, rounded to whole cents with largest-remainder rounding.
          </p>
          <table>
            <thead>
              <tr>
                <th className="num">Step</th>
                <th>Epic</th>
                <th>Bundle</th>
                <th>Price per point (rho, cents)</th>
                <th>Exact shares (cents)</th>
              </tr>
            </thead>
            <tbody>
              {result.funded.map((f) => (
                <tr key={f.initiativeId}>
                  <td className="num">{f.selectionStep}</td>
                  <td className="epic-key">{f.issueKey}</td>
                  <td className="code">{f.bundleKey}</td>
                  <td className="code">{ratioText(f.effectiveRho)}</td>
                  <td className="code">
                    {Object.entries(f.exactShareCentsByDept)
                      .filter(([, v]) => v !== '0/1')
                      .map(([d, v]) => `${d}: ${ratioText(v)}`)
                      .join('; ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>

      <div className="grid2">
        <div className="panel">
          <h2>Share the decision</h2>
          <p className="soft">These change Jira or Confluence, so each asks you to confirm first. Your own Jira and Confluence permissions apply.</p>
          {projectChoice}
          <div className="row">
            <button disabled={busy || !targetProject} onClick={() => setPending('save')}>
              Save as shared project cutline
            </button>
            <button className="danger" disabled={busy || !targetProject} onClick={() => setPending('clear')}>
              Clear shared project cutline
            </button>
          </div>
          <p className="faint">Saving or clearing needs project admin or Jira admin rights.</p>
          <div className="row">
            <button disabled={busy || isPreset} onClick={() => setPending('sync')}>
              Sync labels and comments to Jira
            </button>
          </div>
          {isPreset ? (
            <p className="faint">Built-in examples are not real Jira work items. Create sample epics in Jira or scan a live project first, then sync.</p>
          ) : (
            <p className="faint">Adds cutline-funded or cutline-deferred and a comment with the cost split or trim target to each work item in this plan.</p>
          )}
          <div className="row">
            <button
              disabled={busy}
              onClick={async () => {
                await loadSpaces();
                setPending('publish');
              }}
            >
              Publish decision page to Confluence
            </button>
          </div>
        </div>

        <div className="panel">
          <h2>Privacy</h2>
          <p className="soft">
            Your working copy and undo copy are stored only for you. Delete them, and remove your name from any project ballots, at any time. Shared project cutlines are kept.
          </p>
          <button className="danger" disabled={busy} onClick={() => setPending('delete')}>
            Delete my working data
          </button>
        </div>
      </div>

      {pending === 'save' ? (
        <Confirm
          title={`Save as the shared ${targetProject} cutline?`}
          confirmLabel="Save shared cutline"
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            setPending(null);
            await run('Saving the shared cutline', () => api.saveProject(targetProject), () => `Saved as the shared ${targetProject} cutline. Teams can now load it and vote.`);
          }}
        >
          Everyone who can see {targetProject} will see this plan in Cutline and can submit team ballots on it. It replaces any earlier shared cutline. Nothing changes in Jira.
        </Confirm>
      ) : null}
      {pending === 'clear' ? (
        <Confirm
          title={`Clear the shared ${targetProject} cutline?`}
          confirmLabel="Clear cutline and ballots"
          danger
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            setPending(null);
            await run('Clearing the shared cutline', () => api.clearProject(targetProject), () => `Cleared the shared ${targetProject} cutline and its ballots.`);
          }}
        >
          This deletes the saved plan and every team ballot for {targetProject}. Nothing changes in Jira.
        </Confirm>
      ) : null}
      {pending === 'sync' ? (
        <Confirm
          title="Sync this plan to Jira?"
          confirmLabel={`Update ${round.initiatives.length} work items`}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            setPending(null);
            await run('Syncing to Jira', () => api.sync(), (r: { message?: string }) => r.message ?? 'Synced to Jira.');
          }}
        >
          Each of the {round.initiatives.length} work items gets the label cutline-funded or cutline-deferred and one comment with its cost split or trim target, plus the snapshot code.
        </Confirm>
      ) : null}
      {pending === 'publish' ? (
        <Confirm
          title="Publish the decision to Confluence?"
          confirmLabel={existingPageId ? 'Update page' : 'Create page'}
          busy={busy || !spaceId}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            setPending(null);
            await run(
              'Publishing to Confluence',
              () => api.publish({ spaceId, title: pageTitle, existingPageId: existingPageId.trim() || undefined }),
              (r: { message?: string }) => r.message ?? 'Published.',
            );
          }}
        >
          {spaceWarning ? <div className="banner warn">{spaceWarning}</div> : null}
          <label className="field">
            <span>Space</span>
            <select value={spaceId} onChange={(e) => setSpaceId(e.target.value)} disabled={!spaces || spaces.length === 0}>
              {(spaces ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.key})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Page title</span>
            <input type="text" value={pageTitle} onChange={(e) => setPageTitle(e.target.value)} />
          </label>
          <label className="field">
            <span>Update an existing page instead (page id, optional)</span>
            <input type="text" value={existingPageId} onChange={(e) => setExistingPageId(e.target.value)} placeholder="e.g. 98765" />
          </label>
          The page shows the funded epics with their cost split, the team ledger, and trim targets for epics below the cutline.
        </Confirm>
      ) : null}
      {pending === 'delete' ? (
        <Confirm
          title="Delete your working data?"
          confirmLabel="Delete my data"
          danger
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={async () => {
            setPending(null);
            await run('Deleting your data', () => api.deleteMine(), (r: { message?: string }) => r.message ?? 'Deleted.');
            onDeleted();
          }}
        >
          This deletes your working copy and undo copy and removes your name and points from project ballots. It cannot be undone.
        </Confirm>
      ) : null}
    </div>
  );
}
