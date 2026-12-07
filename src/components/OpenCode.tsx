import { useEffect, useMemo, useState } from 'react';
import { createSession, db, dumpDb, putNode } from '../db';
import { cloneRepo, repoRefs, sessionFolder, type RepoRefs } from '../folder';
import { fuzzyScore } from '../text';

/** A GitHub address copied while looking at a branch names the branch itself: …/owner/name/tree/branch. */
const split = (typed: string) => {
  const [, plain, branch] = typed.trim().match(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\/tree\/(.+?)\/?$/) ?? [];
  return { address: plain ?? typed.trim(), branch: branch ?? '' };
};
const SHOWN = 8;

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
  // The repository's own branches and tags, asked for once its address has been typed, to suggest from.
  const [refs, setRefs] = useState<RepoRefs | null>(null);
  const [refsNote, setRefsNote] = useState('');
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(-1);
  const { address: typedAddress } = split(url);
  useEffect(() => {
    setRefs(null);
    setRefsNote('');
    if (!/^(https?:\/\/|git@|ssh:\/\/)\S+[/:]\S+/.test(typedAddress)) return;
    let live = true;
    // Not on every letter: once the typing has paused.
    const timer = window.setTimeout(() => {
      setRefsNote('Reading the branches…');
      repoRefs(typedAddress).then(
        (found) => live && (setRefs(found), setRefsNote('')),
        () => live && setRefsNote('The branches could not be read from that address; a name can still be typed.'),
      );
    }, 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typedAddress]);
  const suggestions = useMemo(() => {
    if (!refs) return [];
    const all = [
      ...refs.branches.map((name) => ({ name, kind: name === refs.default ? 'default branch' : 'branch' })).sort((a, b) => Number(b.name === refs.default) - Number(a.name === refs.default)),
      ...refs.tags.map((name) => ({ name, kind: 'tag' })),
    ];
    const typed = branch.trim();
    if (!typed) return all;
    // Best match first; among equals, the order above: default branch, branches, newest tags.
    return all
      .map((ref, at) => ({ ref, at, score: fuzzyScore(ref.name, typed) + (ref.name.toLowerCase().startsWith(typed.toLowerCase()) ? 5 : 0) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.at - b.at)
      .map((x) => x.ref);
  }, [refs, branch]);
  const shown = suggestions.slice(0, SHOWN);
  const listed = open && shown.length > 0 && !(shown.length === 1 && shown[0].name === branch.trim());
  const pick = (name: string) => {
    setBranch(name);
    setOpen(false);
    setChoice(-1);
  };

  const clone = async () => {
    const { address, branch: inAddress } = split(url);
    const wanted = branch.trim() || inAddress;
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
            <label htmlFor="code-branch" style={{ display: 'block', marginTop: 10 }}><strong>Branch or tag</strong> (optional)</label>
            <div className="field-row">
              <input
                id="code-branch"
                value={branch}
                placeholder={refs?.default ? `${refs.default} (the default)` : "The repository's default branch"}
                spellCheck={false}
                autoComplete="off"
                role="combobox"
                aria-expanded={listed}
                aria-controls="code-branch-list"
                aria-autocomplete="list"
                onFocus={() => setOpen(true)}
                onBlur={() => setOpen(false)}
                onChange={(e) => {
                  setBranch(e.target.value);
                  setOpen(true);
                  setChoice(-1);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    setOpen(true);
                    if (shown.length) setChoice((c) => (c + (e.key === 'ArrowDown' ? 1 : -1) + shown.length + (c < 0 && e.key === 'ArrowUp' ? 1 : 0)) % shown.length);
                  } else if (e.key === 'Enter' && listed && choice >= 0) {
                    // Enter on a suggestion takes it; Enter again clones.
                    e.preventDefault();
                    pick(shown[choice].name);
                  } else if (e.key === 'Escape' && listed) {
                    e.stopPropagation();
                    setOpen(false);
                  }
                }}
              />
              <button className="btn primary" type="submit" disabled={busy}>Clone</button>
            </div>
            {listed && (
              <div className="ref-list" id="code-branch-list" role="listbox">
                {shown.map((ref, i) => (
                  <button
                    type="button"
                    key={`${ref.kind}:${ref.name}`}
                    role="option"
                    aria-selected={i === choice}
                    className={i === choice ? 'ref-item chosen' : 'ref-item'}
                    // Pressed, not clicked: the field must not lose its place first and close the list.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(ref.name);
                    }}
                  >
                    <strong>{ref.name}</strong>
                    <span>{ref.kind}</span>
                  </button>
                ))}
                {suggestions.length > SHOWN && <p className="ref-more">{suggestions.length - SHOWN} more: type to narrow them down</p>}
              </div>
            )}
            {refsNote && <p className="hint">{refsNote}</p>}
          </form>
        </div>
        <div className="status" role="status">{status}</div>
      </div>
    </div>
  );
}
