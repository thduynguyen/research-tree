// Research Tree as pages of this extension: a tab for each session, and the list of them all at
// the side of the window. The toolbar button offers to turn the page being read into a session.
//
// Pages shown as panels inside that page's tab, and in no other tab, are allowed to be shown
// there: the lines by which a site tells the browser not to display it inside another page are
// dropped for those panels. Nothing about how the browser presents itself to a site is changed.
const APP = chrome.runtime.getURL('app/index.html');
const isApp = (tab) => (tab.url ?? tab.pendingUrl ?? '').startsWith(APP);

async function allow() {
  const tabs = (await chrome.tabs.query({})).filter(isApp).map((t) => t.id);
  const old = (await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: old,
    addRules: tabs.length
      ? [
          {
            id: 1,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              responseHeaders: [
                { header: 'x-frame-options', operation: 'remove' },
                { header: 'content-security-policy', operation: 'remove' },
                { header: 'content-security-policy-report-only', operation: 'remove' },
              ],
            },
            condition: { tabIds: tabs, resourceTypes: ['sub_frame'] },
          },
        ]
      : [],
  });
}

// The session a tab of the app shows, by its address; none for Home.
const sessionOf = (tab) => {
  try {
    return new URL(tab.url ?? tab.pendingUrl ?? '').searchParams.get('s');
  } catch {
    return null;
  }
};

// The list of every project and session, at the side of the window. Where the browser has no such
// side, it is a tab instead. Opening the side is only allowed straight from the reader's click:
// nothing may be waited for before it.
const HOME = (tab) => (tab.url ?? tab.pendingUrl ?? '') === APP;
function showList(tab, ask) {
  if (ask) void chrome.storage.session.set({ panelAsk: ask });
  if (chrome.sidePanel?.open && tab?.windowId !== undefined) return void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => showHome());
  void showHome();
}
async function showHome() {
  const open = (await chrome.tabs.query({})).find(HOME);
  if (open) {
    await chrome.tabs.update(open.id, { active: true });
    return void chrome.windows.update(open.windowId, { focused: true });
  }
  await chrome.tabs.create({ url: APP });
}
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => undefined);

// The toolbar button opens a small window of the app (the manifest names it): there the reader
// adds the page being read as a session, which then shows in the same tab, after the page.
//
// So Back leads from a session to the page it was made from. A tab that goes from a session to
// any other page is no longer that session's: it is taken out of the project's group, and the
// session is noted for the app, which takes it out of the list if nothing was done in it.
let tracking = Promise.resolve();
function track(tabId, tab) {
  tracking = tracking
    .then(async () => {
      const shown = (await chrome.storage.session.get('shown')).shown ?? {};
      const was = shown[tabId];
      const now = tab && isApp(tab) ? sessionOf(tab) : null;
      if ((was ?? null) === now) return;
      if (now) shown[tabId] = now;
      else delete shown[tabId];
      await chrome.storage.session.set({ shown });
      if (!was || !tab || isApp(tab)) return;
      if (tab.groupId > -1) await chrome.tabs.ungroup(tabId).catch(() => undefined);
      const left = (await chrome.storage.local.get('left')).left ?? [];
      await chrome.storage.local.set({ left: [...left, was] });
    })
    .catch(() => undefined);
}
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url) track(id, tab);
});
chrome.tabs.onRemoved.addListener((id) => track(id, null));
const seed = async () => {
  for (const tab of await chrome.tabs.query({})) track(tab.id, tab);
};
chrome.runtime.onStartup.addListener(() => void seed());
chrome.runtime.onInstalled.addListener(() => void seed());

// The toolbar button's own menu (a right click on it).
const LIST = 'show-list';
const SETTINGS = 'show-settings';
function menus() {
  chrome.contextMenus.create({ id: LIST, title: 'Projects and sessions', contexts: ['action'] });
  chrome.contextMenus.create({ id: SETTINGS, title: 'Settings and git sync', contexts: ['action'] });
}
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url || change.status === 'loading') void allow();
});
chrome.tabs.onRemoved.addListener(() => void allow());
chrome.runtime.onStartup.addListener(() => void allow());
chrome.runtime.onInstalled.addListener(() => void allow());

// A link in a panel can be opened in the next column from the menu a right click brings up. The
// item is in that menu only while the app's tab is the one being used: nowhere else does it mean anything.
const BESIDE = 'open-beside';
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: BESIDE, title: 'Open in the next column', contexts: ['link'], visible: false });
    menus();
  });
});
async function offer() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  chrome.contextMenus.update(BESIDE, { visible: !!tab && isApp(tab) }, () => void chrome.runtime.lastError);
}
chrome.tabs.onActivated.addListener(() => void offer());
chrome.windows.onFocusChanged.addListener(() => void offer());
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url || change.status === 'complete') void offer();
});
chrome.runtime.onStartup.addListener(() => void offer());
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === LIST) return showList(tab);
  if (info.menuItemId === SETTINGS) return showList(tab, 'settings');
  // The app's page knows which of its panels the link was pressed in: it is told the link.
  if (info.menuItemId === BESIDE && info.linkUrl) chrome.runtime.sendMessage({ openBeside: info.linkUrl }).catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message, from, reply) => {
  // The app asks before it opens its first panel, so that the allowance is in place by then.
  if (message === 'allow') {
    void offer();
    void allow().then(() => reply(true));
    return true;
  }
});

// Which sessions are open in each project's group of tabs is kept, so that a project closed (its
// group closed) can be opened again as it was. A group that is no longer there keeps what it last
// had: closing a group closes its tabs, and that must not empty the record.
let noting;
async function note() {
  const open = {};
  for (const tab of await chrome.tabs.query({})) {
    const id = isApp(tab) && tab.groupId > -1 ? sessionOf(tab) : null;
    if (id) (open[tab.groupId] ??= []).push(id);
  }
  const kept = (await chrome.storage.local.get('groups')).groups ?? {};
  for (const [group, ids] of Object.entries(open)) {
    const title = (await chrome.tabGroups.get(Number(group)).catch(() => null))?.title;
    if (title) kept[title] = ids;
  }
  await chrome.storage.local.set({ groups: kept });
}
const soon = () => {
  clearTimeout(noting);
  noting = setTimeout(() => void note(), 1500);
};
chrome.tabs.onCreated.addListener(soon);
chrome.tabs.onRemoved.addListener(soon);
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url || change.groupId !== undefined) soon();
});
chrome.tabGroups.onUpdated.addListener(soon);
