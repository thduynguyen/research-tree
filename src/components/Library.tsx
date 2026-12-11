import { useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { placed, projectsInOrder, sessionsInOrder } from '../order';
import type { Project, Session, TreeNode } from '../types';
import { IconButton } from './Icon';
import { SessionIcon } from './Sidebar';

const FOLDS_KEY = 'rt.libraryFolds';
/** Stands for "sessions that are in no project". */
const NONE = '';

interface Props {
  projects: Project[];
  sessions: Session[];
  rootOf: (s: Session) => TreeNode | undefined;
  /** The sessions that have a tab open. */
  open: Set<string>;
  dirty: boolean;
  syncStatus: string;
  pushLabel: string;
  gitReady: boolean;
  onOpen: (sessionId: string) => void;
  onOpenProject: (projectId: string) => void;
  onNew: (projectId?: string) => void;
  onOpenPdf: (projectId?: string) => void;
  onWeb: (projectId?: string) => void;
  onNewProject: (name: string) => string;
  onRenameProject: (id: string, name: string) => void;
  onDeleteProject: (id: string) => void;
  onRename: (sessionId: string, title: string) => void;
  onDelete: (sessionId: string) => void;
  /** The projects, in their new order. */
  onArrangeProjects: (ids: string[]) => void;
  /** A project's sessions (or those of no project), in their new order; one of them may come from elsewhere. */
  onArrangeSessions: (projectId: string | undefined, ids: string[]) => void;
  onPush: () => void;
  onSettings: () => void;
}

type Dragged = { kind: 'session' | 'project'; id: string };
type Over = { id: string; after: boolean };

/**
 * Every project with its sessions, in the reader's own order: to open, make, rename, arrange and
 * remove. A row is dragged to its new place; a session dragged onto a project goes into it.
 */
export function Library(p: Props) {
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
      // Folding then lasts for this page only.
    }
  }, [folds]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<Over | null>(null);

  const projects = projectsInOrder(p.projects);
  const projectOf = (s: Session) => (projects.some((pr) => pr.id === s.projectId) ? s.projectId! : NONE);
  const sessionsOf = (projectId: string) => sessionsInOrder(p.sessions.filter((s) => projectOf(s) === projectId));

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

  const rename = (id: string, label: string, done: (value: string) => void) => (
    <form
      className="rename"
      onSubmit={(e) => {
        e.preventDefault();
        if (renaming?.value.trim()) done(renaming.value.trim());
        setRenaming(null);
      }}
    >
      <input
        autoFocus
        aria-label={label}
        value={renaming?.value ?? ''}
        onChange={(e) => setRenaming({ id, value: e.target.value })}
        onBlur={() => setRenaming(null)}
        onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
      />
    </form>
  );

  const start = (what: Dragged) => (e: DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', what.id);
    setDragged(what);
  };
  const end = () => {
    setDragged(null);
    setOver(null);
  };
  /** Whether what is dragged may be let go on a row of this kind; and, if so, marks where it would land. */
  const hover = (kind: 'session' | 'project', id: string) => (e: DragEvent) => {
    if (!dragged || dragged.id === id) return;
    // A project goes among projects; a session goes among sessions, or onto a project.
    if (dragged.kind === 'project' && (kind !== 'project' || id === NONE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const box = e.currentTarget.getBoundingClientRect();
    const after = dragged.kind === kind ? e.clientY > box.top + box.height / 2 : true;
    if (over?.id !== id || over.after !== after) setOver({ id, after });
  };
  const drop = (kind: 'session' | 'project', id: string) => (e: DragEvent) => {
    if (!dragged || !over || over.id !== id) return end();
    e.preventDefault();
    if (dragged.kind === 'project') {
      p.onArrangeProjects(placed(projects.map((pr) => pr.id), dragged.id, id, over.after));
    } else if (kind === 'project') {
      // Onto a project: its first session.
      setFolds((all) => ({ ...all, [id]: true }));
      p.onArrangeSessions(id || undefined, placed(sessionsOf(id).map((s) => s.id), dragged.id));
    } else {
      const target = p.sessions.find((s) => s.id === id);
      if (target) {
        const home = projectOf(target);
        p.onArrangeSessions(home || undefined, placed(sessionsOf(home).map((s) => s.id), dragged.id, id, over.after));
      }
    }
    end();
  };
  const mark = (id: string, kind: 'session' | 'project') =>
    over?.id !== id || !dragged ? '' : dragged.kind !== kind ? ' drop-into' : over.after ? ' drop-after' : ' drop-before';

  const sessionRow = (s: Session) => (
    <div
      key={s.id}
      className={`tree-row session${confirming === s.id ? ' busy' : ''}${dragged?.id === s.id ? ' dragging' : ''}${mark(s.id, 'session')}`}
      draggable={renaming?.id !== s.id}
      onDragStart={start({ kind: 'session', id: s.id })}
      onDragEnd={end}
      onDragOver={hover('session', s.id)}
      onDrop={drop('session', s.id)}
    >
      <span className="twisty-gap" />
      {renaming?.id === s.id ? (
        rename(s.id, 'Session title', (title) => p.onRename(s.id, title))
      ) : (
        <button className="tree-label" title={`${s.title}${s.description ? `\n${s.description}` : ''}${s.source ? `\n${s.source}` : ''}\nDouble-click to rename; drag to move`} onClick={() => p.onOpen(s.id)} onDoubleClick={() => setRenaming({ id: s.id, value: s.title })}>
          <SessionIcon node={p.rootOf(s)} />
          <span className="name">{s.title}</span>
          {p.open.has(s.id) && <span className="open-dot" title="Open in a tab" aria-label="Open in a tab" />}
        </button>
      )}
      <span className="row-actions">{confirm(s.id, 'this session', () => p.onDelete(s.id))}</span>
    </div>
  );

  const group = (id: string, name: string, project?: Project) => {
    const sessions = sessionsOf(id);
    const open = folds[id] ?? true;
    return (
      <section key={id || 'none'} className="lib-project">
        <div
          className={`tree-row project${confirming === id ? ' busy' : ''}${dragged?.id === id ? ' dragging' : ''}${mark(id, 'project')}`}
          draggable={!!project && renaming?.id !== id}
          onDragStart={project ? start({ kind: 'project', id }) : undefined}
          onDragEnd={end}
          onDragOver={hover('project', id)}
          onDrop={drop('project', id)}
        >
          <button className="twisty" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`} onClick={() => setFolds((all) => ({ ...all, [id]: !open }))}>
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4.5 2.5L8 6l-3.5 3.5" />
            </svg>
          </button>
          {project && renaming?.id === id ? (
            rename(id, 'Project name', (value) => p.onRenameProject(id, value))
          ) : (
            <button
              className="tree-label"
              title={project ? `${name}\nDouble-click to rename; drag to move` : 'Sessions that are in no project'}
              onClick={() => setFolds((all) => ({ ...all, [id]: !open }))}
              onDoubleClick={project ? () => setRenaming({ id, value: name }) : undefined}
            >
              <span className="name">{name}</span>
              <span className="count">{sessions.length}</span>
            </button>
          )}
          {confirming !== id && sessions.length > 0 && (
            <button className="btn open-all" title={`Open every session of ${name}, each in its tab, as a group of tabs`} onClick={() => p.onOpenProject(id)}>
              Open
            </button>
          )}
          {project && <span className="row-actions">{confirm(id, `the project ${name}. Its sessions are kept, under No project`, () => p.onDeleteProject(id))}</span>}
        </div>
        {open && sessions.map(sessionRow)}
        {open && (
          <div className="lib-add">
            <span aria-hidden="true">+</span>
            <button className="link" onClick={() => p.onNew(id || undefined)}>Session</button>
            <button className="link" onClick={() => p.onOpenPdf(id || undefined)}>PDF</button>
            <button className="link" onClick={() => p.onWeb(id || undefined)}>Web page</button>
          </div>
        )}
      </section>
    );
  };

  return (
    <aside className="sidebar library">
      <div className="sidebar-head">
        {naming === null ? (
          <>
            <span className="lib-title">Projects and sessions</span>
            <IconButton icon="plus" label="New project" onClick={() => setNaming('')} />
          </>
        ) : (
          <form
            className="new-project"
            onSubmit={(e) => {
              e.preventDefault();
              if (naming.trim()) p.onNewProject(naming.trim());
              setNaming(null);
            }}
          >
            <input autoFocus aria-label="New project name" placeholder="New project name" value={naming} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setNaming(null)} />
            <button className="btn primary" type="submit">Add</button>
          </form>
        )}
      </div>
      <nav className="sidebar-scroll" aria-label="Projects and sessions">
        {projects.map((pr) => group(pr.id, pr.name, pr))}
        {group(NONE, 'No project')}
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
        <div className="status" role="status">
          {p.syncStatus || (p.dirty ? 'Saved on this device. Not pushed yet.' : 'Saved on this device.')}
        </div>
      </div>
    </aside>
  );
}
