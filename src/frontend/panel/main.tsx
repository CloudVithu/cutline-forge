import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { call } from '../shared/call';
import '../shared/styles.css';
import { replyText, type ActionReply } from '../shared/types';

function Panel() {
  const [reply, setReply] = useState<ActionReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call<ActionReply>('explainIssue')
      .then(setReply)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  if (error) return <p className="error">{error}</p>;
  if (!reply) return <p className="muted">Checking this epic against the active Cutline plan...</p>;
  return (
    <div>
      <p className="summary">{replyText(reply)}</p>
      {reply.ok && reply.snapshotCode && /^[0-9a-f]{64}$/.test(reply.snapshotCode) ? (
        <p className="muted">
          Plan snapshot: <span className="code">{reply.snapshotCode}</span>
        </p>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Panel />
  </StrictMode>,
);
