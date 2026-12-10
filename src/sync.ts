import { dumpDb, loadDump, setDirty } from './db';
import { exportFiles, mergeDumps } from './export';
import { INDEX, dumpFromFiles, folderFiles } from './folder';
import type { GithubConfig } from './settings';
import type { DbDump } from './types';

const DB_PATH = 'research-tree/db.json';

function gh(cfg: GithubConfig, path: string, init: RequestInit = {}) {
  return fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
}

async function ghJson<T>(cfg: GithubConfig, path: string, init: RequestInit = {}): Promise<T> {
  const res = await gh(cfg, path, init);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`GitHub ${res.status} on ${path.split('?')[0]}: ${body.message ?? res.statusText}`);
  }
  return res.json();
}

const post = (body: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(body) });

function toBase64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Two layouts are understood. The one written now is the one the local helper keeps in a folder:
// each session a folder of its own inside its project's folder (session.json and a readable
// session.md), and an index. A repository kept that way by the helper, or by this, is one and the
// same. The older layout, everything in research-tree/db.json, is still read, and still written
// to a repository that has only that.

interface Remote {
  dump: DbDump | null;
  layout: 'folders' | 'single';
  /** Each file in the repository that this sync owns, with the name git gives its content. */
  blobs: Map<string, string>;
  head: string | null;
  tree: string | null;
}

const ours = (path: string) => path === INDEX || path.endsWith('/session.json') || path.endsWith('/session.md');
/** What has been read already, by git's name for the content: a file that has not changed is not fetched twice. */
const read = new Map<string, string>();

/** The name git gives a file's content. */
async function blobName(content: string): Promise<string> {
  const body = new TextEncoder().encode(content);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchSingle(cfg: GithubConfig): Promise<DbDump | null> {
  const res = await gh(cfg, `/contents/${DB_PATH}?ref=${encodeURIComponent(cfg.branch)}`, {
    headers: { Accept: 'application/vnd.github.raw+json' },
  });
  if (res.status === 404) return null; // first push, or an empty repo
  if (!res.ok) throw new Error(`GitHub ${res.status} reading ${DB_PATH}`);
  return res.json();
}

async function fetchRemote(cfg: GithubConfig): Promise<Remote> {
  const refRes = await gh(cfg, `/git/ref/heads/${encodeURIComponent(cfg.branch)}`);
  // A repository with no commits has no branch yet.
  if (refRes.status === 404 || refRes.status === 409) return { dump: null, layout: 'folders', blobs: new Map(), head: null, tree: null };
  if (!refRes.ok) throw new Error(`GitHub ${refRes.status} reading the branch "${cfg.branch}" of ${cfg.repo}.`);
  const head = ((await refRes.json()) as { object: { sha: string } }).object.sha;
  const commit = await ghJson<{ tree: { sha: string } }>(cfg, `/git/commits/${head}`);
  const listed = await ghJson<{ tree: { path: string; type: string; sha: string }[]; truncated?: boolean }>(cfg, `/git/trees/${commit.tree.sha}?recursive=1`);
  if (listed.truncated) throw new Error(`${cfg.repo} holds more files than can be listed at once.`);
  const files = listed.tree.filter((e) => e.type === 'blob');
  const blobs = new Map(files.filter((e) => ours(e.path)).map((e) => [e.path, e.sha]));
  if (!blobs.has(INDEX)) {
    const single = files.some((e) => e.path === DB_PATH) ? await fetchSingle(cfg) : null;
    return { dump: single, layout: single ? 'single' : 'folders', blobs, head, tree: commit.tree.sha };
  }
  const wanted = [...blobs].filter(([path]) => path === INDEX || path.endsWith('/session.json'));
  const found: Record<string, string> = {};
  // A few at a time, so that a large collection is not asked for all at once.
  for (let at = 0; at < wanted.length; at += 8) {
    await Promise.all(
      wanted.slice(at, at + 8).map(async ([path, sha]) => {
        if (!read.has(sha)) {
          const res = await gh(cfg, `/git/blobs/${sha}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
          if (!res.ok) throw new Error(`GitHub ${res.status} reading ${path}`);
          read.set(sha, await res.text());
        }
        found[path] = read.get(sha)!;
      }),
    );
  }
  return { dump: dumpFromFiles(found), layout: 'folders', blobs, head, tree: commit.tree.sha };
}

/** Brings in whatever another device pushed. Local unpushed work is kept. */
export async function pull(cfg: GithubConfig): Promise<boolean> {
  const { dump } = await fetchRemote(cfg);
  if (!dump) return false;
  await loadDump(mergeDumps(await dumpDb(), dump));
  return true;
}

/** Merges the remote copy in, then writes the result to the repo as one commit. Nothing is committed when nothing has changed. */
export async function push(cfg: GithubConfig): Promise<void> {
  // Marked as pushed before the work is read, not after it is sent: a change made while this is
  // under way marks it unpushed again, and is not forgotten.
  await setDirty(false);
  try {
    await send(cfg);
  } catch (e) {
    await setDirty(true);
    throw e;
  }
}

async function send(cfg: GithubConfig): Promise<void> {
  let remote = await fetchRemote(cfg);
  const local = await dumpDb();
  const merged = remote.dump ? mergeDumps(local, remote.dump) : local;
  if (remote.dump) await loadDump(merged);

  if (!remote.head) {
    // A repo with no commits has no branch to build on: create the first commit.
    await ghJson(cfg, '/contents/README.md', post({
      message: 'Start Research Tree data',
      content: toBase64('Reading sessions kept by Research Tree: one folder for each, inside its project\'s folder.\n'),
    }, 'PUT'));
    remote = await fetchRemote(cfg);
    if (!remote.head) throw new Error(`Branch "${cfg.branch}" was not found in ${cfg.repo}.`);
  }

  type Entry = { path: string; mode: '100644'; type: 'blob'; content?: string; sha?: null };
  const entries: Entry[] = [];
  if (remote.layout === 'single') {
    for (const [path, content] of Object.entries(exportFiles(merged))) entries.push({ path, mode: '100644', type: 'blob', content });
  } else {
    const files = folderFiles(merged);
    for (const [path, content] of Object.entries(files)) {
      if (remote.blobs.get(path) !== (await blobName(content))) entries.push({ path, mode: '100644', type: 'blob', content });
    }
    // A session that was renamed, moved or deleted leaves its old files behind; they are removed.
    for (const path of remote.blobs.keys()) if (path !== INDEX && !(path in files)) entries.push({ path, mode: '100644', type: 'blob', sha: null });
  }
  if (entries.length) {
    const tree = await ghJson<{ sha: string }>(cfg, '/git/trees', post({ base_tree: remote.tree, tree: entries }));
    const next = await ghJson<{ sha: string }>(cfg, '/git/commits', post({
      message: `Research Tree ${new Date().toISOString()}`,
      tree: tree.sha,
      parents: [remote.head],
    }));
    await ghJson(cfg, `/git/refs/heads/${encodeURIComponent(cfg.branch)}`, post({ sha: next.sha }, 'PATCH'));
  }
}
