// Research Tree as a desktop app: the same interface in a window of its own, with real browser
// panels inside it. The local helper, which gives the interface its terminal, files and git, is
// started along with the app when it is not already running.
const { app, BrowserWindow, Menu, nativeTheme, session, shell, webContents } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = Number(process.env.RT_BRIDGE_PORT ?? 8765);
const APP_URL = `http://127.0.0.1:${PORT}/`;
const HELPER = process.env.RT_HELPER ?? path.join(os.homedir(), '.config', 'research-tree', 'bridge.mjs');

// Sites refuse sign-in from browsers that say they are embedded. The browser in the panels is a
// real Chromium, so it says so plainly, without the app's own name tacked on.
const plainAgent = (agent) => agent.replace(/\s(Electron|research-tree-desktop)\/\S+/g, '');

const answering = async () => {
  try {
    await fetch(`${APP_URL}v1/research-tree`, { signal: AbortSignal.timeout(1500) });
    return true; // any answer, even "not allowed", means the helper is there
  } catch {
    return false;
  }
};

let helper = null;
async function startHelper() {
  if (await answering()) return true;
  if (!fs.existsSync(HELPER)) return false;
  // The app's own program doubles as the Node that runs the helper, so nothing else need be installed.
  helper = spawn(process.execPath, [HELPER], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    if (await answering()) return true;
    await new Promise((done) => setTimeout(done, 250));
  }
  return false;
}

app.whenReady().then(async () => {
  // The app is light for now, and so are the pages in its panels that follow the system's choice.
  nativeTheme.themeSource = 'light';
  // Sites opened in panels keep their sign-ins between launches, apart from the app's own storage.
  const web = session.fromPartition('persist:web');
  web.setUserAgent(plainAgent(web.getUserAgent()));

  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    title: 'Research Tree',
    // No title bar of its own: the window's buttons sit in the app's top strip, as in a browser.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: 10 } } : {}),
    backgroundColor: '#e6e9ef',
    // Kept running at full speed when covered by another window: replies and terminals carry on.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true, contextIsolation: true, backgroundThrottling: false },
  });
  // The interface was sized for a browser tab. In a window of its own it is shown a little smaller,
  // unless the user has set a zoom of their own (View menu, or Cmd and + or -), which is kept.
  win.webContents.on('did-finish-load', () => {
    if (win.webContents.getZoomFactor() === 1) win.webContents.setZoomFactor(0.9);
  });
  // In full screen the window's buttons are gone, and the room kept for them is given back.
  const mark = (name, on) => win.webContents.executeJavaScript(`document.documentElement.classList.toggle('${name}', ${on})`).catch(() => undefined);
  const fullScreen = (on) => mark('fullscreen', on);
  // The interface is told that the window's buttons sit in its top strip, so that it leaves them room.
  win.webContents.on('did-finish-load', () => mark('inset', process.platform === 'darwin'));
  win.on('enter-full-screen', () => fullScreen(true));
  win.on('leave-full-screen', () => fullScreen(false));
  win.webContents.on('did-finish-load', () => fullScreen(win.isFullScreen()));
  if (await startHelper()) win.loadURL(APP_URL);
  else win.loadFile('missing.html');

  // The menu's own commands, so that they do what a user of this app means by them. Reload reloads
  // the app, wherever the cursor is; without this it reloaded only the page in the panel last
  // clicked in. Zoom changes the page in the web panel being used, or the app's interface when the
  // cursor is not in one.
  const inUse = () => webContents.getFocusedWebContents() ?? win.webContents;
  const zoomBy = (step) => {
    const target = inUse();
    target.setZoomFactor(step === 0 ? (target === win.webContents ? 0.9 : 0.75) : Math.min(3, Math.max(0.3, Math.round((target.getZoomFactor() + step) * 100) / 100)));
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { label: 'Reload Research Tree', accelerator: 'CmdOrCtrl+R', click: () => win.webContents.reload() },
          { label: 'Reload This Web Panel', accelerator: 'CmdOrCtrl+Shift+R', click: () => inUse() !== win.webContents && inUse().reload() },
          { type: 'separator' },
          { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => zoomBy(0.1) },
          { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoomBy(-0.1) },
          { label: 'Reset Zoom', accelerator: 'CmdOrCtrl+0', click: () => zoomBy(0) },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'toggleDevTools' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );

  // A link that asks for a new window opens in the user's own browser. Inside a browser panel a
  // new window (a sign-in pop-up, say) opens within the app, with the same sign-ins.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Saving a page to Raindrop is done in its own small form, signed in as the web panels are.
    if (url.startsWith('https://app.raindrop.io/add?')) return { action: 'allow', overrideBrowserWindowOptions: { width: 460, height: 640, title: 'Save to Raindrop', webPreferences: { partition: 'persist:web' } } };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    contents.setWindowOpenHandler(({ url, disposition }) => {
      // A link that asks for a new tab opens beside its page, as a column: the app is told, and the
      // panel showing that page opens it. A window a page opens for itself (a sign-in) stays a window.
      if (/^https?:/.test(url) && (disposition === 'foreground-tab' || disposition === 'background-tab')) {
        win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('rt-open-link', { detail: ${JSON.stringify({ from: contents.id, url })} }))`).catch(() => undefined);
        return { action: 'deny' };
      }
      if (/^https?:/.test(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 560, height: 720, webPreferences: { partition: 'persist:web' } } };
      return { action: 'deny' };
    });
  });
});

app.on('window-all-closed', () => app.quit());
// A helper this app started ends with it; one that was already running is left alone.
app.on('quit', () => helper?.kill());
