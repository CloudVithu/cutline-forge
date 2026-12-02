import { view } from '@forge/bridge';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { formatCentsExact } from '../../engine/money';
import { call } from '../shared/call';
import '../shared/styles.css';
import { CoPayBar, type Share } from '../shared/teams';
import { replyText, type ActionReply } from '../shared/types';

void view.theme.enable().catch(() => undefined);

interface PanelDetails {
  plan?: string;
  issueKey?: string;
  title?: string;
  costCents?: number;
  funded?: boolean;
  selectionStep?: number | null;
  fundedCount?: number;
  totalInitiatives?: number;
  pulledInAsBlockerFor?: string[];
  copayByTeam?: { departmentId: string; team: string; cents: number; formatted: string }[];
  teamIndexById?: Record<string, number>;
  status?: string;
  limitingReason?: string;
  maxFundableCostCents?: number | null;
  requiredTrimCents?: number | null;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function Panel() {
  const [reply, setReply] = useState<ActionReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    call<ActionReply>('getEpicFundingPanel')
      .then(setReply)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  if (error) return <p className="banner bad">Cutline could not check this work item: {error}</p>;
  if (!reply) return <p className="faint">Checking this work item against Cutline plans...</p>;

  const d = (reply.details ?? {}) as PanelDetails;
  if (!reply.ok || d.issueKey === undefined) {
    return (
      <div className="panelview">
        <span className="pill neutral">Not in an active Cutline plan</span>
        <p className="soft">{replyText(reply)}</p>
        <p className="faint">To include it, open Cutline budget planner from the Apps menu and scan this project, or create sample epics there.</p>
      </div>
    );
  }

  const snapshot = reply.snapshotCode && /^[0-9a-f]{64}$/.test(reply.snapshotCode) ? reply.snapshotCode : null;
  const shares: Share[] = (d.copayByTeam ?? []).map((c) => ({ departmentId: c.departmentId, team: c.team, index: d.teamIndexById?.[c.departmentId] ?? 0, cents: c.cents }));

  return (
    <div className="panelview">
      {d.funded ? (
        <span className="pill funded">
          Funded (#{d.selectionStep} of {d.fundedCount})
        </span>
      ) : (
        <span className="pill below">Below the cutline</span>
      )}
      <p className="bigline">
        {d.issueKey} costs <span className="money">{formatCentsExact(d.costCents ?? 0)}</span>
      </p>
      <p className="soft">{d.title}</p>
      <p className="faint">
        In {d.plan}: {d.fundedCount} of {d.totalInitiatives} epics funded.
      </p>

      {d.funded ? (
        <div className="card">
          <div className="eyebrow">Who pays (shared cost split)</div>
          <CoPayBar shares={shares} total={d.costCents ?? 0} />
          {(d.pulledInAsBlockerFor ?? []).length > 0 ? <p className="pill warn">Required by {d.pulledInAsBlockerFor!.join(', ')}</p> : null}
        </div>
      ) : (
        <div className="card">
          <div className="eyebrow">How to make the cutline</div>
          {d.status === 'TRIM_AVAILABLE' && d.requiredTrimCents != null && d.maxFundableCostCents != null ? (
            <>
              <p>
                <strong>
                  Trim {formatCentsExact(d.requiredTrimCents)} (to {formatCentsExact(d.maxFundableCostCents)}) to make the cut.
                </strong>
              </p>
              <p className="faint">
                Checked: funded at {formatCentsExact(d.maxFundableCostCents)}, not funded at {formatCentsExact(d.maxFundableCostCents + 100)}. This is a what-if; nothing in Jira changes.
              </p>
            </>
          ) : (
            <p>{d.limitingReason}</p>
          )}
        </div>
      )}

      {snapshot ? (
        <div className="card">
          <div className="eyebrow">Plan snapshot code</div>
          <div className="code">{snapshot}</div>
          <div className="row">
            <button onClick={async () => setCopied((await copy(snapshot)) ? 'Copied.' : 'Select the code to copy it.')}>Copy</button>
            <span className="faint">{copied}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Panel />
  </StrictMode>,
);
