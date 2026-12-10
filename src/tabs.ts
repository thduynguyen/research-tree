// The app in the browser itself, one tab for each session. The browser's own list of tabs is the
// list of open sessions, and a project is a group of tabs named after it. A tab with no session in
// its address is Home: every project and session, to open, make and file.
//
// A session outlives its tab, and a project its group: closing either deletes nothing.

/* eslint-disable @typescript-eslint/no-explicit-any */
const api = (globalThis as any).chrome;

/** Whether sessions are kept one to a tab: only as a page of the browser extension. */
export const tabbed = typeof location !== 'undefined' && location.protocol === 'chrome-extension:' && !!api?.tabs;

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
    const me = await api.tabs.getCurrent();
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
