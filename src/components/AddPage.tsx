import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState, type ReactNode } from 'react';
import { createSession, db, putNode, putProject, putSession, uid } from '../db';
import { projectsInOrder } from '../order';
import { NO_PROJECT, closeSessionTabs, openList, openSessionTab, sendTab, showInTab, tabInUse } from '../tabs';
import { pdfUrlOf } from '../text';
import type { Session } from '../types';

type Tab = NonNullable<Awaited<ReturnType<typeof tabInUse>>>;
const NEW = '\0new';
const LAST = 'rt.lastProject';

/**
 * The small window under the toolbar button. On a page of the web it offers to read the page as a
 * session: the reader says in which project, under what title, and may write a note; nothing is
 * added before that. On a session it shows the same things to change, and the way back to the
 * page the session was made from. Anywhere, it leads to the list of projects and sessions.
 */
export function AddPage() {
  const [tab, setTab] = useState<Tab | null | undefined>();
  useEffect(() => void tabInUse().then(setTab, () => setTab(null)), []);
  const sessions = useLiveQuery(() => db.sessions.toArray(), []);
  const nodes = useLiveQuery(() => db.nodes.filter((n) => n.parentId === null).toArray(), []);
  const all = useLiveQuery(() => db.projects.toArray(), []);

  const [title, setTitle] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (tab === undefined || !sessions || !nodes || !all) return <div className="add-page"><p className="hint">Loading…</p></div>;
  const projects = projectsInOrder(all.filter((p) => !p.deleted));
  const live = sessions.filter((s) => !s.deleted);
  const list = (ask?: string) => tab && void openList(tab.windowId, ask).then(() => window.close());

  /** The project chosen in the list, made first if it is a new one. */
  const chosen = async (pick: string): Promise<string | undefined> => {
    if (pick !== NEW) return pick || undefined;
    const name = newName.trim();
    if (!name || name === NO_PROJECT) return undefined;
    const same = projects.find((p) => p.name === name);
    if (same) return same.id;
    const t = Date.now();
    const id = uid();
    await putProject({ id, name, createdAt: t, updatedAt: t });
    return id;
  };

  /** The window, laid out the same for a page to add and for a session to change. */
  const frame = (o: {
    heading: string;
    address?: string;
    name?: { value: string; set: (v: string) => void; blur?: () => void };
    note: { value: string; blur?: () => void };
    pick: string;
    onPick: (id: string) => void;
    foot: ReactNode;
    onSubmit: () => void;
  }) => {
    let icon = '';
    try {
      if (o.address) icon = `${new URL(o.address).origin}/favicon.ico`;
    } catch {
      // No address to take an icon from.
    }
    return (
      <form
        className="add-page"
        onSubmit={(e) => {
          e.preventDefault();
          o.onSubmit();
        }}
      >
        <header>
          <img alt="" src="../icon48.png" />
          <h1>{o.heading}</h1>
          <button type="button" className="icon-btn" title="Settings" aria-label="Settings" onClick={() => list('settings')}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></svg>
          </button>
        </header>
        <div className="fields">
          <div className="cover">{icon && <img alt="" src={icon} onError={(e) => (e.currentTarget.style.display = 'none')} />}</div>
          {o.name ? (
            <textarea className="title" aria-label="Title" rows={2} placeholder="Title" value={o.name.value} onChange={(e) => o.name!.set(e.target.value)} onBlur={o.name.blur} />
          ) : (
            <div className="title fixed">A PDF: named from the paper once it is read</div>
          )}
          <label htmlFor="ap-note">Note</label>
          <textarea id="ap-note" className="note" rows={3} value={o.note.value} onChange={(e) => setNote(e.target.value)} onBlur={o.note.blur} />
          <label htmlFor="ap-project">Project</label>
          <div className="stack">
            <select id="ap-project" value={o.pick} onChange={(e) => o.onPick(e.target.value)}>
              <option value="">{NO_PROJECT}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
              <option value={NEW}>New project…</option>
            </select>
            {o.pick === NEW && <input autoFocus aria-label="New project name" placeholder="New project name" value={newName} onChange={(e) => setNewName(e.target.value)} />}
          </div>
          {o.address && (
            <>
              <label htmlFor="ap-url">URL</label>
              <input id="ap-url" readOnly value={o.address} title={o.address} onFocus={(e) => e.currentTarget.select()} />
            </>
          )}
        </div>
        <footer>
          <button type="button" className="link-btn" onClick={() => list()}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M2.5 4h1M6 4h7.5M2.5 8h1M6 8h7.5M2.5 12h1M6 12h7.5" /></svg>
            Sessions
          </button>
          {o.foot}
        </footer>
      </form>
    );
  };

  // On a session: the same window, to change what was said of it, or to remove it.
  const shown = tab?.session ? live.find((s) => s.id === tab.session) : undefined;
  if (tab && shown) {
    const pick = projectId ?? (projects.some((p) => p.id === shown.projectId) ? shown.projectId! : '');
    const save = async (change: Partial<Session>) => {
      const now = await db.sessions.get(shown.id);
      if (now) await putSession({ ...now, ...change });
    };
    const rename = async () => {
      const to = title?.trim();
      if (!to || to === shown.title) return;
      // The first panel shows the session's title, so it is renamed with it.
      const root = await db.nodes.get(shown.rootNodeId);
      if (root && root.title === shown.title) await putNode({ ...root, title: to });
      await save({ title: to });
    };
    const keepNote = () => (note === null ? Promise.resolve() : save({ description: note.trim() || undefined }));
    const done = async () => {
      setBusy(true);
      await rename();
      await keepNote();
      if (pick === NEW) await save({ projectId: await chosen(NEW) });
      window.close();
    };
    return frame({
      heading: 'Edit',
      address: shown.source,
      name: { value: title ?? shown.title, set: setTitle, blur: () => void rename() },
      note: { value: note ?? shown.description ?? '', blur: () => void keepNote() },
      pick,
      onPick: (id) => {
        setProjectId(id);
        if (id !== NEW) void save({ projectId: id || undefined });
      },
      onSubmit: () => void done(),
      foot: (
        <>
          <button
            type="button"
            className="btn remove"
            title={shown.source ? 'Takes this session out of Research Tree and shows its page in this tab again' : 'Takes this session out of Research Tree and closes its tab'}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void save({ deleted: true })
                .then(() => (shown.source ? sendTab(tab.id, shown.source) : closeSessionTabs(shown.id)))
                .then(() => window.close());
            }}
          >
            Remove
          </button>
          <button type="submit" className="btn primary" disabled={busy || (pick === NEW && !newName.trim())}>Save</button>
        </>
      ),
    });
  }

  // On a page of the web: to be added, or already a session.
  if (tab && /^https?:/.test(tab.url)) {
    const pdf = pdfUrlOf(tab.url) ?? (/\.pdf($|[?#])/i.test(tab.url) ? tab.url : null);
    const same = live.find((s) => {
      if (s.source === tab.url) return true;
      const root = nodes.find((n) => n.id === s.rootNodeId);
      return pdf ? root?.doc?.url === pdf : root?.web?.url === tab.url;
    });
    // The project first offered: that of the tab's group, else the one last added to.
    const offered = projects.find((p) => p.name === tab.group)?.id ?? (tab.group === NO_PROJECT ? '' : projects.find((p) => p.id === localStorage.getItem(LAST))?.id ?? '');
    const pick = projectId ?? (same ? (projects.some((p) => p.id === same.projectId) ? same.projectId! : '') : offered);
    const name = title ?? (same ? same.title : tab.title);
    const add = async () => {
      setBusy(true);
      if (same) {
        await openSessionTab(same.id);
        return window.close();
      }
      const into = await chosen(pick);
      const made = await createSession(into, pdf ? { fingerprint: '', title: pdf, url: pdf, pages: 0 } : undefined, pdf ? undefined : { title: name.trim() || 'Web page', web: { url: tab.url } });
      await putSession({ ...made, source: tab.url, description: note?.trim() || undefined });
      localStorage.setItem(LAST, into ?? '');
      await showInTab(tab.id, made.id);
      window.close();
    };
    return frame({
      heading: same ? 'Saved' : 'New',
      address: tab.url,
      name: pdf && !same ? undefined : { value: name, set: same ? () => undefined : setTitle },
      note: { value: note ?? (same ? same.description ?? '' : '') },
      pick,
      onPick: same ? () => undefined : setProjectId,
      onSubmit: () => !busy && void add(),
      foot: (
        <>
          <button type="submit" className="btn primary" disabled={busy || (pick === NEW && !newName.trim())}>{same ? 'Open' : 'Save'}</button>
        </>
      ),
    });
  }

  return (
    <div className="add-page">
      <header>
        <img alt="" src="../icon48.png" />
        <h1>Research Tree</h1>
      </header>
      <p className="hint">On a web page or a PDF, this button saves it as a session to read.</p>
      <footer>
        <button className="link-btn" onClick={() => list('settings')}>Settings</button>
        <button className="btn primary" onClick={() => list()}>Sessions</button>
      </footer>
    </div>
  );
}
