// Runs inside an AI site, and only does anything when that site is shown as a panel of the trial's
// page: it does what that page asks (write a passage into the message box, hand it a file the way
// pasting does) and says how it went. It never presses send.
(() => {
  if (window.top === window) return;
  const seen = (el) => el.getBoundingClientRect().width > 20 && el.getBoundingClientRect().height > 10;
  const box = () =>
    [...document.querySelectorAll('div[contenteditable="true"], textarea')].filter(seen).pop() ?? null;
  window.addEventListener('message', (e) => {
    if (!e.origin.startsWith('chrome-extension://') || !e.data || !e.data.rt) return;
    const say = (result) => e.source.postMessage({ rtReply: e.data.rt, result }, e.origin);
    const el = box();
    if (e.data.rt === 'where') return say({ url: location.href, box: el ? el.tagName.toLowerCase() : null });
    if (!el) return say('no message box found on ' + location.hostname);
    el.focus();
    if (e.data.rt === 'type') {
      if (el.tagName === 'TEXTAREA') el.setSelectionRange(el.value.length, el.value.length);
      else {
        const end = document.createRange();
        end.selectNodeContents(el);
        end.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(end);
      }
      const ok = document.execCommand('insertText', false, e.data.text);
      return say(ok ? 'typed' : 'the box refused the text');
    }
    if (e.data.rt === 'attach') {
      const carried = new DataTransfer();
      carried.items.add(new File([e.data.data], e.data.name, { type: e.data.type }));
      const taken = !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: carried, bubbles: true, cancelable: true }));
      return say(taken ? 'the page took the file' : 'the page did not take the file');
    }
  });
})();
