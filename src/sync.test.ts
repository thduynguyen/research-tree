import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbDump } from './types';

// The app's database, stood in for by a variable: what this device holds.
let local: DbDump;
const marks: boolean[] = [];
vi.mock('./db', () => ({
  db: {},
  dumpDb: async () => structuredClone(local),
  loadDump: async (dump: DbDump) => void (local = structuredClone(dump)),
  setDirty: async (value: boolean) => void marks.push(value),
}));

import { INDEX, folderFiles } from './folder';
import { pull, push } from './sync';

// A stand-in for GitHub's git API over one branch of one repository.
const blobs = new Map<string, string>();
const trees = new Map<string, Map<string, string>>();
const commits = new Map<string, string>();
let head: string | null;
let fetched: string[];
const name = async (content: string) => {
  const body = new TextEncoder().encode(content);
  const lead = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(lead.length + body.length);
  all.set(lead);
  all.set(body, lead.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
};
let made = 0;
const keep = (files: Map<string, string>) => {
  const id = `tree${++made}`;
  trees.set(id, files);
  return id;
};
const commit = (tree: string) => {
  const id = `commit${++made}`;
  commits.set(id, tree);
  return id;
};
const seed = async (files: Record<string, string>) => {
  const tree = new Map<string, string>();
  for (const [path, content] of Object.entries(files)) {
    blobs.set(await name(content), content);
    tree.set(path, await name(content));
  }
  head = commit(keep(tree));
};
const filesNow = () => Object.fromEntries([...trees.get(commits.get(head!)!)!].map(([path, sha]) => [path, blobs.get(sha)!]));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
  const path = url.replace('https://api.github.com/repos/me/data', '');
  const body = init.body ? JSON.parse(init.body as string) : undefined;
  fetched.push(`${init.method ?? 'GET'} ${path}`);
  if (path.startsWith('/git/ref/heads/')) return head ? json({ object: { sha: head } }) : json({}, 409);
  if (path.startsWith('/git/commits/')) return json({ tree: { sha: commits.get(path.split('/').pop()!) } });
  if (path.startsWith('/git/trees/')) return json({ tree: [...trees.get(path.split('/').pop()!.split('?')[0])!].map(([p, sha]) => ({ path: p, type: 'blob', sha })) });
  if (path.startsWith('/git/blobs/')) return new Response(blobs.get(path.split('/').pop()!)!);
  if (path.startsWith('/contents/') && init.method === 'PUT') {
    await seed({ [path.slice('/contents/'.length)]: atob(body.content) });
    return json({});
  }
  if (path.startsWith('/contents/')) return new Response(blobs.get(trees.get(commits.get(head!)!)!.get(path.slice('/contents/'.length).split('?')[0])!)!);
  if (path === '/git/trees') {
    const next = new Map(trees.get(body.base_tree)!);
    for (const e of body.tree as { path: string; content?: string; sha?: null }[]) {
      if (e.sha === null) next.delete(e.path);
      else {
        blobs.set(await name(e.content!), e.content!);
        next.set(e.path, await name(e.content!));
      }
    }
    return json({ sha: keep(next) });
  }
  if (path === '/git/commits') return json({ sha: commit(body.tree) });
  if (path.startsWith('/git/refs/heads/')) return json({ sha: (head = body.sha) });
  throw new Error(`unexpected ${path}`);
});

const cfg = { repo: 'me/data', branch: 'main', token: 't' };
const empty = (): DbDump => ({ version: 1, projects: [], sessions: [], nodes: [], messages: [], highlights: [] });
const one = (id: string, title: string, at: number, projectId?: string): DbDump => ({
  version: 1,
  projects: projectId ? [{ id: projectId, name: 'Papers', createdAt: 1, updatedAt: 1 }] : [],
  sessions: [{ id: `s-${id}`, title, rootNodeId: `n-${id}`, projectId, createdAt: at, updatedAt: at }],
  nodes: [{ id: `n-${id}`, parentId: null, title, createdAt: at, updatedAt: at }],
  messages: [{ id: `m-${id}`, nodeId: `n-${id}`, role: 'user', content: `about ${title}`, createdAt: at, updatedAt: at }],
  highlights: [{ id: `h-${id}`, nodeId: `n-${id}`, messageId: `m-${id}`, start: 0, end: 5, quote: 'about', color: '#ffd84d', createdAt: at, updatedAt: at }],
});

describe('sync with a GitHub repository, without the helper', () => {
  beforeEach(() => {
    blobs.clear();
    trees.clear();
    commits.clear();
    head = null;
    fetched = [];
    marks.length = 0;
    local = empty();
  });

  it('writes each session as a folder in a repository that had nothing, and reads it back on another device', async () => {
    local = one('a', 'First paper', 10, 'p1');
    await push(cfg);
    const files = filesNow();
    expect(Object.keys(files).sort()).toEqual(['.research-tree/index.json', 'Papers/first-paper-s-a/session.json', 'Papers/first-paper-s-a/session.md', 'README.md'].sort());
    local = empty();
    expect(await pull(cfg)).toBe(true);
    expect(local.sessions.map((s) => s.title)).toEqual(['First paper']);
    expect(local.highlights).toHaveLength(1);
    expect(local.messages?.[0].content).toBe('about First paper');
  });

  it('reads a repository kept by the helper, adds to it, and leaves files that are not its own alone', async () => {
    const theirs = one('a', 'First paper', 10, 'p1');
    await seed({ ...folderFiles(theirs), '.gitignore': '*.pdf\n', 'Papers/code/main.py': 'print(1)\n' });
    local = one('b', 'Second paper', 20);
    await push(cfg);
    const files = filesNow();
    expect(files['.gitignore']).toBe('*.pdf\n');
    expect(files['Papers/code/main.py']).toBe('print(1)\n');
    expect(Object.keys(files).filter((p) => p.endsWith('/session.json')).sort()).toEqual(['Inbox/second-paper-s-b/session.json', 'Papers/first-paper-s-a/session.json']);
    // This device now has both, and the files are what the helper itself would write.
    expect(local.sessions).toHaveLength(2);
    expect(files[INDEX]).toBe(folderFiles(local)[INDEX]);
  });

  it('commits nothing when nothing has changed, and does not fetch unchanged files twice', async () => {
    local = one('a', 'First paper', 10);
    await push(cfg);
    const before = head;
    fetched = [];
    await push(cfg);
    expect(head).toBe(before);
    expect(fetched.filter((f) => f.startsWith('POST') || f.startsWith('PATCH'))).toEqual([]);
    const again = fetched.filter((f) => f.includes('/git/blobs/')).length;
    fetched = [];
    await pull(cfg);
    expect(fetched.filter((f) => f.includes('/git/blobs/')).length).toBe(0);
    expect(again).toBeLessThanOrEqual(2);
  });

  it('removes the files of a session that was deleted or renamed, and only those', async () => {
    local = { ...one('a', 'First paper', 10), sessions: [...one('a', 'First paper', 10).sessions, ...one('b', 'Second paper', 20).sessions], nodes: [...one('a', 'First paper', 10).nodes, ...one('b', 'Second paper', 20).nodes] };
    await push(cfg);
    expect(Object.keys(filesNow()).filter((p) => p.endsWith('session.json'))).toHaveLength(2);
    local = { ...local, sessions: local.sessions.map((s) => (s.id === 's-b' ? { ...s, deleted: true, updatedAt: 99 } : s)) };
    await push(cfg);
    expect(Object.keys(filesNow()).filter((p) => p.endsWith('session.json'))).toEqual(['Inbox/first-paper-s-a/session.json']);
    expect(filesNow()['README.md']).toBeDefined();
  });

  it('still reads and writes a repository that holds only the older single file', async () => {
    await seed({ 'research-tree/db.json': JSON.stringify(one('a', 'First paper', 10)) });
    expect(await pull(cfg)).toBe(true);
    expect(local.sessions).toHaveLength(1);
    await push(cfg);
    expect(JSON.parse(filesNow()['research-tree/db.json']).sessions).toHaveLength(1);
    expect(filesNow()[INDEX]).toBeUndefined();
  });

  it('marks the work as pushed before sending it, and as unpushed again if sending fails', async () => {
    local = one('a', 'First paper', 10);
    await push(cfg);
    expect(marks).toEqual([false]);
    marks.length = 0;
    local = one('b', 'Second paper', 20);
    await expect(push({ ...cfg, repo: 'me/other' })).rejects.toThrow();
    expect(marks).toEqual([false, true]);
  });
});
