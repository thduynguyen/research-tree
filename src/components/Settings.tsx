import { setTermTheme, termTheme } from './LiveTerminal';
import { setVaultUrl, vaultUrl } from './SitePopup';
import { setSteadyPdf, steadyPdf } from './PdfView';
import { useState } from 'react';
import { cleanUrl, serverExtras, keyedProviders, providers, type Provider } from '../providers';
import { updateSettings, useSettings, type GithubConfig } from '../settings';
import { WEB_AGENTS, isDesktop, setWebAgent, setWebSleep, setWebZoom, webAgent, webSleep, webZoom, layoutReport } from './LiveWeb';

function ProviderCard({ provider }: { provider: Provider }) {
  const settings = useSettings();
  const saved = settings.keys[provider.id] ?? '';
  const [key, setKey] = useState(saved);
  const [status, setStatus] = useState(saved ? `Saved · ${settings.models[provider.id]?.length ?? 0} models` : '');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const value = key.trim();
    if (!value) {
      const keys = { ...settings.keys };
      delete keys[provider.id];
      updateSettings({ keys, models: { ...settings.models, [provider.id]: [] } });
      setStatus('Removed');
      return;
    }
    setBusy(true);
    setStatus('Checking…');
    try {
      const models = await provider.listModels(value);
      updateSettings({
        keys: { ...settings.keys, [provider.id]: value },
        models: { ...settings.models, [provider.id]: models },
      });
      setStatus(`Works · ${models.length} models`);
    } catch (e) {
      setStatus(`Not accepted: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const inputId = `key-${provider.id}`;
  return (
    <div className="card-static">
      <div className="card-head">
        <label htmlFor={inputId}><strong>{provider.label}</strong></label>
        <a href={provider.keyUrl} target="_blank" rel="noopener noreferrer">Get a key</a>
      </div>
      <div className="field-row">
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          value={key}
          placeholder={provider.keyHint}
          onChange={(e) => setKey(e.target.value)}
        />
        <button className="btn primary" disabled={busy} onClick={() => void save()}>Check and save</button>
      </div>
      <div className="status" role="status">{status}</div>
    </div>
  );
}

/** A server the user runs or chooses, addressed by its URL. The key is optional. */
function CustomCard() {
  const settings = useSettings();
  const provider = providers.custom;
  const [url, setUrl] = useState(settings.custom?.url ?? '');
  const [key, setKey] = useState(settings.keys.custom ?? '');
  const [status, setStatus] = useState(settings.custom?.url ? `Saved · ${settings.models.custom?.length ?? 0} models` : '');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const address = cleanUrl(url);
    const keys = { ...settings.keys };
    if (key.trim()) keys.custom = key.trim();
    else delete keys.custom;
    if (!address) {
      delete keys.custom;
      updateSettings({ keys, custom: undefined, models: { ...settings.models, custom: [] } });
      setStatus('Removed');
      return;
    }
    if (!/^https?:\/\//.test(address)) {
      setStatus('The address should start with http:// or https://');
      return;
    }
    setBusy(true);
    setStatus('Checking…');
    const before = { keys: settings.keys, custom: settings.custom };
    // The provider reads the address from settings, so it is saved before the check and put back if the check fails.
    updateSettings({ keys, custom: { url: address } });
    try {
      const models = await provider.listModels(key.trim());
      const { levels, folder } = await serverExtras(address, key.trim());
      updateSettings({ custom: { url: address, levels, folder }, models: { ...settings.models, custom: models } });
      setStatus(`Works · ${models.length} models${levels.length > 1 ? ' · can work in a folder on this computer' : ''}${folder ? ' · sessions are saved there' : ''}`);
    } catch (e) {
      updateSettings(before);
      const message = e instanceof Error ? e.message : String(e);
      setStatus(
        /failed to fetch|networkerror|load failed/i.test(message)
          ? 'No answer. Check that the server is running, that the address is right, that it allows requests from this page, and that the browser was allowed to reach it.'
          : `Not accepted: ${message}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card-static">
      <div className="card-head">
        <strong>{provider.label}</strong>
      </div>
      <div className="field-grid">
        <label htmlFor="custom-url">Address</label>
        <input id="custom-url" value={url} placeholder="http://127.0.0.1:11434/v1" autoComplete="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
        <label htmlFor="custom-key">Key</label>
        <input id="custom-key" type="password" autoComplete="off" value={key} placeholder={provider.keyHint} onChange={(e) => setKey(e.target.value)} />
      </div>
      <div className="field-row">
        <button className="btn primary" disabled={busy} onClick={() => void save()}>Check and save</button>
      </div>
      <div className="status" role="status">{status}</div>
    </div>
  );
}

interface Props {
  onClose: () => void;
  onPull: () => void;
  onPush: () => void;
  syncStatus: string;
}

export function Settings({ onClose, onPull, onPush, syncStatus }: Props) {
  const settings = useSettings();
  const [gh, setGh] = useState<GithubConfig>(settings.github ?? { repo: '', branch: 'main', token: '' });
  const ready = /^[^/\s]+\/[^/\s]+$/.test(gh.repo.trim()) && !!gh.token.trim() && !!gh.branch.trim();

  const saveGh = () => {
    const clean = { repo: gh.repo.trim(), branch: gh.branch.trim(), token: gh.token.trim() };
    updateSettings({ github: ready ? clean : undefined });
    return ready;
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Settings">
        <div className="dialog-head">
          <h2>Settings</h2>
          <button className="btn" onClick={onClose}>Close</button>
        </div>

        <h3>AI keys</h3>
        <p className="hint">
          One provider is enough. Keys stay in this browser and are sent only to that provider; they are never pushed to git.
          Gemini has a free tier, so it is the quickest to start with.
        </p>
        {keyedProviders.map((p) => <ProviderCard key={p.id} provider={p} />)}

        <h3>Your own server</h3>
        <p className="hint">
          For a model running on your own computer (Ollama, LM Studio, llama.cpp) or any other server that speaks the
          OpenAI chat format. Give the address that ends in <code>/v1</code>. The server has to allow requests from this page, and the browser
          may ask once for permission to reach your computer or local network.
        </p>
        <CustomCard />

        {isDesktop && (
          <>
            <h3>Web agent</h3>
            <p className="hint">
              "Ask AI" on a selection opens this agent's own web page beside the passage and asks it about the passage.
              Sign in to the agent once, in any web panel. The app's own chat panel keeps its answers in the session.
            </p>
            <div className="card-static">
              <div className="field-row">
                <label><strong>Troubleshooting</strong></label>
                <button
                  type="button"
                  className="btn"
                  title="Copies how the open agent pages are laid out (element names and sizes, none of their text), to paste to whoever is fixing the app"
                  onClick={(e) => {
                    const button = e.currentTarget;
                    void layoutReport().then((report) => navigator.clipboard.writeText(report)).then(
                      () => (button.textContent = 'Copied'),
                      () => (button.textContent = 'Could not copy'),
                    );
                  }}
                >
                  Copy layout report of open agent panels
                </button>
              </div>
              <div className="field-row">
                <label htmlFor="web-agent"><strong>Ask AI goes to</strong></label>
                <select id="web-agent" defaultValue={webAgent()} onChange={(e) => setWebAgent(e.target.value)}>
                  {Object.entries(WEB_AGENTS).map(([id, a]) => <option key={id} value={id}>{a.name}, on the web</option>)}
                  <option value="chat">The app's own chat panel</option>
                </select>
              </div>
              <div className="field-row">
                <label htmlFor="web-zoom"><strong>Size of pages in web panels</strong></label>
                <select id="web-zoom" defaultValue={String(webZoom())} onChange={(e) => setWebZoom(Number(e.target.value))}>
                  {[0.6, 0.67, 0.75, 0.8, 0.9, 1].map((z) => <option key={z} value={String(z)}>{Math.round(z * 100)}%</option>)}
                </select>
              </div>
              <div className="field-row">
                <label htmlFor="web-sleep"><strong>Put web panels to sleep when out of view for</strong></label>
                <select id="web-sleep" defaultValue={String(webSleep())} onChange={(e) => setWebSleep(Number(e.target.value))}>
                  <option value="5">5 minutes</option>
                  <option value="15">15 minutes</option>
                  <option value="60">1 hour</option>
                  <option value="0">never</option>
                </select>
              </div>
              <div className="hint">
                A sleeping panel's page is unloaded to free memory and loads again when the panel is shown. A page that
                is still changing, such as an agent answering, is left awake.
              </div>
              <div className="field-row">
                <label htmlFor="vault-url"><strong>Bitwarden vault address</strong></label>
                <input id="vault-url" defaultValue={vaultUrl()} spellCheck={false} placeholder="https://vault.bitwarden.com/" onChange={(e) => setVaultUrl(e.target.value)} />
              </div>
              <div className="hint">The shield button in the top row opens this vault in a small window. Change it for the EU vault or a server of your own; it takes effect when the app is next reloaded.</div>
              <div className="hint">Applies to every open web panel at once. Cmd and + or - changes only the panel you are in, until its page next loads.</div>
            </div>
          </>
        )}

        <h3>Reading</h3>
        <div className="card-static">
          <div className="field-row">
            <label htmlFor="pdf-steady"><strong>A zoomed-in PDF, under the trackpad, moves</strong></label>
            <select id="pdf-steady" defaultValue={steadyPdf() ? 'on' : 'off'} onChange={(e) => setSteadyPdf(e.target.value === 'on')}>
              <option value="on">Only up and down</option>
              <option value="off">In any direction</option>
            </select>
          </div>
          <div className="hint">Moving only up and down, the page is moved sideways by the scrollbar under it, or by scrolling with Shift held.</div>
        </div>

        <h3>Terminal</h3>
        <div className="card-static">
          <div className="field-row">
            <label htmlFor="term-theme"><strong>Colours</strong></label>
            <select id="term-theme" defaultValue={termTheme()} onChange={(e) => setTermTheme(e.target.value)}>
              <option value="black">Black</option>
              <option value="app">Same as the app</option>
            </select>
          </div>
        </div>

        <h3>Send pages from your browser</h3>
        <p className="hint">
          A toolbar icon that opens the page or PDF you are on here, to read, highlight and discuss. It also adds
          "Read link in Research Tree" to the right-click menu on links. Reading a web page needs the local helper; PDFs
          with a public link open without it.
        </p>
        <div className="card-static">
          <strong>Install the extension (Chrome, Edge, Brave)</strong>
          <ol className="steps">
            <li>Get the app's source if you do not have it: <code>git clone https://github.com/thduynguyen/research-tree</code></li>
            <li>Open <code>chrome://extensions</code> in a new tab and turn on <strong>Developer mode</strong>, at the top right.</li>
            <li>Choose <strong>Load unpacked</strong> and pick the <code>extension</code> folder inside the source.</li>
            <li>Click the puzzle-piece button in the toolbar and pin <strong>Read in Research Tree</strong>.</li>
            <li>After the extension's files are updated, press the reload arrow on its card in <code>chrome://extensions</code>.</li>
            <li>
              It sends pages to <code>http://127.0.0.1:8765/</code>. If you use the app at another address
              {location.origin.startsWith('http://127.0.0.1:8765') ? '' : <> (this one is <code>{location.origin}/</code>)</>}, right-click the icon,
              choose Options, and enter it.
            </li>
          </ol>
        </div>
        <p className="hint">Without the extension, drag this button to your bookmarks bar; clicking it does the same.</p>
        <p>
          <a
            className="bookmarklet"
            // React refuses to render a script address itself, so it is set on the element.
            ref={(el) => el?.setAttribute('href', `javascript:void(open('${location.origin}${location.pathname}?open='+encodeURIComponent(location.href)))`)}
            onClick={(e) => e.preventDefault()}
          >
            Read in Research Tree
          </a>
        </p>

        <h3>Git sync</h3>
        <p className="hint">
          Keeps all sessions, with their highlights, notes and branches, in a private GitHub repository of yours: one
          folder for each session inside its project's folder, holding <code>session.json</code> and a readable{' '}
          <code>session.md</code>. A repository the local helper kept is read as it is. Create a{' '}
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">
            fine-grained token
          </a>{' '}
          limited to that repository, with Contents set to read and write.
        </p>
        <div className="card-static">
          <div className="field-grid">
            <label htmlFor="gh-repo">Repository</label>
            <input id="gh-repo" value={gh.repo} placeholder="owner/name" onChange={(e) => setGh({ ...gh, repo: e.target.value })} />
            <label htmlFor="gh-branch">Branch</label>
            <input id="gh-branch" value={gh.branch} onChange={(e) => setGh({ ...gh, branch: e.target.value })} />
            <label htmlFor="gh-token">Token</label>
            <input id="gh-token" type="password" autoComplete="off" value={gh.token} placeholder="github_pat_…" onChange={(e) => setGh({ ...gh, token: e.target.value })} />
          </div>
          <div className="field-row">
            <button className="btn" onClick={saveGh}>Save</button>
            <button className="btn" disabled={!ready} onClick={() => saveGh() && onPull()}>Pull</button>
            <button className="btn primary" disabled={!ready} onClick={() => saveGh() && onPush()}>Push</button>
          </div>
          <div className="status" role="status">{syncStatus}</div>
        </div>
      </div>
    </div>
  );
}
