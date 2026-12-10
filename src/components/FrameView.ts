// The app inside the browser itself, as a page of a browser extension: there a web panel is a
// frame, drawn by the browser the reader is using, with their sign-ins. This is that frame made to
// look, to the rest of the app, like the embedded browser of the desktop app: the same calls and
// the same events. The page's side of the conversation is the extension's panel.js.

export const isExtension = typeof location !== 'undefined' && location.protocol === 'chrome-extension:';

interface Said {
  event?: string;
  url?: string;
  title?: string;
  message?: string;
  how?: 'push' | 'replace' | 'pop';
  reply?: number;
  value?: unknown;
  error?: string;
}

let made = 0;

// The panel a link was last pressed in with the right button, and when.
let pressed: { from: number; at: number } | null = null;

class FrameView extends HTMLElement {
  private frame: HTMLIFrameElement | null = null;
  private url = '';
  private name = '';
  private readonly number = ++made;
  private asks = new Map<number, { done: (value: unknown) => void; fail: (why: Error) => void }>();
  private asked = 0;
  // How far the panel can go back and forward, counted from what its pages report.
  private behind = 0;
  private ahead = 0;
  private stepping: 'back' | 'forward' | null = null;
  private loads = 0;
  private presses = 0;

  connectedCallback() {
    window.addEventListener('message', this.heard);
    if (this.frame) return;
    this.style.position = 'relative';
    this.style.overflow = 'hidden';
    const frame = document.createElement('iframe');
    frame.setAttribute('allow', 'clipboard-read; clipboard-write; microphone; camera; fullscreen; display-capture');
    frame.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;border:0;background:#fff;transform-origin:0 0;';
    this.frame = frame;
    this.append(frame);
    const first = this.getAttribute('src');
    if (first) void this.loadURL(first);
  }

  disconnectedCallback() {
    window.removeEventListener('message', this.heard);
  }

  private say(name: string, more: Record<string, unknown> = {}) {
    this.dispatchEvent(Object.assign(new Event(name), more));
  }

  private moved(url: string) {
    this.url = url;
    if (this.stepping === 'back') [this.behind, this.ahead] = [Math.max(0, this.behind - 1), this.ahead + 1];
    else if (this.stepping === 'forward') [this.behind, this.ahead] = [this.behind + 1, Math.max(0, this.ahead - 1)];
    else if (this.loads++ > 0) [this.behind, this.ahead] = [this.behind + 1, 0];
    this.stepping = null;
  }

  private heard = (e: MessageEvent) => {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    const said = (e.data as { rtPanel?: Said } | null)?.rtPanel;
    if (!said) return;
    if (said.reply !== undefined) {
      const ask = this.asks.get(said.reply);
      this.asks.delete(said.reply);
      return said.error ? ask?.fail(new Error(said.error)) : ask?.done(said.value);
    }
    if (said.event === 'did-navigate') this.moved(said.url ?? '');
    if (said.event === 'did-navigate-in-page') {
      if (said.how === 'push' && said.url !== this.url) [this.behind, this.ahead] = [this.behind + 1, 0];
      else if (said.how === 'pop' && this.stepping) this.moved(said.url ?? this.url), this.loads--;
      this.url = said.url ?? this.url;
    }
    if (said.event === 'page-title-updated') this.name = said.title ?? '';
    if (said.event === 'context-link') return void (pressed = { from: this.number, at: Date.now() });
    if (said.event === 'open-link') return void window.dispatchEvent(new CustomEvent('rt-open-link', { detail: { from: this.number, url: said.url } }));
    if (said.event) this.say(said.event, { title: said.title, message: said.message, url: said.url });
  };

  loadURL(url: string): Promise<void> {
    this.setAttribute('data-asked', url);
    if (this.frame) this.frame.src = url;
    return Promise.resolve();
  }
  getURL() {
    return this.url || this.getAttribute('data-asked') || '';
  }
  getTitle() {
    return this.name;
  }
  canGoBack() {
    return this.behind > 0;
  }
  canGoForward() {
    return this.ahead > 0;
  }
  goBack() {
    this.stepping = 'back';
    void this.executeJavaScript('history.back()').catch(() => undefined);
  }
  goForward() {
    this.stepping = 'forward';
    void this.executeJavaScript('history.forward()').catch(() => undefined);
  }
  reload() {
    this.loads = Math.max(0, this.loads - 1);
    this.stepping = null;
    const again = this.url;
    this.executeJavaScript('location.reload()').catch(() => {
      if (this.frame && again) this.frame.src = again;
    });
  }
  executeJavaScript<T = unknown>(code: string): Promise<T> {
    const to = this.frame?.contentWindow;
    if (!to) return Promise.reject(new Error('No page to ask.'));
    const id = ++this.asked;
    return new Promise<T>((done, fail) => {
      this.asks.set(id, { done: done as (value: unknown) => void, fail });
      to.postMessage({ rtAsk: { id, code } }, '*');
      window.setTimeout(() => {
        if (this.asks.delete(id)) fail(new Error('The page did not answer.'));
      }, 45000);
    });
  }
  getWebContentsId() {
    return this.number;
  }
  async insertText(text: string) {
    // Typed as the keyboard would; an editor that does not take that is handed the text as a paste,
    // and a plain box that takes neither has it set outright. What counts is that the box holds more after.
    await this.executeJavaScript(`(async () => {
      const text = ${JSON.stringify(text)};
      let box = document.activeElement;
      while (box && box.shadowRoot && box.shadowRoot.activeElement) box = box.shadowRoot.activeElement;
      if (!box || box === document.body) return false;
      const held = () => (box.value ?? box.innerText ?? '').length;
      const before = held();
      // Some editors show what they were given a moment later: each way is given that moment
      // before the next is tried, or the text would be entered more than once.
      const took = async () => {
        for (let waited = 0; waited < 600; waited += 50) {
          if (held() > before) return true;
          await new Promise((done) => setTimeout(done, 50));
        }
        return held() > before;
      };
      document.execCommand('insertText', false, text);
      if (await took()) return true;
      const carried = new DataTransfer();
      carried.setData('text/plain', text);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: carried, bubbles: true, cancelable: true }));
      if (await took()) return true;
      if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set;
        set.call(box, box.value + text);
        box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      } else box.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
      return took();
    })()`);
  }
  insertCSS(css: string) {
    return this.executeJavaScript<string>(`(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(css)}; document.documentElement.append(s); return 'rt'; })()`);
  }
  setZoomFactor(factor: number) {
    if (!this.frame) return;
    this.frame.style.width = `${100 / factor}%`;
    this.frame.style.height = `${100 / factor}%`;
    this.frame.style.transform = factor === 1 ? '' : `scale(${factor})`;
  }
  /** Enter, to send what is in a message box: the key first; if the page did not take that, its send button. */
  sendInputEvent(event: { type: string; keyCode: string }) {
    if (event.keyCode !== 'Enter' || event.type !== 'keyDown') return;
    const key = `(() => { const el = document.activeElement; if (!el) return; for (const type of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); })()`;
    const button = `(() => { const b = document.querySelector('button[data-testid="send-button"], button[aria-label="Send message" i], button[aria-label="Send prompt" i], button[aria-label="Submit message" i], button[aria-label^="Send" i]'); if (b && !b.disabled) b.click(); })()`;
    void this.executeJavaScript(this.presses++ % 2 ? button : key).catch(() => undefined);
  }
  focus() {
    this.frame?.focus();
  }
}

/** The tag a web panel is made with: the desktop app's embedded browser, or this frame in the browser itself. */
export const VIEW_TAG = isExtension ? 'rt-view' : 'webview';

interface Runtime {
  sendMessage(message: unknown): Promise<unknown>;
  onMessage?: { addListener(heard: (message: unknown) => void): void };
}
const runtime = (globalThis as { chrome?: { runtime?: Runtime } }).chrome?.runtime;

if (isExtension && typeof customElements !== 'undefined') {
  customElements.define('rt-view', FrameView);
  document.documentElement.classList.add('in-browser');
  // Panels may be shown once the extension has allowed them in this tab.
  void runtime?.sendMessage('allow').catch(() => undefined);
  // "Open in the next column", chosen from the menu a right click on a link brings up: the link
  // opens beside the panel it was pressed in.
  runtime?.onMessage?.addListener((message) => {
    const url = (message as { openBeside?: string } | null)?.openBeside;
    if (!url || !pressed || Date.now() - pressed.at > 5 * 60_000) return;
    window.dispatchEvent(new CustomEvent('rt-open-link', { detail: { from: pressed.from, url } }));
  });
}
