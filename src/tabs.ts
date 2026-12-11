// The app in the browser itself, one tab for each session. The browser's own list of tabs is the
// list of open sessions, and a project is a group of tabs named after it. A tab with no session in
// its address is Home: every project and session, to open, make and file.
//
// A session outlives its tab, and a project its group: closing either deletes nothing.

/* eslint-disable @typescript-eslint/no-explicit-any */
const api = (globalThis as any).chrome;

/** The name of the group of tabs that holds the sessions of no project. */
export const NO_PROJECT = 'Unsorted';

/** Whether sessions are kept one to a tab: only as a page of the browser extension. */
export const tabbed = typeof location !== 'undefined' && location.protocol === 'chrome-extension:' && !!api?.tabs;

const asked = (name: string): string | null => (typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(name));

/** Whether this page is the list at the side of the browser's window, rather than a tab. */
export const inPanel = tabbed && asked('panel') !== null;

/** Whether this page is the small window under the toolbar button. */
export const inPopup = tabbed && asked('popup') !== null;

/** The tab in use in this window: what the toolbar button's window is about. */
export async function tabInUse(): Promise<{ id: number; windowId: number; url: string; title: string; group: string; session: string | null } | null> {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  const group = (tab.groupId ?? -1) === -1 ? '' : ((await api.tabGroups.get(tab.groupId).catch(() => null))?.title ?? '');
  return { id: tab.id, windowId: tab.windowId, url: tab.url ?? '', title: tab.title ?? '', group, session: sessionOf(tab) };
}

/**
 * A small picture of what a window's tab in use shows, as the address of an image; '' when it
 * cannot be taken (a page of the browser's own).
 */
export async function pictureOf(windowId: number): Promise<string> {
  try {
    const shot: string = await api.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 80 });
    const img = new Image();
    await new Promise((done, fail) => {
      img.onload = done;
      img.onerror = fail;
      img.src = shot;
    });
    // The top of the page, cut to the shape of the frame it is shown in, at twice its size.
    const [w, h] = [224, 192];
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (img.naturalWidth - w / scale) / 2, 0, w / scale, h / scale, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.75);
  } catch {
    return '';
  }
}

/** Shows a session in a tab, after what the tab shows now: Back returns to that. */
export const showInTab = (tab: number, id: string): Promise<void> => api.tabs.update(tab, { url: `${page()}?s=${encodeURIComponent(id)}` });

/** Opens an address in a new tab, beside the tab in use. */
export async function openTab(url: string): Promise<void> {
  const [me] = await api.tabs.query({ active: true, currentWindow: true });
  await api.tabs.create({ url, ...(me ? { index: me.index + 1, windowId: me.windowId } : {}) });
}

/** Sends a tab to an address. */
export const sendTab = (tab: number, url: string): Promise<void> => api.tabs.update(tab, { url });

/** Opens the list of projects and sessions at the side of a window; `ask` is what it should show first ('settings'). */
export async function openList(windowId: number, ask?: string): Promise<void> {
  // Opening the side is only allowed straight from the reader's click: it comes before anything is waited for.
  const opening = api.sidePanel?.open ? api.sidePanel.open({ windowId }) : api.tabs.create({ url: page() });
  if (ask) await api.storage.session.set({ panelAsk: ask });
  await opening;
}

/**
 * The sessions whose tab went from the session to some other page (Back, to the page it was made
 * from), as the extension noted them. `settle` is given each, once, unless a tab shows it again.
 */
export function watchLeft(settle: (id: string) => Promise<void>): () => void {
  const store = api.storage?.local;
  if (!store) return () => undefined;
  const take = () =>
    navigator.locks.request('rt-left', async () => {
      const left: string[] = (await store.get('left')).left ?? [];
      if (!left.length) return;
      await store.set({ left: [] });
      const tabs: any[] = await api.tabs.query({});
      for (const id of new Set(left)) if (!tabs.some((t) => sessionOf(t) === id)) await settle(id).catch(() => undefined);
    });
  const changed = (change: Record<string, { newValue?: unknown }>, area: string) => void (area === 'local' && Array.isArray(change.left?.newValue) && change.left.newValue.length && take());
  api.storage.onChanged.addListener(changed);
  void take();
  return () => api.storage.onChanged.removeListener(changed);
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
