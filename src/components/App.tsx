import { setTabIcon } from '../tabIcon';
import { NO_PROJECT, closeSessionTabs, fileThisTab, inPanel, openSessionTab, renameGroups, sessionInAddress, tabbed, watchAsked, watchGroup, watchLeft, watchOpen } from '../tabs';
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSession, db, leaveIfUntouched, putGroup, putHighlight, putNode, putProject, putSession, removeBranches, uid } from '../db';
import { getSettings, useSettings } from '../settings';
import { sessionsInOrder } from '../order';
import { connectToHost, openInVsCode, gitSave, gitState, hasFolder, syncFolder, type GitState } from '../folder';
import { pull, push } from '../sync';
import { pdfUrlOf } from '../text';
import { buildIndex, pathFrom, shorten } from '../tree';
import type { TreeNode } from '../types';
import { MAX_PINNED, WorkspaceCtx, freshNotes, choosePath, resolveView, type View, type Workspace } from '../workspace';
import { Columns } from './Columns';
import { isDesktop, isShell, startWith } from './LiveWeb';
import { RaindropPanel } from './Raindrop';
import { SitePopup, vaultUrl } from './SitePopup';
import { OpenCode } from './OpenCode';
import { OpenPdf } from './OpenPdf';
import { Handle } from './Handle';
import { IconButton } from './Icon';
import { SelectionPopover } from './SelectionPopover';
import { Settings } from './Settings';
import { Library } from './Library';
import { Sidebar } from './Sidebar';

const VIEWS_KEY = 'rt.views.v2';
const SESSION_KEY = 'rt.session';
// The session this tab was opened for, where sessions are kept one to a tab (tabs.ts).
const ASKED = tabbed ? sessionInAddress() : null;
const PIN_KEY = 'rt.sidebarPinned';
const SIDEBAR_KEY = 'rt.sidebarWidth';

function loadJson<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') as T;
  } catch {
    return fallback;
  }
}

function saveLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  } catch {
    // Remembering the layout is a convenience; the app works without it.
  }
}

/** Whether this tab is the one on screen. */
function usePageShown(): boolean {
  // The desktop app has one window and no other tab to make way for, so it never pauses.
  const seen = () => isShell || document.visibilityState === 'visible';
  const [shown, setShown] = useState(seen);
  useEffect(() => {
    const update = () => setShown(seen());
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return shown;
}

/**
 * A live view of a table while `active`; while not, the last value seen, with
 * no database access at all. It catches up as soon as it is active again.
 */
function useTable<T>(read: () => Promise<T>, active: boolean): T | undefined {
  const last = useRef<T | undefined>(undefined);
  const value = useLiveQuery(() => (active ? read() : last.current), [active]);
  if (value !== undefined) last.current = value;
  return value ?? last.current;
}

export function App() {
  // A tab that is not on screen reads nothing from the database. The browser
  // slows such tabs right down, and a read left half-finished there holds a
  // lock that stalls every save and delete in the tab being used.
  const shown = usePageShown();
  const sessions = useTable(() => db.sessions.toArray(), shown);
  const projects = useTable(() => db.projects.toArray(), shown);
  const groups = useTable(() => db.groups.toArray(), shown);
  const nodes = useTable(() => db.nodes.toArray(), shown);
  const messages = useTable(() => db.messages.toArray(), shown);
  const highlights = useTable(() => db.highlights.toArray(), shown);
  const dirty = useTable(() => db.meta.get('dirty').then((row) => row?.value === true), shown) === true;
  const settings = useSettings();

  const [sessionId, setSessionId] = useState<string | null>(() => (tabbed ? ASKED : localStorage.getItem(SESSION_KEY)));
  // Sessions visited before the current one, most recent last, for the back button.
  const [history, setHistory] = useState<string[]>([]);
  // Sessions stepped back from, nearest last, for the forward button. Going somewhere new clears it.
  const [future, setFuture] = useState<string[]>([]);
  // Whether the Raindrop collection is open at the side of the window.
  const [raindrop, setRaindrop] = useState(false);
  // The password vault, in its small window: not loaded until first asked for, then kept, shown or put away.
  const [vault, setVault] = useState<'unopened' | 'shown' | 'away'>('unopened');
  // Raindrop's form for saving a page, in the same kind of small window; closed when put away.
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => {
    const save = (e: Event) => setSaving((e as CustomEvent<string>).detail);
    window.addEventListener('rt-raindrop-save', save);
    return () => window.removeEventListener('rt-raindrop-save', save);
  }, []);
  const [views, setViews] = useState<Record<string, Partial<View>>>(() => loadJson(VIEWS_KEY, {}));
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [picked, setPicked] = useState<{ id: string; n: number; at: number } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // Open while choosing a PDF for a new session; holds the project it will be filed under.
  const [openingPdf, setOpeningPdf] = useState<{ projectId?: string } | null>(null);
  const [openingCode, setOpeningCode] = useState<{ projectId?: string } | null>(null);
  const [pinned, setPinned] = useState(() => loadJson(PIN_KEY, true));
  const [peek, setPeek] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(() => loadJson(SIDEBAR_KEY, 264));
  const [syncStatus, setSyncStatus] = useState('');

  const idx = useMemo(() => buildIndex(nodes ?? [], messages ?? [], highlights ?? []), [nodes, messages, highlights]);
  const visible = useMemo(() => (sessions ?? []).filter((s) => !s.deleted && idx.byId.has(s.rootNodeId)), [sessions, idx]);
  const session = visible.find((s) => s.id === sessionId) ?? [...visible].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  // One tab for each session: a tab opened for none, or for one that is no longer there, is Home,
  // the list of every project and session.
  const atHome = tabbed && (!ASKED || (!!sessions && !!nodes && !visible.some((s) => s.id === ASKED)));
  const projectName = (projects ?? []).find((p) => !p.deleted && p.id === session?.projectId)?.name;
  useEffect(() => {
    if (tabbed) document.title = atHome || !session ? 'Research Tree' : session.title;
  }, [atHome, session?.title]);
  // And its picture in the browser's list of tabs: the icon of the site its first panel reads, with the app's mark.
  const rootNode = session && idx.byId.get(session.rootNodeId);
  const reading = rootNode?.web?.url || rootNode?.doc?.url;
  useEffect(() => {
    if (!tabbed || !sessions || !nodes) return;
    const set = () => void setTabIcon(atHome || !session ? null : { title: session.title, reading });
    set();
    window.addEventListener('rt-site-icon', set);
    return () => window.removeEventListener('rt-site-icon', set);
  }, [atHome, session?.title, reading, !sessions || !nodes]);
  // The tab sits in the group of tabs named after its session's project.
  useEffect(() => {
    // A session of no project sits in a group of its own name, with the others of no project.
    if (tabbed && !atHome && projects && session) void fileThisTab(projectName ?? NO_PROJECT);
  }, [atHome, projectName, session?.id, !projects]);
  // And the other way: a tab moved to a group of another name moves its session to the project of
  // that name (made if there is none), and a group given a new name renames its project. A tab
  // taken out of its group changes nothing: its session stays in its project.
  useEffect(() => {
    const id = session?.id;
    if (!tabbed || atHome || !id) return;
    return watchGroup((what, title) => {
      if (what === 'left') return;
      void navigator.locks.request('rt-projects', async () => {
        const s = await db.sessions.get(id);
        if (!s || s.deleted) return;
        const all = (await db.projects.toArray()).filter((p) => !p.deleted);
        // The group of the sessions of no project: the session leaves its project.
        if (title === NO_PROJECT) return s.projectId && all.some((p) => p.id === s.projectId) ? putSession({ ...s, projectId: undefined }) : undefined;
        const named = all.find((p) => p.name === title);
        const mine = all.find((p) => p.id === s.projectId);
        if (named) return named.id === s.projectId ? undefined : putSession({ ...s, projectId: named.id });
        if (what === 'renamed' && mine) return putProject({ ...mine, name: title });
        const t = Date.now();
        const made = uid();
        await putProject({ id: made, name: title, createdAt: t, updatedAt: t });
        await putSession({ ...s, projectId: made });
      });
    });
  }, [atHome, session?.id]);

  // A session whose tab went back to the page it was made from, with nothing done in it, is taken
  // out of the list: it was a slip, or a look. One with anything in it stays. Going forward again
  // to a session taken out this way brings it back.
  useEffect(() => (tabbed ? watchLeft(leaveIfUntouched) : undefined), []);
  useEffect(() => {
    const gone = ASKED ? (sessions ?? []).find((s) => s.id === ASKED && s.deleted && s.left) : undefined;
    if (gone) void putSession({ ...gone, deleted: false, left: false });
  }, [sessions]);
  // The list marks the sessions that have a tab open.
  const [openTabs, setOpenTabs] = useState<Set<string>>(() => new Set());
  useEffect(() => (atHome ? watchOpen(setOpenTabs) : undefined), [atHome]);
  // The toolbar button's menu can ask the list at the side for the settings.
  useEffect(() => (inPanel ? watchAsked((what) => what === 'settings' && setShowSettings(true)) : undefined), []);

  // First run, or the last session was deleted: there is always one to work in.
  const creating = useRef(false);
  useEffect(() => {
    if (!sessions || !nodes || session || creating.current || atHome) return;
    creating.current = true;
    void (async () => {
      // An empty browser may still have sessions waiting in the folder of a local server: look there first.
      if (sessions.length === 0) {
        await connectToHost();
        if (hasFolder()) await syncFolder().catch(() => undefined);
        if (await db.sessions.filter((s) => !s.deleted).count()) {
          creating.current = false;
          return;
        }
      }
      const s = await createSession();
      setSessionId(s.id);
      creating.current = false;
    })();
  }, [sessions, nodes, session]);

  useEffect(() => {
    if (session) saveLocal(SESSION_KEY, session.id);
  }, [session?.id]);
  // Each tab keeps only its own session's view: the others' are theirs to keep.
  useEffect(() => saveLocal(VIEWS_KEY, tabbed && session ? { ...loadJson(VIEWS_KEY, {}), [session.id]: views[session.id] } : views), [views, session?.id]);
  useEffect(() => saveLocal(PIN_KEY, pinned), [pinned]);
  useEffect(() => saveLocal(SIDEBAR_KEY, sidebarWidth), [sidebarWidth]);

  // One at a time: a push asked for while another is under way waits for it.
  const syncing = useRef<Promise<void>>(Promise.resolve());
  // Counts pushes that have ended, and remembers whether the last one failed: the push that is
  // made by itself (below) looks again after each.
  const [pushes, setPushes] = useState({ ended: 0, failed: false });
  const runSync = useCallback((kind: 'pull' | 'push') => {
    const next = syncing.current.then(() => syncNow(kind));
    syncing.current = next;
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const syncNow = async (kind: 'pull' | 'push') => {
    const cfg = getSettings().github;
    if (!cfg) return;
    setSyncStatus(kind === 'push' ? 'Pushing…' : 'Pulling…');
    let failed = false;
    try {
      if (kind === 'push') {
        await push(cfg);
        setSyncStatus(`Pushed to ${cfg.repo} at ${new Date().toLocaleTimeString()}`);
      } else {
        const found = await pull(cfg);
        setSyncStatus(found ? `Pulled from ${cfg.repo}` : `Nothing in ${cfg.repo} yet`);
      }
    } catch (e) {
      failed = true;
      setSyncStatus(kind === 'push' ? `Not pushed: ${e instanceof Error ? e.message : String(e)} Your work is still on this device${getSettings().custom?.folder ? '' : '; it will be tried again in a few minutes'}.` : `Not pulled: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (kind === 'push') setPushes((was) => ({ ended: was.ended + 1, failed }));
  };

  // Served by a local server that pairs with the app: connect to it, once, with nothing to type.
  useEffect(() => {
    void connectToHost();
  }, []);

  // With a local server that keeps a folder, every change is written there shortly after it is made.
  const folder = !!settings.custom?.folder;
  const unsaved = useTable(() => db.meta.get('unsaved').then((row) => row?.value === true), shown) === true;
  const [git, setGit] = useState<GitState | null>(null);
  const [folderStatus, setFolderStatus] = useState('');
  const saveToFolder = useCallback(async () => {
    try {
      await syncFolder();
      setGit(await gitState());
      setFolderStatus('');
    } catch (e) {
      setFolderStatus(`Not saved to the folder: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);
  useEffect(() => {
    if (folder && shown) void saveToFolder();
  }, [folder, shown, saveToFolder]);
  useEffect(() => {
    if (!folder || !shown || !unsaved) return;
    const timer = setTimeout(() => void saveToFolder(), 2000);
    return () => clearTimeout(timer);
  }, [folder, shown, unsaved, saveToFolder]);
  const commitFolder = useCallback(async () => {
    setFolderStatus('Committing…');
    try {
      await syncFolder();
      const state = await gitSave();
      setGit(state);
      const did = (state.done ?? []).join(' and ');
      setFolderStatus(did ? `${did[0].toUpperCase()}${did.slice(1)} at ${new Date().toLocaleTimeString()}.` : 'Nothing new to commit.');
    } catch (e) {
      setFolderStatus(`Commit failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  // Pick up work pushed from another device when the app opens.
  useEffect(() => {
    void runSync('pull');
  }, [runSync]);

  // With git sync set up and no folder on this computer, work is pushed by itself: two minutes
  // after a change (five after a push that failed), and at once when the app is left or closed,
  // since until then it is kept only in this browser.
  const autoPush = !folder && !!settings.github;
  useEffect(() => {
    if (!autoPush || !dirty) return;
    const timer = window.setTimeout(() => void runSync('push'), pushes.failed ? 5 * 60_000 : 2 * 60_000);
    return () => window.clearTimeout(timer);
  }, [autoPush, dirty, pushes, runSync]);
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;
  useEffect(() => {
    if (!autoPush) return;
    const left = () => {
      if (document.visibilityState === 'hidden' && dirtyNow.current) void runSync('push');
    };
    document.addEventListener('visibilitychange', left);
    return () => document.removeEventListener('visibilitychange', left);
  }, [autoPush, runSync]);

  const workspace = useMemo<Workspace | null>(() => {
    if (!session) return null;
    const rootId = session.rootNodeId;
    const go = (id: string) => {
      // One tab for each session: another session is gone to in its own tab, opened if it has none.
      if (tabbed) return void (atHome || id !== session.id ? openSessionTab(id) : undefined);
      if (id !== session.id) {
        setHistory((h) => [...h, session.id]);
        setFuture([]);
      }
      setSessionId(id);
    };
    const { view, trail, levels } = resolveView(idx, rootId, views[session.id]);
    // Updates start from the repaired view, never from a stale saved one.
    const setView = (change: (cur: View) => View) =>
      setViews((all) => ({ ...all, [session.id]: change(resolveView(idx, rootId, all[session.id]).view) }));
    const ask = (id: string) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
    const idsTo = (nodeId: string) => pathFrom(idx, rootId, nodeId).map((n) => n.id);

    // Where this session's root would reappear if put back: a session that shows
    // its parent. The one it was moved out of comes first; failing that (that
    // tree has since lost the parent too), the session rooted nearest to it.
    const rootNode = idx.byId.get(rootId)!;
    const showsParent = (s: (typeof visible)[number]) => {
      if (!rootNode.parentId || s.id === session.id) return 0;
      const path = pathFrom(idx, s.rootNodeId, rootNode.parentId);
      return path.length && path.slice(1).every((n) => !n.hidden) ? path.length : 0;
    };
    const candidates = visible.filter((s) => showsParent(s) > 0).sort((a, b) => showsParent(a) - showsParent(b));
    const home = candidates.find((s) => s.id === session.originSessionId) ?? candidates[0];

    return {
      idx,
      session,
      sessions: sessions ?? [],
      view,
      trail,
      levels,
      focus,
      picked,
      home,
      select(nodeId, opts) {
        const ids = idsTo(nodeId);
        if (!ids.length) return;
        // Selecting never takes a column away. A panel with branches of its own moves the line, so the
        // columns to its right become its branches. A panel with none leaves the line where it is, when
        // the line runs through a sibling that has columns open: those stay, and the panel is only shown.
        const node = idx.byId.get(nodeId);
        const through = trail.findIndex((n) => n.id !== nodeId && n.parentId === node?.parentId);
        const stays = !!node?.parentId && !(idx.childrenOf.get(nodeId) ?? []).length && through >= 0 && through < trail.length - 1;
        if (!stays) setView((cur) => choosePath(cur, ids));
        if (opts?.focus !== false) ask(nodeId);
        if (opts?.follow !== false) setPicked((p) => ({ id: nodeId, n: (p?.n ?? 0) + 1, at: Date.now() }));
      },
      toggleMinimized: (nodeId) =>
        setView((cur) => ({
          ...cur,
          minimized: cur.minimized.includes(nodeId) ? cur.minimized.filter((id) => id !== nodeId) : [...cur.minimized, nodeId],
          // Minimizing closes its branches too.
          expanded: cur.expanded.filter((id) => id !== nodeId),
        })),
      toggleExpanded: (nodeId) =>
        setView((cur) => {
          if (cur.expanded.includes(nodeId)) return { ...cur, expanded: cur.expanded.filter((id) => id !== nodeId) };
          // Opening a branch's subtree puts the line through it, and un-minimizes it.
          const next = choosePath(cur, idsTo(nodeId));
          return { ...next, expanded: [...next.expanded, nodeId], minimized: next.minimized.filter((id) => id !== nodeId) };
        }),
      toggleLock: (nodeId) =>
        setView((cur) => ({
          ...cur,
          locked: cur.locked.includes(nodeId) ? cur.locked.filter((id) => id !== nodeId) : [...cur.locked, nodeId],
        })),
      togglePin: (nodeId) =>
        setView((cur) => {
          if (cur.pinned.includes(nodeId)) return { ...cur, pinned: cur.pinned.filter((id) => id !== nodeId) };
          const parentId = idx.byId.get(nodeId)?.parentId;
          if (!parentId) return cur;
          const siblings = idx.childrenOf.get(parentId) ?? [];
          if (siblings.filter((n) => cur.pinned.includes(n.id)).length >= MAX_PINNED) return cur;
          // Pinning the branch the line runs through moves the line to its neighbour,
          // so the scrolling column still has a selected panel.
          const free = siblings.filter((n) => n.id === nodeId || !cur.pinned.includes(n.id));
          const at = free.findIndex((n) => n.id === nodeId);
          const neighbour = free[at + 1] ?? free[at - 1];
          const onLine = trail.some((n) => n.id === nodeId);
          const choice = onLine && neighbour ? { ...cur.choice, [parentId]: neighbour.id } : cur.choice;
          return { ...cur, choice, pinned: [...cur.pinned, nodeId] };
        }),
      async attach(parentId, fields, opts) {
        const t = Date.now();
        const node: TreeNode = { id: uid(), parentId, ...fields, createdAt: t, updatedAt: t };
        await putNode(node);
        if (opts?.aside) {
          // Pinned beside its siblings; the oldest pin among them gives way when there is no room.
          const siblings = (idx.childrenOf.get(parentId) ?? []).map((n) => n.id);
          setView((cur) => {
            const held = cur.pinned.filter((id) => siblings.includes(id));
            const drop = held.length >= MAX_PINNED ? held[0] : undefined;
            return { ...cur, pinned: [...cur.pinned.filter((id) => id !== drop), node.id] };
          });
          return node.id;
        }
        const ids = [...idsTo(parentId), node.id];
        setView((cur) => choosePath(cur, ids));
        ask(node.id);
        return node.id;
      },
      async branch(nodeId, messageId, start, end, quote, extra) {
        const t = Date.now();
        const node: TreeNode = {
          id: uid(),
          parentId: nodeId,
          anchor: { messageId, start, end, quote, color: extra?.color },
          title: extra?.doc ? extra.doc.title : shorten(quote),
          doc: extra?.doc,
          web: extra?.web,
          note: extra?.note ? '' : undefined,
          createdAt: t,
          updatedAt: t,
        };
        if (extra?.note) freshNotes.add(node.id);
        if (extra?.opening) startWith(node.id, extra.opening, extra.files);
        await putNode(node);
        const ids = [...idsTo(nodeId), node.id];
        setView((cur) => choosePath(cur, ids));
        ask(node.id);
      },
      async highlight(nodeId, messageId, start, end, quote, color, to) {
        const t = Date.now();
        await putHighlight({ id: uid(), nodeId, messageId, start, end, quote, color, ...(to ? { to } : {}), createdAt: t, updatedAt: t });
      },
      async setNote(nodeId, text) {
        const node = idx.byId.get(nodeId);
        if (node && node.note !== text) await putNode({ ...node, note: text });
      },
      async setAccess(nodeId, access) {
        const node = await db.nodes.get(nodeId);
        if (node) await putNode({ ...node, access });
      },
      async setScope(nodeId, scope) {
        const node = idx.byId.get(nodeId);
        if (node) await putNode({ ...node, scope });
      },
      async setColor(nodeId, color) {
        const node = idx.byId.get(nodeId);
        if (node?.anchor) await putNode({ ...node, anchor: { ...node.anchor, color } });
      },
      async updateHighlight(id, patch) {
        const found = (highlights ?? []).find((h) => h.id === id);
        if (found) await putHighlight({ ...found, ...patch });
      },
      async setDoc(nodeId, doc) {
        const node = idx.byId.get(nodeId);
        if (!node) return;
        // The node was named after its link or file until the PDF gave its real title.
        const rename = node.title === node.doc?.title;
        await putNode({ ...node, doc, title: rename ? doc.title : node.title });
        if (!rename) return;
        for (const s of sessions ?? []) {
          if (s.rootNodeId === nodeId && s.title === node.title) await putSession({ ...s, title: doc.title });
        }
      },
      async remove(nodeId) {
        if (nodeId === rootId) return;
        // If the line ran through it, move the line to the branch next to it, not back to the first one.
        const parentId = idx.byId.get(nodeId)?.parentId;
        const siblings = parentId ? idx.childrenOf.get(parentId) ?? [] : [];
        const at = siblings.findIndex((n) => n.id === nodeId);
        const neighbour = siblings[at + 1] ?? siblings[at - 1];
        if (parentId && neighbour && trail.some((n) => n.id === nodeId)) {
          setView((cur) => ({ ...cur, choice: { ...cur.choice, [parentId]: neighbour.id } }));
        }
        // Everything under it goes too, including branches that were moved out to their own sessions.
        const ids = [nodeId];
        for (let i = 0; i < ids.length; i++) {
          for (const n of nodes ?? []) if (n.parentId === ids[i] && !n.deleted) ids.push(n.id);
        }
        await removeBranches(ids);
      },
      async restore(nodeId) {
        const node = idx.byId.get(nodeId);
        if (!node?.parentId) return;
        await putNode({ ...node, hidden: false });
        const ids = [...idsTo(node.parentId), nodeId];
        setView((cur) => choosePath(cur, ids));
        ask(nodeId);
      },
      // The branch moves out: it becomes the root of its own session and leaves
      // this tree, where only its underlined highlight remains.
      async makeRoot(nodeId) {
        const node = idx.byId.get(nodeId);
        if (!node || nodeId === rootId) return;
        let target = (sessions ?? []).find((s) => !s.deleted && s.rootNodeId === nodeId);
        if (!target) {
          const t = Date.now();
          target = { id: uid(), title: node.title, rootNodeId: nodeId, originSessionId: session.id, projectId: session.projectId, createdAt: t, updatedAt: t };
          await putSession(target);
        } else if (target.originSessionId !== session.id) {
          // An existing session for this branch: record where it was moved from this time.
          target = { ...target, originSessionId: session.id };
          await putSession(target);
        }
        await putNode({ ...node, hidden: true });
        go(target.id);
      },
      async undoSplit() {
        if (!home || !rootNode.parentId) return;
        await putNode({ ...rootNode, hidden: false });
        await putSession({ ...session, deleted: true });
        const ids = pathFrom(idx, home.rootNodeId, rootNode.parentId).map((n) => n.id);
        setViews((all) => ({ ...all, [home.id]: choosePath(resolveView(idx, home.rootNodeId, all[home.id]).view, [...ids, rootId]) }));
        ask(rootId);
        // This session no longer exists, so it does not go on the back stack.
        setHistory((h) => h.filter((id) => id !== session.id && id !== home.id));
        setFuture((f) => f.filter((id) => id !== session.id));
        setSessionId(home.id);
      },
      openSession(id, nodeId) {
        const target = (sessions ?? []).find((s) => s.id === id);
        if (target && nodeId) {
          const ids = pathFrom(idx, target.rootNodeId, nodeId).map((n) => n.id);
          if (ids.length) {
            const chosen = choosePath(resolveView(idx, target.rootNodeId, views[id]).view, ids);
            setViews((all) => ({ ...all, [id]: chosen }));
            // A tab opened for it starts from what is kept.
            if (tabbed && id !== session.id) saveLocal(VIEWS_KEY, { ...loadJson(VIEWS_KEY, {}), [id]: chosen });
            ask(nodeId);
          }
        }
        go(id);
        setPeek(false);
      },
    };
  }, [session, sessions, nodes, visible, highlights, idx, views, focus, picked, atHome]);

  // A page sent from the reader's browser opens as a session: a PDF in the PDF reader, anything
  // else as a web page to read. It arrives in the address, as "?open=<address>" when the app is
  // opened for it, or as "#open=<address>" when it is handed to a tab already showing the app.
  // The browser extension offers the projects to choose from, and marks the one each tab is on:
  // it reads them from here.
  useEffect(() => {
    try {
      localStorage.setItem('rt.projects', JSON.stringify((projects ?? []).filter((p) => !p.deleted).map((p) => ({ id: p.id, name: p.name }))));
      sessionStorage.setItem('rt.project', session?.projectId ?? 'none');
    } catch {
      // Without storage the extension only lacks the list.
    }
  }, [projects, session?.projectId]);
  const receiver = useRef({ workspace, projectId: session?.projectId });
  receiver.current = { workspace, projectId: session?.projectId };
  const ready = !!workspace;
  useEffect(() => {
    if (!ready) return;
    const receive = () => {
      const given = new URLSearchParams(location.search).has('open') ? new URLSearchParams(location.search) : new URLSearchParams(location.hash.slice(1));
      const address = given.get('open');
      if (!address) return;
      // The sender may name the project; "none" is the sessions outside any. Without one, it is this tab's.
      const named = given.get('project');
      window.history.replaceState(null, '', location.pathname);
      const { workspace: ws, projectId: here } = receiver.current;
      const projectId = named === null ? here : named === 'none' ? undefined : named;
      if (!ws || !/^https?:\/\//i.test(address)) return;
      const pdf = pdfUrlOf(address) ?? (/\.pdf($|[?#])/i.test(address) ? address : null);
      void createSession(projectId, pdf ? { fingerprint: '', title: pdf, url: pdf, pages: 0 } : undefined, pdf ? undefined : { title: 'Web page', web: { url: address } }).then((made) =>
        receiver.current.workspace?.openSession(made.id),
      );
    };
    receive();
    window.addEventListener('hashchange', receive);
    return () => window.removeEventListener('hashchange', receive);
  }, [ready]);

  // Home, as a tab or as the list at the side of the browser's window: every project and session,
  // and no session of its own.
  if (atHome) {
    if (!sessions || !nodes || !projects || !groups) return <div className="loading">Loading…</div>;
    const live = projects.filter((p) => !p.deleted);
    const liveGroups = groups.filter((g) => !g.deleted);
    // Deleted sessions wait in the trash for 30 days; one that only left with its tab was never kept.
    const since = Date.now() - 30 * 24 * 3600 * 1000;
    const trash = sessions.filter((s) => s.deleted && !s.left && !s.purged && s.updatedAt > since && idx.byId.has(s.rootNodeId)).sort((a, b) => b.updatedAt - a.updatedAt);
    const nameOf = (projectId?: string) => live.find((p) => p.id === projectId)?.name;
    const openTab = (s: { id: string; projectId?: string }) => void openSessionTab(s.id, nameOf(s.projectId) ?? NO_PROJECT);
    const made = (s: { id: string; projectId?: string }) => openTab(s);
    return (
      <div className={inPanel ? 'app pinned home panel' : 'app pinned home'}>
        <div className="shell">
          <div className="sidebar-slot">
            <Library
              groups={liveGroups}
              projects={live}
              sessions={visible}
              trash={trash}
              rootOf={(s) => idx.byId.get(s.rootNodeId)}
              open={openTabs}
              dirty={dirty}
              syncStatus={syncStatus}
              pushLabel="Push to git"
              gitReady={!!settings.github}
              onOpen={(id) => {
                const s = visible.find((x) => x.id === id);
                if (s) openTab(s);
              }}
              onOpenProject={(projectId) => {
                // The project's pinned sessions, or all of them when none is pinned, each in its tab, in the project's group.
                const name = projectId ? nameOf(projectId) : NO_PROJECT;
                if (!name) return;
                const mine = sessionsInOrder(visible.filter((s) => (nameOf(s.projectId) ? s.projectId : '') === projectId));
                const pinned = mine.filter((s) => s.pinned);
                void (async () => {
                  for (const s of pinned.length ? pinned : mine) await openSessionTab(s.id, name);
                })();
              }}
              onNew={(projectId) => void createSession(projectId).then(made)}
              onOpenPdf={(projectId) => setOpeningPdf({ projectId })}
              onWeb={(projectId) => void createSession(projectId, undefined, { title: 'Web page', web: { url: '' } }).then(made)}
              onNewProject={(name, groupId) => {
                if (name === NO_PROJECT || live.some((p) => p.name === name)) return;
                const t = Date.now();
                // After the projects of its group already arranged, if any are.
                const beside = live.filter((p) => (liveGroups.some((g) => g.id === p.groupId) ? p.groupId : undefined) === groupId);
                const order = beside.some((p) => p.order !== undefined) ? Math.max(...beside.map((p) => p.order ?? -1)) + 1 : undefined;
                void putProject({ id: uid(), name, order, groupId, createdAt: t, updatedAt: t });
              }}
              onNewGroup={(name) => {
                const t = Date.now();
                void putGroup({ id: uid(), name, order: Math.max(-1, ...liveGroups.map((g) => g.order ?? -1)) + 1, createdAt: t, updatedAt: t });
              }}
              onRenameGroup={(id, name) => {
                const group = liveGroups.find((g) => g.id === id);
                if (group && group.name !== name) void putGroup({ ...group, name });
              }}
              onDeleteGroup={(id) => {
                const group = liveGroups.find((g) => g.id === id);
                if (!group) return;
                // Its projects go to the first, unnamed group.
                for (const project of live.filter((x) => x.groupId === id)) void putProject({ ...project, groupId: undefined, order: undefined });
                void putGroup({ ...group, deleted: true });
              }}
              onArrangeGroups={(ids) => {
                ids.forEach((id, order) => {
                  const group = liveGroups.find((g) => g.id === id);
                  if (group && group.order !== order) void putGroup({ ...group, order });
                });
              }}
              onChange={(id, change) => {
                const s = visible.find((x) => x.id === id);
                if (s) void putSession({ ...s, ...change });
              }}
              onRestore={(id) => {
                const s = sessions.find((x) => x.id === id);
                if (s) void putSession({ ...s, deleted: false });
              }}
              onPurge={(ids) => {
                for (const s of sessions.filter((x) => ids.includes(x.id) && x.deleted)) void putSession({ ...s, purged: true });
              }}
              onRenameProject={(id, name) => {
                const project = live.find((x) => x.id === id);
                if (!project || project.name === name || live.some((x) => x.name === name)) return;
                // Its group of tabs first, so that the tabs in it are not filed into a second group.
                void renameGroups(project.name, name).then(() => putProject({ ...project, name }));
              }}
              onDeleteProject={(id) => {
                const project = live.find((x) => x.id === id);
                if (project) void putProject({ ...project, deleted: true });
              }}
              onRename={(id, title) => {
                const s = visible.find((x) => x.id === id);
                if (!s) return;
                const root = idx.byId.get(s.rootNodeId);
                if (root && root.title === s.title) void putNode({ ...root, title });
                void putSession({ ...s, title });
              }}
              onDelete={(id) => {
                const s = visible.find((x) => x.id === id);
                if (!s) return;
                void putSession({ ...s, deleted: true }).then(() => closeSessionTabs(id));
              }}
              onArrangeProjects={(groupId, ids) => {
                ids.forEach((id, order) => {
                  const project = live.find((x) => x.id === id);
                  if (project && (project.order !== order || project.groupId !== groupId)) void putProject({ ...project, order, groupId });
                });
              }}
              onArrangeSessions={(projectId, ids) => {
                ids.forEach((id, order) => {
                  const s = visible.find((x) => x.id === id);
                  if (s && (s.order !== order || s.projectId !== projectId)) void putSession({ ...s, order, projectId });
                });
              }}
              onPush={() => void runSync('push')}
              onSettings={() => setShowSettings(true)}
            />
          </div>
        </div>
        {openingPdf && (
          <OpenPdf
            onClose={() => setOpeningPdf(null)}
            onOpen={(doc) => {
              setOpeningPdf(null);
              void createSession(openingPdf.projectId, doc).then(made);
            }}
          />
        )}
        {showSettings && <Settings onClose={() => setShowSettings(false)} onPull={() => void runSync('pull')} onPush={() => void runSync('push')} syncStatus={syncStatus} />}
      </div>
    );
  }
  if (!workspace) return <div className="loading">Loading…</div>;


  const previous = [...history].reverse().find((id) => id !== workspace.session.id && visible.some((s) => s.id === id));
  const previousTitle = visible.find((s) => s.id === previous)?.title;
  const goBack = () => {
    if (!previous) return;
    setHistory((h) => h.slice(0, h.lastIndexOf(previous)));
    setFuture((f) => [...f, workspace.session.id]);
    setSessionId(previous);
  };
  const next = [...future].reverse().find((id) => id !== workspace.session.id && visible.some((s) => s.id === id));
  const nextTitle = visible.find((s) => s.id === next)?.title;
  const goForward = () => {
    if (!next) return;
    setFuture((f) => f.slice(0, f.lastIndexOf(next)));
    setHistory((h) => [...h, workspace.session.id]);
    setSessionId(next);
  };

  return (
    <WorkspaceCtx.Provider value={workspace}>
      <div className={tabbed ? 'app tabbed' : pinned ? 'app pinned' : 'app'} style={{ '--sidebar-w': `${sidebarWidth}px` } as React.CSSProperties}>
        {/* The top strip runs the width of the window, as a browser's does; the window's own buttons sit at its start. */}
        <header className="topbar">
          {!tabbed && <button className="btn menu" aria-expanded={peek} onClick={() => setPeek((v) => !v)}>
            Sessions
          </button>}
          {!tabbed && <IconButton
            icon="back"
            disabled={!previous}
            label={previous ? `Back to the previous session: “${previousTitle}”` : 'No previous session'}
            onClick={goBack}
          />}
          {!tabbed && <IconButton
            icon="forward"
            disabled={!next}
            label={next ? `Forward to the session you came back from: “${nextTitle}”` : 'No session to go forward to'}
            onClick={goForward}
          />}
          <nav className="crumbs" aria-label="Chosen line">
            {workspace.trail.map((n, i) => (
              <span key={n.id} className="crumb">
                {i > 0 && <span aria-hidden="true">/</span>}
                <button className={workspace.focus?.id === n.id ? 'link current' : 'link'} onClick={() => workspace.select(n.id)}>
                  {i === 0 ? workspace.session.title : `“${n.title}”`}
                </button>
              </span>
            ))}
          </nav>
          {isShell && (
            <IconButton icon="shield" pressed={vault === 'shown'} label={vault === 'shown' ? 'Bitwarden: put the vault away' : 'Bitwarden: your vault, to look up and copy a password'} onClick={() => setVault(vault === 'shown' ? 'away' : 'shown')} />
          )}
          {isShell && (
            <IconButton icon="drop" pressed={raindrop} label={raindrop ? 'Close the Raindrop panel' : 'Raindrop: look through your collection and open something from it'} onClick={() => setRaindrop(!raindrop)} />
          )}
        </header>
        <div className="shell">
        {!tabbed && <div className="sidebar-slot">
          <Sidebar
            pinned={pinned}
            peek={peek}
            onPin={(v) => {
              setPinned(v);
              setPeek(false);
            }}
            onPeek={setPeek}
            dirty={folder ? !!git && git.changed + git.ahead > 0 : dirty}
            syncStatus={folder ? folderStatus || (git ? `Saved in ${git.workspace.replace(/^\/(Users|home)\/[^/]+/, '~')}.${git.changed ? ` ${git.changed} files not committed.` : git.ahead ? ' Not pushed yet.' : ''}` : 'Saving to the folder…') : syncStatus}
            gitReady={folder || !!settings.github}
            pushLabel={folder ? (git?.remote === false ? 'Commit' : 'Commit and push') : 'Push to git'}
            projects={(projects ?? []).filter((p) => !p.deleted)}
            onNew={(projectId) => void createSession(projectId).then((s) => workspace.openSession(s.id))}
            onOpenPdf={(projectId) => setOpeningPdf({ projectId })}
            onBrowser={folder || isDesktop ? (projectId) => void createSession(projectId, undefined, { title: 'Web page', web: { url: '' } }).then((s) => workspace.openSession(s.id)) : undefined}
            onNewProject={(name) => {
              const t = Date.now();
              const id = uid();
              void putProject({ id, name, createdAt: t, updatedAt: t });
              return id;
            }}
            onMoveSession={(id, projectId) => {
              const s = visible.find((x) => x.id === id);
              if (s) void putSession({ ...s, projectId });
            }}
            onRename={(id, title) => {
              const s = visible.find((x) => x.id === id);
              if (!s) return;
              // The root panel shows the session's title, so its node is renamed with it.
              const rootNode = idx.byId.get(s.rootNodeId);
              if (rootNode && rootNode.title === s.title) void putNode({ ...rootNode, title });
              void putSession({ ...s, title });
            }}
            onDeleteProject={(id) => {
              const p = (projects ?? []).find((x) => x.id === id);
              if (p) void putProject({ ...p, deleted: true });
            }}
            onDelete={(id) => {
              const s = visible.find((x) => x.id === id);
              if (!s) return;
              // Deleting the open session is like closing a tab: the one below it in the list is shown,
              // or the one above when it was the last. The list is the project's, newest first.
              if (s.id === workspace.session.id) {
                const live = (projects ?? []).filter((p) => !p.deleted);
                const home = (x: typeof s) => (live.some((p) => p.id === x.projectId) ? x.projectId : undefined);
                const list = visible.filter((x) => home(x) === home(s)).sort((a, b) => b.updatedAt - a.updatedAt);
                const at = list.findIndex((x) => x.id === s.id);
                const next = list[at + 1] ?? list[at - 1];
                // The project's last session: an empty one takes its place, so the project stays on screen.
                if (next) setSessionId(next.id);
                else void createSession(home(s)).then((made) => setSessionId(made.id));
              }
              void putSession({ ...s, deleted: true });
            }}
            onPush={() => void (folder ? commitFolder() : runSync('push'))}
            onSettings={() => setShowSettings(true)}
          />
        </div>}
        {pinned && !tabbed && <Handle label="Resize sidebar" min={200} max={480} onChange={setSidebarWidth} />}
        <main className="main">
          <Columns />
        </main>
        {raindrop && (
          <RaindropPanel
            onClose={() => setRaindrop(false)}
            // What is picked from the collection opens as a session of its own, in the project on screen.
            onOpen={(address) => {
              const pdf = pdfUrlOf(address) ?? (/\.pdf($|[?#])/i.test(address) ? address : null);
              void createSession(workspace.session.projectId, pdf ? { fingerprint: '', title: pdf, url: pdf, pages: 0 } : undefined, pdf ? undefined : { title: 'Web page', web: { url: address } }).then((made) =>
                workspace.openSession(made.id),
              );
            }}
          />
        )}
        </div>
        {saving && <SitePopup key={saving} url={saving} label="Save to Raindrop" shown toggle='[aria-label$="to Raindrop"]' onHide={() => setSaving(null)} />}
        {vault !== 'unopened' && <SitePopup url={vaultUrl()} label="Bitwarden" shown={vault === 'shown'} toggle='.topbar [aria-label^="Bitwarden"]' onHide={() => setVault('away')} />}
        <SelectionPopover />
        {openingCode && (
          <OpenCode
            projectId={openingCode.projectId}
            onClose={() => setOpeningCode(null)}
            onOpen={(id) => {
              setOpeningCode(null);
              workspace.openSession(id);
            }}
          />
        )}
        {openingPdf && (
          <OpenPdf
            folder={folder ? (projects ?? []).find((p) => p.id === openingPdf.projectId && !p.deleted)?.name ?? 'Inbox' : undefined}
            onClose={() => setOpeningPdf(null)}
            onOpen={(doc) => {
              setOpeningPdf(null);
              void createSession(openingPdf.projectId, doc).then((s) => workspace.openSession(s.id));
            }}
          />
        )}
        {showSettings && (
          <Settings
            onClose={() => setShowSettings(false)}
            onPull={() => void runSync('pull')}
            onPush={() => void runSync('push')}
            syncStatus={syncStatus}
          />
        )}
      </div>
    </WorkspaceCtx.Provider>
  );
}
