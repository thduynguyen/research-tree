import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Project, Session, TreeNode } from '../types';
import { useWorkspace } from '../workspace';
import { IconButton } from './Icon';

const FOLDS_KEY = 'rt.folds';
/** The value standing for "sessions that are in no project". */
const NONE = '';

/** Which rows the user has opened or closed by hand; other rows use their default. */
function useFolds() {
  const [folds, setFolds] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}');
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(FOLDS_KEY, JSON.stringify(folds));
    } catch {
      // Folding then lasts for this tab only.
    }
  }, [folds]);
  return {
    isOpen: (id: string, fallback: boolean) => folds[id] ?? fallback,
    set: (id: string, open: boolean) => setFolds((all) => ({ ...all, [id]: open })),
  };
}
type Folds = ReturnType<typeof useFolds>;

function Twisty({ open, label, onToggle }: { open: boolean; label: string; onToggle: () => void }) {
  return (
    <button className="twisty" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`} onClick={onToggle}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4.5 2.5L8 6l-3.5 3.5" />
      </svg>
    </button>
  );
}

/**
 * A branch and, when unfolded, the branches under it. Unfolding only shows
 * what is there; it selects nothing. Clicking the name goes to the branch,
 * opening its session first when that is not the one on screen.
 */
function Branch({ node, depth, session, folds }: { node: TreeNode; depth: number; session: Session; folds: Folds }) {
  const ws = useWorkspace();
  const inOpenSession = session.id === ws.session.id;
  const kids = ws.idx.childrenOf.get(node.id) ?? [];
  const onLine = inOpenSession && ws.trail.some((n) => n.id === node.id);
  const current = inOpenSession && ws.focus?.id === node.id;
  // Unless folded by hand, the line being read is open and the rest is closed.
  const open = folds.isOpen(`${session.id}:${node.id}`, onLine);
  // Questions asked in a conversation. A note or a PDF has no number.
  const asked = node.note !== undefined || node.doc ? null : (ws.idx.messagesOf.get(node.id) ?? []).filter((m) => m.role === 'user').length;
  return (
    <>
      <div className={`tree-row${onLine ? ' on-line' : ''}${current ? ' current' : ''}`} style={{ paddingLeft: depth * 14 }}>
        {kids.length > 0 ? (
          <Twisty open={open} label={node.title} onToggle={() => folds.set(`${session.id}:${node.id}`, !open)} />
        ) : (
          <span className="twisty-gap" />
        )}
        <button
          className="tree-label"
          aria-current={current ? 'true' : undefined}
          onClick={() => (inOpenSession ? ws.select(node.id) : ws.openSession(session.id, node.id))}
        >
          <span className="name">“{node.title}”</span>
          {asked !== null && (
            <span className="count" title={asked === 1 ? '1 question asked' : `${asked} questions asked`}>{asked}</span>
          )}
        </button>
      </div>
      {open && kids.map((k) => <Branch key={k.id} node={k} depth={depth + 1} session={session} folds={folds} />)}
    </>
  );
}

interface Props {
  pinned: boolean;
  peek: boolean;
  dirty: boolean;
  syncStatus: string;
  pushLabel: string;
  gitReady: boolean;
  projects: Project[];
  onPin: (pinned: boolean) => void;
  onPeek: (peek: boolean) => void;
  onNew: (projectId?: string) => void;
  onOpenPdf: (projectId?: string) => void;
  /** Clones a repository and opens its code; absent when no local server keeps a folder. */
  onCode?: (projectId?: string) => void;
  /** Opens a browser panel; absent when no local server can fetch pages. */
  onBrowser?: (projectId?: string) => void;
  /** Opens the project's folder in VS Code; absent without a local server. */
  onVsCode?: (projectId?: string) => void;
  /** Opens a terminal in the project's folder; absent when no local server offers one. */
  onTerminal?: (projectId?: string) => void;
  /** Opens the project's sessions as a group of tabs, as it was last left; only where sessions are one to a tab. */
  onOpenProject?: (projectId: string) => void;
  /** Home, the page that is only this list: it has no panel to pin or hide. */
  home?: boolean;
  /** Creates the project and returns its id. */
  onNewProject: (name: string) => string;
  onMoveSession: (sessionId: string, projectId?: string) => void;
  onRename: (sessionId: string, title: string) => void;
  onDeleteProject: (id: string) => void;
  onDelete: (id: string) => void;
  onPush: () => void;
  onSettings: () => void;
}

const glyphs = {
  page: <path d="M4 2.5h5.5L12 5v8.5H4zM9.5 2.5V5H12M6 8h4M6 10.5h4" strokeLinejoin="round" />,
  chat: <path d="M2.5 3.5h11v7H8l-3 2.5v-2.5H2.5z" strokeLinejoin="round" />,
  code: <path d="M6 4.5L2.5 8 6 11.5M10 4.5L13.5 8 10 11.5" strokeLinejoin="round" />,
  terminal: <path d="M2.5 3h11v10h-11zM5 6.5L7 8 5 9.5M8.5 10h2.5" strokeLinejoin="round" />,
  globe: <path d="M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2.5 8h11M8 2.5c-3 3-3 8 0 11M8 2.5c3 3 3 8 0 11" />,
};

/** What a session starts on, at a glance: its site's own icon for a web page, else a sign for its kind. */
function SessionIcon({ node }: { node?: TreeNode }) {
  const [failed, setFailed] = useState(false);
  let site = '';
  try {
    if (node?.web?.url) site = new URL(node.web.url).origin;
  } catch {
    // No address yet.
  }
  if (site.startsWith('http') && !failed) return <img className="session-icon" alt="" src={`${site}/favicon.ico`} onError={() => setFailed(true)} />;
  const kind = node?.web ? 'globe' : node?.doc ? 'page' : node?.code ? 'code' : node?.terminal !== undefined ? 'terminal' : 'chat';
  return (
    <svg className="session-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
      {glyphs[kind]}
    </svg>
  );
}

/**
 * One project at a time: its sessions, each unfolding into its branches. The
 * header names the project and switches between projects. Pinned, the panel
 * is a normal column. Unpinned, it shrinks to a rail and slides out over the
 * panes while the pointer is on it.
 */
export function Sidebar(p: Props) {
  const ws = useWorkspace();
  const folds = useFolds();
  const leave = useRef(0);
  const enter = useRef(0);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  // The session whose title is being typed over, after a double click on it.
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  // The "move to project" menu: which session's is open, and whether it is on its new-project field.
  const [movingId, setMovingId] = useState<string | null>(null);
  const [moving, setMovingMode] = useState<'closed' | 'list' | 'new'>('closed');
  const setMoving = (mode: 'closed' | 'list' | 'new', id?: string) => {
    setMovingMode(mode);
    setMovingId(mode === 'closed' ? null : id ?? movingId);
  };
  const [moveName, setMoveName] = useState('');
  const moveRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (moving === 'closed') return;
    const dismiss = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !moveRef.current?.contains(e.target as Node)) setMoving('closed');
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', dismiss);
    };
  }, [moving]);
  const shown = p.pinned || p.peek;

  const projects = [...p.projects].sort((a, b) => a.name.localeCompare(b.name));
  const projectOf = (s: Session) => (projects.some((pr) => pr.id === s.projectId) ? s.projectId! : NONE);

  // The panel shows the project of the session on screen, and follows it when
  // that changes. Picking another project in the header only changes the list.
  const [projectId, setProjectId] = useState(() => projectOf(ws.session));
  const home = projectOf(ws.session);
  useEffect(() => setProjectId(home), [ws.session.id, home]);
  const project = projects.find((pr) => pr.id === projectId);
  const shownId = project ? project.id : NONE;
  const projectName = project?.name ?? 'No project';

  const sessions = ws.sessions
    .filter((s) => !s.deleted && projectOf(s) === shownId)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const confirm = (id: string, what: string, onYes: () => void): ReactNode =>
    confirming === id ? (
      <span className="confirm">
        Delete?
        <button className="link danger" onClick={() => { setConfirming(null); onYes(); }}>Yes</button>
        <button className="link" onClick={() => setConfirming(null)}>No</button>
      </span>
    ) : (
      <IconButton icon="close" label={`Delete ${what}`} onClick={() => setConfirming(id)} />
    );

  const sessionRow = (s: Session) => {
    const current = s.id === ws.session.id;
    const kids = ws.idx.childrenOf.get(s.rootNodeId) ?? [];
    const open = folds.isOpen(s.id, current);
    return (
      <div key={s.id}>
        <div className={`tree-row session${current ? ' current' : ''}${movingId === s.id || confirming === s.id ? ' busy' : ''}`}>
          {kids.length > 0 ? (
            <Twisty open={open} label={s.title} onToggle={() => folds.set(s.id, !open)} />
          ) : (
            <span className="twisty-gap" />
          )}
          {renaming?.id === s.id ? (
            <form
              className="rename"
              onSubmit={(e) => {
                e.preventDefault();
                if (renaming.value.trim()) p.onRename(s.id, renaming.value.trim());
                setRenaming(null);
              }}
            >
              <input
                autoFocus
                aria-label="Session title"
                value={renaming.value}
                onChange={(e) => setRenaming({ id: s.id, value: e.target.value })}
                onBlur={() => setRenaming(null)}
                onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
              />
            </form>
          ) : (
            <button
              className="tree-label"
              aria-current={current ? 'true' : undefined}
              title={`${s.title}\nDouble-click to rename`}
              onClick={() => (current ? ws.select(s.rootNodeId) : ws.openSession(s.id))}
              onDoubleClick={() => setRenaming({ id: s.id, value: s.title })}
            >
              <SessionIcon node={ws.idx.byId.get(s.rootNodeId)} />
              <span className="name">{s.title}</span>
            </button>
          )}
          <span className="row-actions">
          {confirming !== s.id && (
            <div className="move" ref={movingId === s.id ? moveRef : undefined}>
              <IconButton
                icon="popout"
                pressed={movingId === s.id}
                label="Move this session to a project"
                onClick={() => {
                  setMoveName('');
                  setMoving(movingId === s.id ? 'closed' : 'list', s.id);
                }}
              />
              {movingId === s.id && moving !== 'closed' && (
                <div className="move-menu" role="menu" aria-label="Move this session to">
                  {moving === 'new' ? (
                    <form
                      className="new-project"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (moveName.trim()) p.onMoveSession(s.id, p.onNewProject(moveName.trim()));
                        setMoving('closed');
                      }}
                    >
                      <input
                        autoFocus
                        aria-label="New project name"
                        placeholder="New project name"
                        value={moveName}
                        onChange={(e) => setMoveName(e.target.value)}
                      />
                      <button className="btn primary" type="submit">Move</button>
                    </form>
                  ) : (
                    <>
                      <button role="menuitem" className="move-item new" onClick={() => setMoving('new')}>
                        New project…
                      </button>
                      {projects
                        .filter((pr) => pr.id !== projectOf(s))
                        .map((pr) => (
                          <button
                            key={pr.id}
                            role="menuitem"
                            className="move-item"
                            onClick={() => {
                              setMoving('closed');
                              p.onMoveSession(s.id, pr.id);
                            }}
                          >
                            {pr.name}
                          </button>
                        ))}
                      {projectOf(s) !== NONE && (
                        <button
                          role="menuitem"
                          className="move-item"
                          onClick={() => {
                            setMoving('closed');
                            p.onMoveSession(s.id, undefined);
                          }}
                        >
                          No project
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {confirm(s.id, 'this session', () => p.onDelete(s.id))}
          </span>
        </div>
        {open && kids.map((k) => <Branch key={k.id} node={k} depth={1} session={s} folds={folds} />)}
      </div>
    );
  };

  return (
    <aside
      className={`sidebar${shown ? '' : ' rail-only'}${!p.pinned && p.peek ? ' floating' : ''}`}
      onMouseEnter={() => {
        clearTimeout(leave.current);
        // Not at once: the icons of the folded list can be pressed, or passed over, without it opening.
        if (!p.pinned && !p.peek) enter.current = window.setTimeout(() => p.onPeek(true), 600);
      }}
      onMouseLeave={() => {
        clearTimeout(enter.current);
        if (!p.pinned) leave.current = window.setTimeout(() => p.onPeek(false), 250);
      }}
    >
      {!shown && (
        // Folded: one icon for each session, as a browser's folded tabs. The rest of the strip opens the list.
        <>
          <div className="rail-head">
            <IconButton icon="pin" label={`Keep the list of sessions open (${projectName})`} onClick={() => p.onPin(true)} />
          </div>
          <nav className="rail-list" aria-label={`Sessions in ${projectName}`}>
            {sessions.map((s) => (
              <button
                key={s.id}
                className={s.id === ws.session.id ? 'rail-item current' : 'rail-item'}
                title={s.title}
                aria-label={s.title}
                aria-current={s.id === ws.session.id ? 'true' : undefined}
                onClick={() => (s.id === ws.session.id ? ws.select(s.rootNodeId) : ws.openSession(s.id))}
              >
                <SessionIcon node={ws.idx.byId.get(s.rootNodeId)} />
              </button>
            ))}
            <button className="rail-item" title="New session" aria-label="New session" onClick={() => p.onNew(project?.id)}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M8 3.5v9M3.5 8h9" /></svg>
            </button>
          </nav>
          <button className="rail" aria-label={`Show the sessions of ${projectName}`} onClick={() => p.onPeek(true)} />
        </>
      )}
      {shown && (
        <>
          <div className="sidebar-head">
            {naming === null ? (
              <>
                <select
                  className="project-select"
                  aria-label="Project"
                  title="Switch project"
                  value={shownId}
                  onChange={(e) => {
                    setConfirming(null);
                    setProjectId(e.target.value);
                  }}
                >
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>{pr.name}</option>
                  ))}
                  <option value={NONE}>No project</option>
                </select>
                {confirming !== shownId && <IconButton icon="plus" label="New project" onClick={() => setNaming('')} />}
                {project && p.onOpenProject && confirming !== shownId && (
                  <button className="btn" title={`Open ${project.name} as a group of tabs, as it was last left`} onClick={() => p.onOpenProject?.(project.id)}>
                    Open
                  </button>
                )}
                {project && confirm(project.id, `the project ${project.name}. Its sessions are kept, under No project`, () => p.onDeleteProject(project.id))}
                {!p.home && <IconButton
                  icon="pin"
                  pressed={p.pinned}
                  label={p.pinned ? 'Unpin: hide this panel until the pointer is on its edge' : 'Pin: keep this panel open'}
                  onClick={() => p.onPin(!p.pinned)}
                />}
              </>
            ) : (
              <form
                className="new-project"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (naming.trim()) setProjectId(p.onNewProject(naming.trim()));
                  setNaming(null);
                }}
              >
                <input
                  autoFocus
                  aria-label="New project name"
                  placeholder="New project name"
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
                />
                <button className="btn primary" type="submit">Add</button>
              </form>
            )}
          </div>

          <nav className="sidebar-scroll" aria-label={`Sessions in ${projectName}`}>
            {sessions.map(sessionRow)}
            <button className="tree-row new-session" onClick={() => p.onNew(project?.id)}>
              <span className="twisty-gap" aria-hidden="true">+</span>
              <span className="tree-label">New session</span>
            </button>
            <button className="tree-row new-session" onClick={() => p.onOpenPdf(project?.id)}>
              <span className="twisty-gap" aria-hidden="true">+</span>
              <span className="tree-label">Open a PDF</span>
            </button>
            {p.onCode && (
              <button className="tree-row new-session" onClick={() => p.onCode!(project?.id)}>
                <span className="twisty-gap" aria-hidden="true">+</span>
                <span className="tree-label">Code</span>
              </button>
            )}
            {p.onBrowser && (
              <button className="tree-row new-session" onClick={() => p.onBrowser!(project?.id)}>
                <span className="twisty-gap" aria-hidden="true">+</span>
                <span className="tree-label">Web page</span>
              </button>
            )}
            {p.onTerminal && (
              <button className="tree-row new-session" onClick={() => p.onTerminal!(project?.id)}>
                <span className="twisty-gap" aria-hidden="true">+</span>
                <span className="tree-label">Terminal</span>
              </button>
            )}
          </nav>

          <div className="sidebar-foot">
            {p.gitReady ? (
              <button className="btn" onClick={p.onPush}>
                {p.pushLabel}{p.dirty && <span className="dot" aria-label="unpushed changes" />}
              </button>
            ) : (
              <button className="btn" onClick={p.onSettings}>Set up git sync</button>
            )}
            <button className="btn" onClick={p.onSettings}>Settings</button>
            {p.onVsCode && <button className="btn" title="Open this project's folder in VS Code" onClick={() => p.onVsCode!(project?.id)}>Open in VS Code</button>}
            <div className="status" role="status">
              {p.syncStatus || (p.dirty ? 'Saved on this device. Not pushed yet.' : 'Saved on this device.')}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
