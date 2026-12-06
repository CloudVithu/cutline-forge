import { router } from '@forge/bridge';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CutlineAllocationResult } from '../../types/cutline';
import type { BootstrapState, EvalBundle, PlanReply } from '../shared/types';
import { api } from './api';
import { CutlineTab } from './CutlineTab';
import { Confirm, Dialog } from './Dialog';
import { MathTab } from './MathTab';
import { TeamsTab } from './TeamsTab';
import { fmt, headline, nowShowing, originLabel, SCAN_HELP } from './derive';

type PlanState = EvalBundle & { origin: string; warnings: string[]; projectKey: string | null };
type Notice = { kind: 'good' | 'warn' | 'bad'; text: string; undo?: boolean; items?: string[]; link?: string } | null;
type Tab = 'cutline' | 'teams' | 'math';

const FLAGSHIP = 'q3-gtm-ops';

export function App() {
  const [boot, setBoot] = useState<BootstrapState | null>(null);
  const [plan, setPlan] = useState<PlanState | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [tab, setTab] = useState<Tab>('cutline');
  const [dialog, setDialog] = useState<'scan' | 'import' | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  // New notices appear at the top; bring them into view (they carry the Undo button).
  useEffect(() => {
    if (notice) window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [notice]);

  const refreshBoot = useCallback(async () => {
    const b = await api.bootstrap();
    setBoot(b);
    return b;
  }, []);

  useEffect(() => {
    refreshBoot()
      .then((b) => {
        if (b.working) {
          setPlan({ ...b.working, warnings: b.working.warnings ?? [] });
          setCanUndo(b.canUndo);
        }
      })
      .catch((e: unknown) => setBootError(String(e)));
  }, [refreshBoot]);

  /** Applies a resolver answer that carries a plan. */
  const applyPlan = useCallback(
    (reply: PlanReply, origin: string | null, success: string | null, projectKey?: string | null) => {
      if (!reply.ok || !reply.round || !reply.result) {
        setNotice({ kind: 'bad', text: reply.message ?? 'Cutline could not do that.' });
        return false;
      }
      setPlan((prev) => ({
        round: reply.round!,
        result: reply.result!,
        audit: reply.audit ?? null,
        naive: reply.naive ?? null,
        counterfactuals: reply.counterfactuals ?? [],
        counterfactualsComplete: reply.counterfactualsComplete ?? true,
        budgetCurve: reply.budgetCurve ?? [],
        origin: origin ?? prev?.origin ?? 'preset',
        warnings: origin === null ? (prev?.warnings ?? []) : (reply.warnings ?? reply.notes ?? []),
        projectKey: projectKey !== undefined ? projectKey : (prev?.projectKey ?? null),
      }));
      if (reply.canUndo !== undefined) setCanUndo(reply.canUndo);
      // A reply that changed Jira or Confluence offers no Undo next to its message: Undo only restores Cutline's copy.
      if (success) setNotice({ kind: 'good', text: success, undo: reply.canUndo && !reply.writesOutsideCutline });
      return true;
    },
    [],
  );

  async function withBusy<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
    setBusy(label);
    try {
      return await fn();
    } catch (e) {
      setNotice({ kind: 'bad', text: `Something went wrong: ${String(e)}` });
      return null;
    } finally {
      setBusy(null);
    }
  }

  const loadPreset = (presetId: string) =>
    withBusy('Loading the example', async () => {
      const r = await api.loadPreset(presetId);
      applyPlan(r, 'preset', null, null);
    });

  const loadProject = (projectKey: string) =>
    withBusy('Loading the saved project cutline', async () => {
      const r = await api.loadProjectCutline(projectKey);
      if (applyPlan(r, 'project-cutline', `Loaded the saved ${projectKey} cutline${r.savedBy ? ` (saved by ${r.savedBy})` : ''} into your working copy.`, projectKey)) {
        setDialog(null);
      }
    });

  const update = (params: Record<string, unknown>, success?: string) =>
    withBusy('Recalculating', async () => {
      const r = await api.update(params);
      applyPlan(r, null, success ?? 'Updated your working copy.');
      return r;
    });

  const undo = () =>
    withBusy('Undoing', async () => {
      const r = await api.undo();
      applyPlan(r, r.origin ?? null, 'Undone: your working copy is back to the previous version.', r.origin ? (r.projectKey ?? null) : undefined);
    });

  const run = async (label: string, fn: () => Promise<{ ok: boolean; message?: string; code?: string; url?: string | null }>, success: (r: never) => string) => {
    const r = await withBusy(label, fn);
    if (!r) return;
    if (r.ok) setNotice({ kind: 'good', text: success(r as never), link: r.url ?? undefined });
    else setNotice({ kind: 'bad', text: r.message ?? 'That did not work.' });
    await refreshBoot();
  };

  if (bootError) {
    return (
      <div className="page">
        <h1>Cutline budget planner</h1>
        <div className="banner bad">Cutline could not start: {bootError}</div>
      </div>
    );
  }
  if (!boot) {
    return (
      <div className="page">
        <h1>Cutline budget planner</h1>
        <p className="soft">Loading...</p>
      </div>
    );
  }

  const result = plan?.result.ok ? (plan.result as CutlineAllocationResult) : null;
  const contextProject = boot.project?.projectKey ?? null;

  return (
    <div className="page">
      <div className="masthead">
        <div>
          <h1>Cutline budget planner</h1>
          <p className="soft">Agree a fair budget cutline across teams: who gets funded, who pays what, and what it would take for the rest.</p>
        </div>
        {plan ? <span className="pill origin">{originLabel(plan.origin)}</span> : null}
      </div>

      {notice ? (
        <div className={`banner ${notice.kind}`} role="status">
          <div className="spread">
            <span>{notice.text}</span>
            <span className="row">
              {notice.link ? (
                <button onClick={() => void router.open(notice.link!)}>Open page</button>
              ) : null}
              {notice.undo && canUndo ? (
                <button onClick={undo} disabled={!!busy}>
                  Undo
                </button>
              ) : null}
              <button className="link" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            </span>
          </div>
        </div>
      ) : null}
      {busy ? (
        <div className="banner" role="status">
          {busy}...
        </div>
      ) : null}

      {!plan ? (
        <div className="panel welcome">
          <h2>Start with a plan</h2>
          {boot.project?.hasRound ? (
            <p className="soft">
              {boot.project.projectKey} has a saved cutline{boot.project.savedBy ? `, saved by ${boot.project.savedBy}` : ''}. Load it, or try the example.
            </p>
          ) : (
            <p className="soft">See the whole idea in one click: six teams bring $1.8M of epics to a $900K planning meeting.</p>
          )}
          <div className="row">
            {boot.project?.hasRound ? (
              <button className="primary" onClick={() => loadProject(boot.project!.projectKey)} disabled={!!busy}>
                Load saved {boot.project.projectKey} cutline
              </button>
            ) : null}
            <button className={boot.project?.hasRound ? '' : 'primary'} onClick={() => loadPreset(FLAGSHIP)} disabled={!!busy || !boot.signedIn}>
              Load Q3 example ($900K)
            </button>
            <button onClick={() => setDialog('scan')} disabled={!!busy}>
              Scan Jira project
            </button>
            <button onClick={() => setDialog('import')} disabled={!!busy}>
              Import Confluence page
            </button>
          </div>
          {!boot.signedIn ? <p className="faint">Cutline could not tell who is signed in, so it cannot save a working copy.</p> : null}
        </div>
      ) : (
        <>
          <div className="controlbar">
            <SourceBar
              presets={boot.presets}
              busy={!!busy}
              canUndo={canUndo}
              projectKey={plan.projectKey ?? contextProject}
              projectHasRound={Boolean(boot.project?.hasRound)}
              onPreset={loadPreset}
              onScan={() => setDialog('scan')}
              onImport={() => setDialog('import')}
              onLoadProject={loadProject}
              onUndo={undo}
              warnings={plan.warnings}
              current={nowShowing(plan.round.title, plan.origin)}
            />
            {result ? <BudgetBar plan={plan} result={result} busy={!!busy} onUpdate={update} /> : null}
          </div>

          {!result ? (
            <div className="banner bad">{plan.result.ok ? '' : plan.result.message}</div>
          ) : (
            <>
              <div className="tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'cutline'} onClick={() => setTab('cutline')}>
                  Cutline and cost split
                </button>
                <button role="tab" aria-selected={tab === 'teams'} onClick={() => setTab('teams')}>
                  Team priorities and voting
                </button>
                <button role="tab" aria-selected={tab === 'math'} onClick={() => setTab('math')}>
                  Fair-split math, publish and privacy
                </button>
              </div>
              {tab === 'cutline' ? (
                <CutlineTab
                  round={plan.round}
                  result={result}
                  naive={plan.naive}
                  counterfactuals={plan.counterfactuals}
                  counterfactualsComplete={plan.counterfactualsComplete}
                  busy={!!busy}
                  onTry={(id, cents) =>
                    withBusy('Trying the trimmed cost', async () => {
                      const r = await api.trim(id, cents / 100);
                      applyPlan(r, null, r.message ?? 'Tried the trimmed cost on your copy.');
                    })
                  }
                  onCalculateTrims={() =>
                    withBusy('Calculating trim targets', async () => {
                      const r = await api.deferred();
                      if (r.ok && r.counterfactuals) {
                        setPlan((p) => (p ? { ...p, counterfactuals: r.counterfactuals!, counterfactualsComplete: Boolean(r.complete) } : p));
                      } else setNotice({ kind: 'bad', text: r.message ?? 'Could not calculate trim targets.' });
                    })
                  }
                />
              ) : null}
              {tab === 'teams' ? (
                <TeamsTab
                  round={plan.round}
                  result={result}
                  origin={plan.origin}
                  projectKey={plan.projectKey}
                  project={boot.project}
                  busy={!!busy}
                  onUpdate={async (params, success) => (await update(params, success)) ?? null}
                  onBallot={async (projectKey, departmentId, points) => {
                    await withBusy('Submitting the ballot', async () => {
                      const r = await api.ballot(projectKey, departmentId, points);
                      if (r.ok) applyPlan(r, 'project-cutline', `Ballot recorded for ${projectKey}. ${(r.notes ?? []).join(' ')}`.trim(), projectKey);
                      else setNotice({ kind: 'bad', text: r.message ?? 'The ballot was not recorded.' });
                    });
                    await refreshBoot();
                  }}
                />
              ) : null}
              {tab === 'math' ? (
                <MathTab
                  round={plan.round}
                  result={result}
                  audit={plan.audit}
                  counterfactuals={plan.counterfactuals}
                  projectKey={plan.projectKey ?? contextProject}
                  boot={boot}
                  busy={!!busy}
                  run={run}
                  onDeleted={() => {
                    setPlan(null);
                    setCanUndo(false);
                  }}
                />
              ) : null}
            </>
          )}
        </>
      )}

      {dialog === 'scan' ? (
        <ScanDialog
          presets={boot.presets}
          defaultProject={contextProject ?? plan?.projectKey ?? ''}
          canCreate={Boolean(boot.profile?.canCreateIssues)}
          busy={!!busy}
          onClose={() => setDialog(null)}
          onLoadProject={loadProject}
          onScan={(projectKey, dollars, jql) =>
            withBusy(`Scanning ${projectKey}`, async () => {
              const r = await api.scan(projectKey, dollars, jql);
              if (applyPlan(r, 'jira-scan', `Scanned ${projectKey}: ${r.result?.ok ? headline(r.round!, r.result as CutlineAllocationResult) : ''}`, projectKey)) setDialog(null);
            })
          }
          onSeed={(projectKey, presetId) =>
            withBusy(`Creating sample epics in ${projectKey}`, async () => {
              const r = await api.seed(projectKey, presetId);
              if (applyPlan(r, 'seeded', r.message ?? 'Created sample epics.', projectKey)) setDialog(null);
            })
          }
        />
      ) : null}
      {dialog === 'import' ? (
        <ImportDialog
          busy={!!busy}
          onClose={() => setDialog(null)}
          onImport={(ref) =>
            withBusy('Importing the Confluence page', async () => {
              const r = await api.importPage(ref);
              if (applyPlan(r, 'confluence-import', `Imported "${r.pageTitle ?? 'the page'}".`, null)) setDialog(null);
            })
          }
        />
      ) : null}
    </div>
  );
}

function SourceBar(props: {
  presets: BootstrapState['presets'];
  busy: boolean;
  canUndo: boolean;
  projectKey: string | null;
  projectHasRound: boolean;
  warnings: string[];
  current: string | null;
  onPreset: (id: string) => void;
  onScan: () => void;
  onImport: () => void;
  onLoadProject: (key: string) => void;
  onUndo: () => void;
}) {
  const [presetId, setPresetId] = useState(FLAGSHIP);
  return (
    <div className="panel">
      <div className="eyebrow">Plan source</div>
      {props.current ? <p>{props.current}</p> : null}
      <div className="row">
        <select value={presetId} onChange={(e) => setPresetId(e.target.value)} aria-label="Built-in example">
          {props.presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button onClick={() => props.onPreset(presetId)} disabled={props.busy}>
          Load example
        </button>
      </div>
      <p className="faint">Example: {props.presets.find((p) => p.id === presetId)?.summary}</p>
      <div className="row">
        <button onClick={props.onScan} disabled={props.busy}>
          Scan Jira project
        </button>
        <button onClick={props.onImport} disabled={props.busy}>
          Import Confluence page
        </button>
        {props.projectKey && props.projectHasRound ? (
          <button onClick={() => props.onLoadProject(props.projectKey!)} disabled={props.busy}>
            Load saved {props.projectKey} cutline
          </button>
        ) : null}
        <button onClick={props.onUndo} disabled={props.busy || !props.canUndo} title="Undo your last change to the working copy">
          Undo
        </button>
      </div>
      {props.warnings.length > 0 ? (
        <details>
          <summary>
            {props.warnings.length} note{props.warnings.length === 1 ? '' : 's'} about this plan
          </summary>
          <ul>
            {props.warnings.map((w) => (
              <li key={w} className="soft">
                {w}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function BudgetBar({
  plan,
  result,
  busy,
  onUpdate,
}: {
  plan: PlanState;
  result: CutlineAllocationResult;
  busy: boolean;
  onUpdate: (params: Record<string, unknown>, success?: string) => Promise<PlanReply | null>;
}) {
  const [pct, setPct] = useState(100);
  const [exact, setExact] = useState(String(result.totalBudgetCents / 100));
  useEffect(() => {
    setPct(100);
    setExact(String(result.totalBudgetCents / 100));
  }, [result.totalBudgetCents]);

  // Snap to the nearest precomputed budget point (50% to 130% in 4% steps).
  const point = useMemo(() => {
    if (pct === 100 || plan.budgetCurve.length === 0) return null;
    return plan.budgetCurve.reduce((best, p) => (Math.abs(p.budgetPercent - pct) < Math.abs(best.budgetPercent - pct) ? p : best));
  }, [pct, plan.budgetCurve]);
  const shown = point ?? { budgetPercent: 100, totalBudgetCents: result.totalBudgetCents, fundedIds: result.fundedIds, totalSpentCents: result.totalSpentCents, orphanedGoalIds: [] as string[] };
  const goalName = (id: string) => plan.round.initiatives.find((x) => x.goalId === id)?.goalName ?? id;

  const commit = () => {
    if (!point) return;
    void onUpdate({ totalBudgetDollars: point.totalBudgetCents / 100 }, `Budget set to ${fmt(point.totalBudgetCents)} (${Math.round(point.budgetPercent)}% of ${fmt(result.totalBudgetCents)}); team shares scaled to the cent.`);
  };

  return (
    <div className="panel">
      <div className="eyebrow">Budget envelope</div>
      <input
        className="slider"
        type="range"
        min={50}
        max={130}
        step={1}
        value={pct}
        disabled={busy || plan.budgetCurve.length === 0}
        aria-label="Budget as a percentage of today's total"
        aria-valuetext={`${Math.round(shown.budgetPercent)} percent, ${fmt(shown.totalBudgetCents)}`}
        onChange={(e) => setPct(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={(e) => {
          if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End' || e.key.startsWith('Page')) commit();
        }}
      />
      <div className="ticks" aria-hidden="true">
        <span>50%</span>
        <span>70%</span>
        <span>90%</span>
        <span>110%</span>
        <span>130%</span>
      </div>
      <div className="preview" aria-live="polite">
        <span className="stat">
          {point ? `At ${Math.round(point.budgetPercent)}%: ` : 'Today: '}
          <strong className="money">{fmt(shown.totalBudgetCents)}</strong>
        </span>
        <span className="stat">
          <strong>{shown.fundedIds.length}</strong> of {plan.round.initiatives.length} funded
        </span>
        <span className="stat">
          <strong className="money">{fmt(shown.totalSpentCents)}</strong> spent
        </span>
        {point && point.orphanedGoalIds.length > 0 ? <span className="pill bad">Goals left with nothing: {point.orphanedGoalIds.map(goalName).join(', ')}</span> : null}
      </div>
      <div className="row">
        <label className="field">
          <span>Exact budget ($)</span>
          <span className="row">
            <input type="number" min={0} value={exact} onChange={(e) => setExact(e.target.value)} aria-label="Exact total budget in dollars" />
            <button disabled={busy || Number(exact) * 100 === result.totalBudgetCents} onClick={() => onUpdate({ totalBudgetDollars: Number(exact) }, `Budget set to ${fmt(Math.round(Number(exact) * 100))}.`)}>
              Apply
            </button>
          </span>
        </label>
      </div>
      <div className="row">
        <label className="check">
          <input type="checkbox" checked={plan.round.normalizeBallots} disabled={busy} onChange={(e) => onUpdate({ normalizeBallots: e.target.checked })} />
          Normalize team points
        </label>
        <label className="check">
          <input type="checkbox" checked={plan.round.enableCompletion} disabled={busy} onChange={(e) => onUpdate({ enableCompletion: e.target.checked })} />
          Spend leftover budget
        </label>
      </div>
    </div>
  );
}

function ScanDialog(props: {
  presets: BootstrapState['presets'];
  defaultProject: string;
  canCreate: boolean;
  busy: boolean;
  onClose: () => void;
  onScan: (projectKey: string, dollars: number, jql: string) => void;
  onSeed: (projectKey: string, presetId: string) => void;
  onLoadProject: (projectKey: string) => void;
}) {
  const [projectKey, setProjectKey] = useState(props.defaultProject);
  const [projects, setProjects] = useState<{ key: string; name: string }[] | null>(null);
  const [dollars, setDollars] = useState('900000');
  const [jql, setJql] = useState('');
  const [presetId, setPresetId] = useState(FLAGSHIP);
  const [confirmSeed, setConfirmSeed] = useState(false);
  useEffect(() => {
    api.listProjects().then((r) => setProjects(r.ok ? (r.projects ?? []) : []));
  }, []);
  const count = { 'q3-gtm-ops': 16, 'annual-marketing-mix': 12, 'shared-ops-enablement': 10, 'balanced-consensus': 10 }[presetId] ?? 0;
  if (confirmSeed) {
    return (
      <Confirm
        title={`Create ${count} sample epics in ${projectKey}?`}
        confirmLabel={`Create ${count} work items`}
        busy={props.busy}
        onCancel={() => setConfirmSeed(false)}
        onConfirm={() => props.onSeed(projectKey, presetId)}
      >
        Cutline will create {count} real work items in {projectKey}, labelled cutline-sample, and link their blockers. The numbers are made up for demos. You can delete them later in Jira.
      </Confirm>
    );
  }
  return (
    <Dialog title="Scan a Jira project" onClose={props.onClose}>
      <label className="field">
        <span>Jira space (project)</span>
        <select value={projectKey} onChange={(e) => setProjectKey(e.target.value)}>
          <option value="">{projects === null ? 'Loading projects...' : 'Choose a project'}</option>
          {(projects ?? []).map((p) => (
            <option key={p.key} value={p.key}>
              {p.key} - {p.name}
            </option>
          ))}
          {projectKey && projects && !projects.some((p) => p.key === projectKey) ? <option value={projectKey}>{projectKey}</option> : null}
        </select>
      </label>
      <label className="field">
        <span>Total budget for the round ($)</span>
        <input type="number" min={1} value={dollars} onChange={(e) => setDollars(e.target.value)} />
      </label>
      <label className="field">
        <span>Extra JQL filter (optional)</span>
        <input type="text" value={jql} onChange={(e) => setJql(e.target.value)} placeholder='e.g. labels = "q3-planning"' />
      </label>
      <p className="faint">{SCAN_HELP}</p>
      <div className="row">
        <button onClick={props.onClose}>Cancel</button>
        <button disabled={props.busy || !projectKey} onClick={() => props.onLoadProject(projectKey)}>
          Load saved cutline
        </button>
        <button className="primary" disabled={props.busy || !projectKey || !(Number(dollars) > 0)} onClick={() => props.onScan(projectKey, Number(dollars), jql)}>
          Scan project
        </button>
      </div>
      <h3>No epics yet? Create sample epics in Jira</h3>
      <div className="row">
        <select value={presetId} onChange={(e) => setPresetId(e.target.value)} aria-label="Example to create">
          {props.presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button disabled={props.busy || !projectKey || !props.canCreate} onClick={() => setConfirmSeed(true)}>
          Create sample epics in Jira...
        </button>
      </div>
      {!props.canCreate ? <p className="faint">You need permission to create work items to do this.</p> : null}
    </Dialog>
  );
}

function ImportDialog(props: { busy: boolean; onClose: () => void; onImport: (ref: string) => void }) {
  const [ref, setRef] = useState('');
  return (
    <Dialog title="Import a Confluence QBR page" onClose={props.onClose}>
      <p className="soft">
        Paste a page link from this site (a /wiki/x/ short link works too) or a page id. Cutline reads a table with Key, Title and Cost columns, plus optional Team, Blocked By, one points column per team, and a Department / Budget table.
      </p>
      <label className="field">
        <span>Page link or id</span>
        <input type="text" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="https://your-site.atlassian.net/wiki/spaces/..." />
      </label>
      <div className="row">
        <button onClick={props.onClose}>Cancel</button>
        <button className="primary" disabled={props.busy || !ref.trim()} onClick={() => props.onImport(ref.trim())}>
          Import page
        </button>
      </div>
    </Dialog>
  );
}
