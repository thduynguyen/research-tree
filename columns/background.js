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

chrome.runtime.onMessage.addListener((message, from, reply) => {
  // The app asks before it opens its first panel, so that the allowance is in place by then.
  if (message === 'allow') {
    void allow().then(() => reply(true));
    return true;
  }
});
