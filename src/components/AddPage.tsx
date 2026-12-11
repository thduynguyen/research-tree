import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { createSession, db, putProject, putSession, uid } from '../db';
import { projectsInOrder } from '../order';
import { NO_PROJECT, openList, openSessionTab, sendTab, showInTab, tabInUse } from '../tabs';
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

  if (tab === undefined || !sessions || !nodes || !all) return <div className="add-page"><p>Loading…</p></div>;
  const projects = projectsInOrder(all.filter((p) => !p.deleted));
  const live = sessions.filter((s) => !s.deleted);
  const foot = (
    <div className="row">
      <button className="link" onClick={() => tab && void openList(tab.windowId).then(() => window.close())}>Projects and sessions</button>
      <span className="spacer" />
      <button className="link" onClick={() => tab && void openList(tab.windowId, 'settings').then(() => window.close())}>Settings</button>
    </div>
  );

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
  const projectField = (pick: string, onPick: (id: string) => void) => (
    <>
      <label>
        Project
        <select value={pick} onChange={(e) => onPick(e.target.value)}>
          <option value="">{NO_PROJECT}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          <option value={NEW}>New project…</option>
        </select>
      </label>
      {pick === NEW && <input autoFocus aria-label="New project name" placeholder="New project name" value={newName} onChange={(e) => setNewName(e.target.value)} />}
    </>
  );

  // On a session: what was said of it when it was added, to change; and the way back to its page.
  const shown = tab?.session ? live.find((s) => s.id === tab.session) : undefined;
  if (tab && shown) {
    const pick = projectId ?? (projects.some((p) => p.id === shown.projectId) ? shown.projectId! : '');
    const save = async (change: Partial<Session>) => {
      const now = await db.sessions.get(shown.id);
      if (now) await putSession({ ...now, ...change });
    };
    return (
      <div className="add-page">
        <h1>{shown.title}</h1>
        {shown.source && <div className="source" title={shown.source}>{shown.source}</div>}
        {projectField(pick, (id) => {
          setProjectId(id);
          if (id !== NEW) void save({ projectId: id || undefined });
        })}
        {pick === NEW && (
          <div className="row">
            <button className="btn primary" disabled={!newName.trim()} onClick={() => void chosen(NEW).then((id) => save({ projectId: id })).then(() => setProjectId(null))}>Move to the new project</button>
          </div>
        )}
        <label>
          Note
          <textarea value={note ?? shown.description ?? ''} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== null && void save({ description: note.trim() || undefined })} />
        </label>
        {shown.source && (
          <div className="row">
            <button
              className="btn"
              title="Takes this session out of Research Tree and shows its page in this tab again"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void save({ deleted: true, ...(note !== null ? { description: note.trim() || undefined } : {}) })
                  .then(() => sendTab(tab.id, shown.source!))
                  .then(() => window.close());
              }}
            >
              Remove, and return to the page
            </button>
          </div>
        )}
        {foot}
      </div>
    );
  }

  // On a page of the web: to be added, or already a session.
  if (tab && /^https?:/.test(tab.url)) {
    const pdf = pdfUrlOf(tab.url) ?? (/\.pdf($|[?#])/i.test(tab.url) ? tab.url : null);
    const same = live.find((s) => {
      if (s.source === tab.url) return true;
      const root = nodes.find((n) => n.id === s.rootNodeId);
      return pdf ? root?.doc?.url === pdf : root?.web?.url === tab.url;
    });
    if (same)
      return (
        <div className="add-page">
          <h1>Already in Research Tree</h1>
          <p>This page is the session “{same.title}”{projects.find((p) => p.id === same.projectId) ? ` in ${projects.find((p) => p.id === same.projectId)!.name}` : ''}.</p>
          <div className="row">
            <button className="btn primary" onClick={() => void openSessionTab(same.id).then(() => window.close())}>Open the session</button>
          </div>
          {foot}
        </div>
      );
    // The project first offered: that of the tab's group, else the one last added to.
    const offered = projects.find((p) => p.name === tab.group)?.id ?? (tab.group === NO_PROJECT ? '' : projects.find((p) => p.id === localStorage.getItem(LAST))?.id ?? '');
    const pick = projectId ?? offered;
    const name = title ?? tab.title;
    const add = async () => {
      setBusy(true);
      const into = await chosen(pick);
      const made = await createSession(into, pdf ? { fingerprint: '', title: pdf, url: pdf, pages: 0 } : undefined, pdf ? undefined : { title: name.trim() || 'Web page', web: { url: tab.url } });
      await putSession({ ...made, source: tab.url, description: note?.trim() || undefined });
      localStorage.setItem(LAST, into ?? '');
      await showInTab(tab.id, made.id);
      window.close();
    };
    return (
      <form
        className="add-page"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void add();
        }}
      >
        <h1>Read in Research Tree</h1>
        <div className="source" title={tab.url}>{tab.url}</div>
        {!pdf && (
          <label>
            Title
            <input value={name} onChange={(e) => setTitle(e.target.value)} />
          </label>
        )}
        {projectField(pick, setProjectId)}
        <label>
          Note
          <textarea placeholder="Why you are reading this (optional)" value={note ?? ''} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="row">
          <button className="btn primary" type="submit" disabled={busy || (pick === NEW && !newName.trim())}>Add</button>
          <button className="btn" type="button" onClick={() => window.close()}>Cancel</button>
        </div>
        {foot}
      </form>
    );
  }

  return (
    <div className="add-page">
      <h1>Research Tree</h1>
      <p>On a web page or a PDF, this button reads it as a session.</p>
      {foot}
    </div>
  );
}
