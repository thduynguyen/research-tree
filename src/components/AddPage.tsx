import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createSession, db, putNode, putProject, putSession, uid } from '../db';
import { projectsInOrder } from '../order';
import { NO_PROJECT, closeSessionTabs, openList, openTab, pictureOf, openSessionTab, sendTab, showInTab, tabInUse } from '../tabs';
import { pdfUrlOf } from '../text';
import type { Session } from '../types';

/** The PDF a page of the web shows, if it shows one. */
const pdfOf = (url: string): string | null => (/^https?:/.test(url) ? pdfUrlOf(url) ?? (/\.pdf($|[?#])/i.test(url) ? url : null) : null);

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
  // A picture of the page: taken now for a page of the web, and the one kept (on this device) for a session.
  const [cover, setCover] = useState('');
  useEffect(() => {
    if (!tab) return;
    // A session saved before pictures were kept gets one now, of the session as it is on screen.
    if (tab.session) {
      const key = `cover:${tab.session}`;
      void db.meta.get(key).then(async (kept) => {
        if (typeof kept?.value === 'string' && kept.value) return setCover(kept.value);
        const now = await pictureOf(tab.windowId);
        setCover(now);
        if (now) await db.meta.put({ key, value: now });
      });
    }
    else if (/^https?:/.test(tab.url)) void pictureOf(tab.windowId).then(setCover);
  }, [tab]);
  // A PDF's tab says little about the paper, so its name is read from the paper itself, as the reader would.
  // Undefined while it is being read; empty when it could not be.
  const [paper, setPaper] = useState<string | undefined>();
  useEffect(() => {
    const pdf = tab && !tab.session ? pdfOf(tab.url) : null;
    if (!pdf) return;
    let gone = false;
    void import('../pdf')
      .then(async ({ fetchPdf, openPdf }) => (await openPdf(await fetchPdf(pdf), pdf)).title ?? '')
      .catch(() => '')
      .then((name) => !gone && setPaper(name));
    return () => { gone = true; };
  }, [tab]);
  const groups = useLiveQuery(() => db.groups.toArray(), []);
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [pinned, setPinned] = useState<boolean | null>(null);
  const sessions = useLiveQuery(() => db.sessions.toArray(), []);
  const nodes = useLiveQuery(() => db.nodes.filter((n) => n.parentId === null).toArray(), []);
  const all = useLiveQuery(() => db.projects.toArray(), []);

  const [title, setTitle] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // What is typed about a session already saved is kept as it is typed: the window may close at any moment.
  const editing = useRef<string | null>(null);
  useEffect(() => {
    const id = editing.current;
    if (!id || (note === null && title === null)) return;
    const soon = setTimeout(async () => {
      const now = await db.sessions.get(id);
      if (!now) return;
      const change: Partial<Session> = {};
      if (note !== null) change.description = note.trim() || undefined;
      const to = title?.trim();
      if (to && to !== now.title) {
        // The first panel shows the session's title, so it is renamed with it.
        const root = await db.nodes.get(now.rootNodeId);
        if (root && root.title === now.title) await putNode({ ...root, title: to });
        change.title = to;
      }
      await putSession({ ...now, ...change });
    }, 150);
    return () => clearTimeout(soon);
  }, [note, title]);
  // The list of projects to choose from, laid over the window; and what is typed in it to find or name one.
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');

  if (tab === undefined || !sessions || !nodes || !all || !groups) return <div className="add-page"><p className="hint">Loading…</p></div>;
  const projects = projectsInOrder(all.filter((p) => !p.deleted));
  const live = sessions.filter((s) => !s.deleted);
  const list = (ask?: string) => tab && void openList(tab.windowId, ask).then(() => window.close());

  /** The project chosen in the list, made first if it is a new one. */
  const chosen = async (pick: string, named = newName): Promise<string | undefined> => {
    if (pick !== NEW) return pick || undefined;
    const name = named.trim();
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
    name: { value: string; set: (v: string) => void; hint?: string };
    note: { value: string };
    /** Present for a session already saved: the trash is then one of the places it can go. */
    toTrash?: () => void;
    pick: string;
    onPick: (id: string, name?: string) => void;
    marks: { favorite: boolean; pinned: boolean; set: (change: { favorite?: boolean; pinned?: boolean }) => void; saved?: number };
    foot: ReactNode;
    onSubmit: () => void;
  }) => {
    const folder = <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M2 4.5a1 1 0 011-1h3.2l1.5 1.7H13a1 1 0 011 1v5.8a1 1 0 01-1 1H3a1 1 0 01-1-1z" /></svg>;
    const inbox = <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M2.5 9l1.7-5.5h7.6L13.5 9v3.5h-11zM2.5 9h3.2a2.3 2.3 0 004.6 0h3.2" /></svg>;
    let icon = '';
    let host = '';
    try {
      if (o.address) {
        icon = `${new URL(o.address).origin}/favicon.ico`;
        host = new URL(o.address).host.replace(/^www\./, '');
      }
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
          <button type="button" className="ap-ghost icon" title="Settings" aria-label="Settings" onClick={() => list('settings')}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></svg>
          </button>
        </header>
        <div className="fields">
          <div className={cover ? 'cover picture' : 'cover'}>{cover ? <img alt="" src={cover} /> : icon && <img alt="" src={icon} onError={(e) => (e.currentTarget.style.display = 'none')} />}</div>
          <div className="head">
            <textarea className="title" aria-label="Title" rows={1} placeholder={o.name.hint ?? 'Title'} value={o.name.value} onChange={(e) => o.name.set(e.target.value)} />
            <div className="host">{host}</div>
          </div>
          <label htmlFor="ap-note">Note</label>
          <textarea id="ap-note" className="note" rows={3} autoFocus value={o.note.value} onChange={(e) => setNote(e.target.value)} />
          <label>Project</label>
          <div>
            <button type="button" className="ap-pick" aria-haspopup="listbox" onClick={() => { setQuery(''); setPicking(true); }}>
              {o.pick ? folder : inbox}
              <span>{o.pick === NEW ? newName : projects.find((p) => p.id === o.pick)?.name ?? NO_PROJECT}</span>
              {o.pick === NEW && <em>new</em>}
              <svg className="chev" aria-hidden="true" width="8" height="8" viewBox="0 0 8 8" fill="currentColor"><path d="M0.5 2.5h7L4 6.5z" /></svg>
            </button>
          </div>
          {o.address && (
            <>
              <label htmlFor="ap-url">URL</label>
              <div className="url">
                <input id="ap-url" readOnly value={o.address} title={o.address} onFocus={(e) => e.currentTarget.select()} />
                <button
                  type="button"
                  className="ap-ghost icon"
                  title={copied ? 'Copied' : 'Copy the address'}
                  aria-label="Copy the address"
                  onClick={() => void navigator.clipboard.writeText(o.address!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
                >
                  {copied ? (
                    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="#2e9e5b" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
                  ) : (
                    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2" /></svg>
                  )}
                </button>
                <button type="button" className="ap-ghost icon" title="Open the address in a new tab" aria-label="Open the address in a new tab" onClick={() => void openTab(o.address!).then(() => window.close())}>
                  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" /></svg>
                </button>
              </div>
            </>
          )}
          <span />
          <div className="marks">
            <button type="button" className={o.marks.favorite ? 'ap-mark on fav' : 'ap-mark'} aria-pressed={o.marks.favorite} title={o.marks.favorite ? 'A favorite: press to unmark' : 'Mark as a favorite'} aria-label="Favorite" onClick={() => o.marks.set({ favorite: !o.marks.favorite })}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill={o.marks.favorite ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"><path d="M8 13S2.5 9.7 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.5 9.7 8 13 8 13z" /></svg>
            </button>
            <button type="button" className={o.marks.pinned ? 'ap-mark on' : 'ap-mark'} aria-pressed={o.marks.pinned} title={o.marks.pinned ? 'Pinned: opens whenever its project is opened. Press to unpin' : 'Pin: open it whenever its project is opened'} aria-label="Pin" onClick={() => o.marks.set({ pinned: !o.marks.pinned })}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill={o.marks.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2h4l-.5 4.5L12 9H4l2.5-2.5L6 2zM8 9v5" /></svg>
            </button>
            {o.marks.saved && <span className="saved">Saved {new Date(o.marks.saved).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>}
          </div>
        </div>
        {picking && (() => {
          const asked = query.trim();
          const found = projects.filter((p) => p.name.toLowerCase().includes(asked.toLowerCase()));
          const exact = asked === NO_PROJECT || projects.some((p) => p.name.toLowerCase() === asked.toLowerCase());
          const take = (id: string, name = '') => {
            setNewName(name);
            setPicking(false);
            o.onPick(id, name);
          };
          const row = (id: string, name: string, extra?: ReactNode) => (
            <button key={id || 'none'} type="button" role="option" aria-selected={o.pick === id} className={o.pick === id ? 'ap-option on' : 'ap-option'} onClick={() => take(id)}>
              {id ? folder : inbox}
              <span>{name}</span>
              {extra}
              {o.pick === id && <svg className="tick" aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7.5l2.8 2.8L11 4.5" /></svg>}
            </button>
          );
          return (
            <div className="ap-sheet" onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), setPicking(false))}>
              <div className="ap-sheet-head">
                <button type="button" className="ap-ghost icon" aria-label="Back" onClick={() => setPicking(false)}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M9.5 3.5L5 8l4.5 4.5" /></svg>
                </button>
                <input
                  autoFocus
                  aria-label="Find a project, or name a new one"
                  placeholder="Find a project, or name a new one"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    if (!asked) return;
                    const same = projects.find((p) => p.name.toLowerCase() === asked.toLowerCase());
                    if (same) take(same.id);
                    else if (asked !== NO_PROJECT) take(NEW, asked);
                  }}
                />
              </div>
              <div className="ap-options" role="listbox" aria-label="Project">
                {asked && !exact && (
                  <button type="button" role="option" aria-selected={false} className="ap-option create" onClick={() => take(NEW, asked)}>
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M8 3.5v9M3.5 8h9" /></svg>
                    <span>Create “{asked}”</span>
                  </button>
                )}
                {(!asked || NO_PROJECT.toLowerCase().includes(asked.toLowerCase())) && row('', NO_PROJECT)}
                {o.toTrash && (!asked || 'trash'.includes(asked.toLowerCase())) && (
                  <button type="button" role="option" aria-selected={false} className="ap-option" title="Takes this session out of Research Tree; it waits in the trash for 30 days" onClick={() => { setPicking(false); o.toTrash!(); }}>
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>
                    <span>Trash</span>
                  </button>
                )}
                {[{ id: '', name: 'Projects' }, ...groups.filter((g) => !g.deleted).sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.createdAt - b.createdAt)].map((g) => {
                  const under = found.filter((p) => (groups.some((x) => !x.deleted && x.id === p.groupId) ? p.groupId : '') === g.id);
                  return under.length ? (
                    <div key={g.id || 'first'} role="group" aria-label={g.name}>
                      <div className="ap-heading">{g.name}</div>
                      {under.map((p) => row(p.id, p.name, <small>{live.filter((x) => x.projectId === p.id).length}</small>))}
                    </div>
                  ) : null;
                })}
                {!asked && <div className="ap-tip">Type a name above to make a new project.</div>}
              </div>
            </div>
          );
        })()}
        <footer>
          <button type="button" className="ap-ghost" onClick={() => list()}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M2.5 4h1M6 4h7.5M2.5 8h1M6 8h7.5M2.5 12h1M6 12h7.5" /></svg>
            Sessions
          </button>
          {o.foot}
        </footer>
      </form>
    );
  };

  // On a session: the same window, to change what was said of it, or to remove it.
  // A page that is already a session is that session too: everything about it can be changed from its page.
  const onPage = !!tab && !tab.session && /^https?:/.test(tab.url);
  const pdf = onPage ? pdfOf(tab.url) : null;
  const shown = tab?.session
    ? live.find((s) => s.id === tab.session)
    : onPage
      ? live.find((s) => {
          if (s.source === tab.url) return true;
          const root = nodes.find((n) => n.id === s.rootNodeId);
          return pdf ? root?.doc?.url === pdf : root?.web?.url === tab.url;
        })
      : undefined;
  if (tab && shown) {
    const pick = projectId ?? (projects.some((p) => p.id === shown.projectId) ? shown.projectId! : '');
    const save = async (change: Partial<Session>) => {
      const now = await db.sessions.get(shown.id);
      if (now) await putSession({ ...now, ...change });
    };
    editing.current = shown.id;
    const root = nodes.find((n) => n.id === shown.rootNodeId);
    const remove = () => {
      setBusy(true);
      void save({ deleted: true })
        .then(() => (!onPage && shown.source ? sendTab(tab.id, shown.source) : closeSessionTabs(shown.id)))
        .then(() => window.close());
    };
    return frame({
      heading: onPage ? 'Saved' : 'Edit',
      address: shown.source ?? (onPage ? tab.url : root?.web?.url || root?.doc?.url || undefined),
      name: { value: title ?? shown.title, set: setTitle },
      note: { value: note ?? shown.description ?? '' },
      pick,
      onPick: (id, name) => {
        setProjectId(id);
        void chosen(id, name).then((projectId) => save({ projectId }));
      },
      toTrash: remove,
      marks: { favorite: favorite ?? !!shown.favorite, pinned: pinned ?? !!shown.pinned, saved: shown.createdAt, set: (change) => {
        if (change.favorite !== undefined) setFavorite(change.favorite);
        if (change.pinned !== undefined) setPinned(change.pinned);
        void save(change);
      } },
      onSubmit: () => undefined,
      foot: (
        <>
          {onPage && (
            <button type="button" className="ap-ghost" title="Goes to the session" onClick={() => void openSessionTab(shown.id).then(() => window.close())}>
              Open
            </button>
          )}
          <button
            type="button"
            className="ap-primary remove"
            title={onPage ? 'Takes this session out of Research Tree' : shown.source ? 'Takes this session out of Research Tree and shows its page in this tab again' : 'Takes this session out of Research Tree and closes its tab'}
            disabled={busy}
            onClick={remove}
          >
            Remove
          </button>
        </>
      ),
    });
  }

  // On a page of the web that is no session yet: to be added.
  if (tab && onPage) {
    // The project first offered: that of the tab's group, else the one last added to.
    const offered = projects.find((p) => p.name === tab.group)?.id ?? (tab.group === NO_PROJECT ? '' : projects.find((p) => p.id === localStorage.getItem(LAST))?.id ?? '');
    const pick = projectId ?? offered;
    // A PDF takes the paper's name once it is read; if it cannot be read here, what the tab says, unless that is only the file.
    const tabSays = pdf && /\.pdf$|^https?:|^\d{4}\.\d{4,5}(v\d+)?$/i.test(tab.title.trim()) ? '' : tab.title;
    const name = title ?? (pdf ? paper || (paper === '' ? tabSays : '') : tab.title);
    const add = async () => {
      setBusy(true);
      const into = await chosen(pick);
      const made = await createSession(into, pdf ? { fingerprint: '', title: pdf, url: pdf, pages: 0 } : undefined, pdf ? undefined : { title: name.trim() || 'Web page', web: { url: tab.url } });
      // Left unnamed, a PDF keeps its address as its name, and the reader names it when it opens.
      const named = pdf ? name.trim() : '';
      if (named && named !== made.title) {
        const root = await db.nodes.get(made.rootNodeId);
        if (root) await putNode({ ...root, title: named });
        made.title = named;
      }
      await putSession({ ...made, source: tab.url, description: note?.trim() || undefined, favorite: favorite || undefined, pinned: pinned || undefined });
      if (cover) await db.meta.put({ key: `cover:${made.id}`, value: cover });
      localStorage.setItem(LAST, into ?? '');
      await showInTab(tab.id, made.id);
      window.close();
    };
    return frame({
      heading: 'New',
      address: tab.url,
      name: { value: name, set: setTitle, hint: pdf && paper === undefined ? 'Reading the paper’s name…' : undefined },
      note: { value: note ?? '' },
      pick,
      onPick: setProjectId,
      marks: { favorite: !!favorite, pinned: !!pinned, set: (change) => {
        if (change.favorite !== undefined) setFavorite(change.favorite);
        if (change.pinned !== undefined) setPinned(change.pinned);
      } },
      onSubmit: () => !busy && void add(),
      foot: (
        <>
          <button type="submit" className="ap-primary" disabled={busy}>Save</button>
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
        <button className="ap-ghost" onClick={() => list('settings')}>Settings</button>
        <button className="ap-primary" onClick={() => list()}>Sessions</button>
      </footer>
    </div>
  );
}
