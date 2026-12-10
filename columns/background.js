// Research Tree as a page of this extension. The toolbar button opens it (or goes to it).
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

// The toolbar button goes Home: every project and session, to open, make and file.
chrome.action.onClicked.addListener(async () => {
  const open = (await chrome.tabs.query({})).find((tab) => isApp(tab) && !sessionOf(tab));
  if (open) {
    await chrome.tabs.update(open.id, { active: true });
    return void chrome.windows.update(open.windowId, { focused: true });
  }
  await chrome.tabs.create({ url: APP });
});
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
  chrome.contextMenus.removeAll(() => chrome.contextMenus.create({ id: BESIDE, title: 'Open in the next column', contexts: ['link'], visible: false }));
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
chrome.contextMenus.onClicked.addListener((info) => {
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
