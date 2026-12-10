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

chrome.action.onClicked.addListener(async () => {
  const open = (await chrome.tabs.query({})).find(isApp);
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
