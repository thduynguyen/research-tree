// The trial's page is opened from the toolbar button. Pages shown in panels inside that one tab,
// and no other, are allowed to be shown there: the lines by which a site tells the browser not to
// display it inside another page are dropped for that tab's panels only. Nothing else about the
// browser is changed, and the rule goes when the tab is closed.
const PAGE = chrome.runtime.getURL('trial.html');

async function allow() {
  const tabs = (await chrome.tabs.query({})).filter((t) => (t.url ?? t.pendingUrl ?? '').startsWith(PAGE)).map((t) => t.id);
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
  const tab = await chrome.tabs.create({ url: PAGE, active: true });
  void tab;
});
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url || change.status === 'loading') void allow();
});
chrome.tabs.onRemoved.addListener(() => void allow());
chrome.runtime.onStartup.addListener(() => void allow());
chrome.runtime.onInstalled.addListener(() => void allow());
// The page asks before it opens its first panel, so that the allowance is in place by then.
chrome.runtime.onMessage.addListener((message, _from, reply) => {
  if (message !== 'allow') return;
  void allow().then(() => reply(true));
  return true;
});
