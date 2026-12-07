import { useState } from 'react';
import { createSession, db, dumpDb, putNode } from '../db';
import { cloneRepo, sessionFolder } from '../folder';

interface Props {
  projectId?: string;
  onClose: () => void;
  onOpen: (sessionId: string) => void;
}

/** Starts a session on a git repository: clones it into the session's own folder and opens its code. */
export function OpenCode({ projectId, onClose, onOpen }: Props) {
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const clone = async () => {
    // A GitHub address copied while looking at a branch names the branch itself: …/owner/name/tree/branch.
    const [, plain, inAddress] = url.trim().match(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\/tree\/(.+?)\/?$/) ?? [];
    const address = plain ?? url.trim();
    const wanted = branch.trim() || inAddress || '';
    const name = address.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).pop() ?? '';
    if (!name) return setStatus('Give the address of a git repository.');
    setBusy(true);
    setStatus(wanted ? `Cloning, at ${wanted}…` : 'Cloning…');
    // The session comes first, because the code goes into its folder.
    const session = await createSession(projectId, undefined, { title: name, code: { root: '' } });
    try {
      const root = await cloneRepo(address, `${sessionFolder(session, await dumpDb())}/${name}`, wanted);
      const node = await db.nodes.get(session.rootNodeId);
      if (node) await putNode({ ...node, code: { root } });
      onOpen(session.id);
    } catch (e) {
      // Nothing was cloned: the session made for it is taken back.
      await db.sessions.delete(session.id);
      await db.nodes.delete(session.rootNodeId);
      setStatus(`The repository could not be cloned: ${e instanceof Error ? e.message : String(e)}`);
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Open code">
        <div className="dialog-head">
          <h2>Open code</h2>
          <button className="btn" disabled={busy} onClick={onClose}>Close</button>
        </div>
        <p className="hint">
          Clones a git repository into a new session's folder in the workspace and opens its files. The clone keeps its
          own history and remote. The workspace's repository does not store its files: it records the address, the
          branch and the commit, and a patch of your changes, which is enough to fetch the same code on another computer.
        </p>
        <div className="card-static">
          <label htmlFor="code-url"><strong>Repository address</strong></label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void clone();
            }}
          >
            <div className="field-row">
              <input id="code-url" value={url} placeholder="https://github.com/owner/name" spellCheck={false} autoFocus onChange={(e) => setUrl(e.target.value)} />
            </div>
            <label htmlFor="code-branch"><strong>Branch or tag</strong> (optional)</label>
            <div className="field-row">
              <input id="code-branch" value={branch} placeholder="The repository's default branch" spellCheck={false} onChange={(e) => setBranch(e.target.value)} />
              <button className="btn primary" type="submit" disabled={busy}>Clone</button>
            </div>
          </form>
        </div>
        <div className="status" role="status">{status}</div>
      </div>
    </div>
  );
}
