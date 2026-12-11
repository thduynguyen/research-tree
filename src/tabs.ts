// The app in the browser itself, one tab for each session. The browser's own list of tabs is the
// list of open sessions, and a project is a group of tabs named after it. A tab with no session in
// its address is Home: every project and session, to open, make and file.
//
// A session outlives its tab, and a project its group: closing either deletes nothing.

/* eslint-disable @typescript-eslint/no-explicit-any */
const api = (globalThis as any).chrome;

/** The name of the group of tabs that holds the sessions of no project. */
export const NO_PROJECT = 'No project';

/** Whether sessions are kept one to a tab: only as a page of the browser extension. */
export const tabbed = typeof location !== 'undefined' && location.protocol === 'chrome-extension:' && !!api?.tabs;

const asked = (name: string): string | null => (typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(name));

/** Whether this page is the list at the side of the browser's window, rather than a tab. */
export const inPanel = tabbed && asked('panel') !== null;

/** A page the reader asked, from the toolbar, to read as a session in this tab: its address and title. */
export const pageToOpen = (): { url: string; title: string } | null => {
  const url = tabbed ? asked('open') : null;
  return url && /^https?:/.test(url) ? { url, title: asked('t') ?? '' } : null;
};

/** Shows a session in this tab, in place of what it shows now. */
export const showHere = (id: string) => location.replace(`${page()}?s=${encodeURIComponent(id)}`);

/** The name of the group this tab is in, if it is in a named one. */
export async function groupOfThisTab(): Promise<string> {
  const me = await api.tabs.getCurrent();
  if (!me || (me.groupId ?? -1) === -1) return '';
  return (await api.tabGroups.get(me.groupId).catch(() => null))?.title ?? '';
}

/** Goes to another tab that already shows a session; false when there is none. */
export async function goToTabOf(id: string): Promise<boolean> {
  const me = await api.tabs.getCurrent();
  const tabs: any[] = await api.tabs.query({});
  const tab = tabs.find((t) => sessionOf(t) === id && t.id !== me?.id);
  if (!tab) return false;
  await api.tabs.update(tab.id, { active: true });
  await api.windows.update(tab.windowId, { focused: true });
  return true;
}

/** Closes the tabs that show a session (it was deleted). */
export async function closeSessionTabs(id: string): Promise<void> {
  const tabs: any[] = await api.tabs.query({});
  const mine = tabs.filter((t) => sessionOf(t) === id).map((t) => t.id);
  if (mine.length) await api.tabs.remove(mine).catch(() => undefined);
}

/** Gives the groups of tabs named after a project its new name. */
export async function renameGroups(was: string, now: string): Promise<void> {
  const groups: any[] = await api.tabGroups.query({ title: was }).catch(() => []);
  for (const g of groups) await api.tabGroups.update(g.id, { title: now }).catch(() => undefined);
}

/** Tells which sessions have a tab open, now and whenever that changes. Returns what stops the telling. */
export function watchOpen(heard: (open: Set<string>) => void): () => void {
  let stopped = false;
  const look = async () => {
    const tabs: any[] = await api.tabs.query({});
    if (!stopped) heard(new Set(tabs.map(sessionOf).filter((id): id is string => !!id)));
  };
  const changed = (_id: number, change: { url?: string }) => void (change.url !== undefined && look());
  const any = () => void look();
  api.tabs.onUpdated.addListener(changed);
  api.tabs.onRemoved.addListener(any);
  api.tabs.onCreated.addListener(any);
  void look();
  return () => {
    stopped = true;
    api.tabs.onUpdated.removeListener(changed);
    api.tabs.onRemoved.removeListener(any);
    api.tabs.onCreated.removeListener(any);
  };
}

/**
 * What the reader asked for from the toolbar button's menu, for the list at the side to show
 * ('settings'). The extension leaves the word; the list takes it, once.
 */
export function watchAsked(heard: (what: string) => void): () => void {
  const store = api.storage?.session;
  if (!store) return () => undefined;
  const take = async () => {
    const { panelAsk } = await store.get('panelAsk');
    if (!panelAsk) return;
    await store.remove('panelAsk');
    heard(String(panelAsk));
  };
  const changed = (change: Record<string, unknown>, area: string) => void (area === 'session' && change.panelAsk && take());
  api.storage.onChanged.addListener(changed);
  void take();
  return () => api.storage.onChanged.removeListener(changed);
}

/** The session this tab was opened for, if any. */
export const sessionInAddress = (): string | null => (typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('s'));

const page = () => api.runtime.getURL('app/index.html') as string;
const sessionOf = (tab: any): string | null => {
  const url: string = tab.url ?? tab.pendingUrl ?? '';
  if (!url.startsWith(page())) return null;
  try {
    return new URL(url).searchParams.get('s');
  } catch {
    return null;
  }
};

/** Puts a tab in the group named after a project, making the group if the window has none of that name. */
async function file(tab: any, project: string) {
  const [group] = await api.tabGroups.query({ title: project, windowId: tab.windowId });
  if (group) {
    if (tab.groupId !== group.id) await api.tabs.group({ tabIds: [tab.id], groupId: group.id });
    return;
  }
  const made = await api.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
  await api.tabGroups.update(made, { title: project });
}

/**
 * Shows a session: goes to its tab if it has one, else opens one beside this tab. With a project's
 * name, the tab is put in that project's group.
 */
export async function openSessionTab(id: string, project?: string): Promise<void> {
  const tabs: any[] = await api.tabs.query({});
  let tab = tabs.find((t) => sessionOf(t) === id);
  if (tab) {
    await api.tabs.update(tab.id, { active: true });
    await api.windows.update(tab.windowId, { focused: true });
  } else {
    // Beside this tab; from the list at the side of the window, which is no tab, beside the tab in use.
    const me = (await api.tabs.getCurrent()) ?? (await api.tabs.query({ active: true, currentWindow: true }))[0];
    tab = await api.tabs.create({ url: `${page()}?s=${encodeURIComponent(id)}`, ...(me ? { index: me.index + 1, windowId: me.windowId } : {}) });
  }
  if (project && tab) await file(tab, project).catch(() => undefined);
}

/** Files this tab under a project's group; a session of no project is left where it is. */
export async function fileThisTab(project: string): Promise<void> {
  const me = await api.tabs.getCurrent();
  if (me) await file(me, project).catch(() => undefined);
}

/** The sessions that were open in a project's group when it was last on screen (kept by the extension). */
export async function lastOpenIn(project: string): Promise<string[]> {
  const kept = (await api.storage.local.get('groups')).groups ?? {};
  return Array.isArray(kept[project]) ? kept[project] : [];
}

/**
 * Tells what the reader does to this tab's group in the browser: moved to a group of another name
 * ('moved'), its group given a new name ('renamed'), or taken out of its group ('left').
 * Returns what stops the telling.
 */
export function watchGroup(heard: (what: 'moved' | 'renamed' | 'left', title: string) => void): () => void {
  let mine: number | null = null;
  let group = -1;
  let title = '';
  const moved = async (id: number, change: { groupId?: number }) => {
    if (id !== mine || change.groupId === undefined || change.groupId === group) return;
    group = change.groupId;
    if (group === -1) return heard('left', (title = ''));
    const now = await api.tabGroups.get(group).catch(() => null);
    title = now?.title ?? '';
    // A group not yet named says nothing until it is.
    if (title) heard('moved', title);
  };
  const named = (now: { id: number; title?: string }) => {
    if (now.id !== group || !now.title || now.title === title) return;
    const was = title;
    title = now.title;
    heard(was ? 'renamed' : 'moved', title);
  };
  void api.tabs.getCurrent().then(async (me: any) => {
    if (!me) return;
    mine = me.id;
    group = me.groupId ?? -1;
    if (group !== -1) title = (await api.tabGroups.get(group).catch(() => null))?.title ?? '';
    api.tabs.onUpdated.addListener(moved);
    api.tabGroups.onUpdated.addListener(named);
  });
  return () => {
    api.tabs.onUpdated.removeListener(moved);
    api.tabGroups.onUpdated.removeListener(named);
  };
}
