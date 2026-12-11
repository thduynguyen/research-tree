import { useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { placed, projectsInOrder, sessionsInOrder } from '../order';
import type { Project, ProjectGroup, Session, TreeNode } from '../types';
import { IconButton } from './Icon';
import { SessionIcon } from './Sidebar';

const FOLDS_KEY = 'rt.libraryFolds';
/** Stands for "sessions that are in no project", and for the first group of projects, which has no name of its own. */
const NONE = '';
const TRASH = '\0trash';

interface Props {
  groups: ProjectGroup[];
  projects: Project[];
  sessions: Session[];
  /** Deleted sessions that can still be brought back. */
  trash: Session[];
  rootOf: (s: Session) => TreeNode | undefined;
  /** The sessions that have a tab open. */
  open: Set<string>;
  dirty: boolean;
  syncStatus: string;
  pushLabel: string;
  gitReady: boolean;
  onOpen: (sessionId: string) => void;
  /** Opens a project's sessions ('' for those of no project) as a group of tabs. */
  onOpenProject: (projectId: string) => void;
  onNew: (projectId?: string) => void;
  onOpenPdf: (projectId?: string) => void;
  onWeb: (projectId?: string) => void;
  onNewProject: (name: string, groupId?: string) => void;
  onRenameProject: (id: string, name: string) => void;
  onDeleteProject: (id: string) => void;
  onNewGroup: (name: string) => void;
  onRenameGroup: (id: string, name: string) => void;
  onDeleteGroup: (id: string) => void;
  onRename: (sessionId: string, title: string) => void;
  onChange: (sessionId: string, change: Pick<Session, 'favorite' | 'pinned'>) => void;
  onDelete: (sessionId: string) => void;
  onRestore: (sessionId: string) => void;
  /** Clears sessions from the trash for good. */
  onPurge: (sessionIds: string[]) => void;
  /** The groups, in their new order. */
  onArrangeGroups: (ids: string[]) => void;
  /** A group's projects (or those of the first group), in their new order; one of them may come from another group. */
  onArrangeProjects: (groupId: string | undefined, ids: string[]) => void;
  /** A project's sessions (or those of no project), in their new order; one of them may come from elsewhere. */
  onArrangeSessions: (projectId: string | undefined, ids: string[]) => void;
  onPush: () => void;
  onSettings: () => void;
}

type Kind = 'session' | 'project' | 'group';
type Dragged = { kind: Kind; id: string };
type Over = { id: string; kind: Kind; after: boolean };

const sign = (d: string) => (
  <svg className="lib-sign" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
const FOLDER = 'M2 4.5a1 1 0 011-1h3.2l1.5 1.7H13a1 1 0 011 1v5.8a1 1 0 01-1 1H3a1 1 0 01-1-1z';
const TRAY = 'M2.5 9l1.7-5.5h7.6L13.5 9v3.5h-11zM2.5 9h3.2a2.3 2.3 0 004.6 0h3.2';
const BIN = 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5';
const HEART = 'M8 13S2.5 9.7 2.5 6.2A2.7 2.7 0 018 5a2.7 2.7 0 015.5 1.2C13.500 9.700 8 13 8 13z'.replace('13.500 9.700', '13.5 9.7');
const PIN = 'M6 2h4l-.5 4.5L12 9H4l2.5-2.5L6 2zM8 9v5';

/** A small button of a row: a sign that is filled in while what it stands for is on. */
function Mark({ d, on, label, onClick }: { d: string; on?: boolean; label: string; onClick: () => void }) {
  return (
    <button className={on ? 'icon-btn mark on' : 'icon-btn mark'} title={label} aria-label={label} aria-pressed={on} onClick={onClick}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
        <path d={d} />
      </svg>
    </button>
  );
}

/**
 * Every project with its sessions, under the headings the reader has grouped them by, in the
 * reader's own order: to open, make, rename, arrange and remove. A row is dragged to its new
 * place; a session dragged onto a project goes into it, and a project dragged onto a heading goes
 * under it. Sessions of no project are "Unsorted"; deleted ones wait in "Trash".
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
  const fold = (id: string, open: boolean) => setFolds((all) => ({ ...all, [id]: open }));
  const [confirming, setConfirming] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  // What is being named: a new group (''), or a new project under a group ('p:' and the group's id).
  const [naming, setNaming] = useState<{ what: string; value: string } | null>(null);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<Over | null>(null);

  const groups = [...p.groups].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.createdAt - b.createdAt);
  const groupOf = (pr: Project) => (groups.some((g) => g.id === pr.groupId) ? pr.groupId! : NONE);
  const projectsOf = (groupId: string) => projectsInOrder(p.projects.filter((pr) => groupOf(pr) === groupId));
  const projectOf = (s: Session) => (p.projects.some((pr) => pr.id === s.projectId) ? s.projectId! : NONE);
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
      <input autoFocus aria-label={label} value={renaming?.value ?? ''} onChange={(e) => setRenaming({ id, value: e.target.value })} onBlur={() => setRenaming(null)} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
    </form>
  );
  const name = (what: string, label: string, done: (value: string) => void) =>
    naming?.what === what && (
      <form
        className="new-project lib-naming"
        onSubmit={(e) => {
          e.preventDefault();
          if (naming.value.trim()) done(naming.value.trim());
          setNaming(null);
        }}
      >
        <input autoFocus aria-label={label} placeholder={label} value={naming.value} onChange={(e) => setNaming({ what, value: e.target.value })} onBlur={() => !naming.value.trim() && setNaming(null)} onKeyDown={(e) => e.key === 'Escape' && setNaming(null)} />
        <button className="btn primary" type="submit">Add</button>
      </form>
    );

  const start = (what: Dragged) => (e: DragEvent) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', what.id);
    setDragged(what);
  };
  const end = () => {
    setDragged(null);
    setOver(null);
  };
  /**
   * Whether what is dragged may be let go on a row; if so, marks where it would land. A thing goes
   * among its own kind, or into the kind above it: a session into a project (or the trash), a
   * project under a heading.
   */
  const hover = (kind: Kind, id: string) => (e: DragEvent) => {
    if (!dragged || dragged.id === id) return;
    const among = dragged.kind === kind && id !== TRASH && !(kind !== 'session' && id === NONE);
    const into = (dragged.kind === 'session' && kind === 'project') || (dragged.kind === 'project' && kind === 'group');
    if (!among && !into) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const box = e.currentTarget.getBoundingClientRect();
    const after = among ? e.clientY > box.top + box.height / 2 : true;
    if (over?.id !== id || over.kind !== kind || over.after !== after) setOver({ id, kind, after });
  };
  const drop = (kind: Kind, id: string) => (e: DragEvent) => {
    if (!dragged || !over || over.id !== id || over.kind !== kind) return end();
    e.preventDefault();
    const ids = <T extends { id: string }>(list: T[]) => list.map((x) => x.id);
    if (dragged.kind === 'group') p.onArrangeGroups(placed(ids(groups), dragged.id, id, over.after));
    else if (dragged.kind === 'project' && kind === 'group') {
      fold(`g:${id}`, true);
      p.onArrangeProjects(id || undefined, placed(ids(projectsOf(id)), dragged.id));
    } else if (dragged.kind === 'project') {
      const target = p.projects.find((pr) => pr.id === id);
      if (target) p.onArrangeProjects(groupOf(target) || undefined, placed(ids(projectsOf(groupOf(target))), dragged.id, id, over.after));
    } else if (id === TRASH) p.onDelete(dragged.id);
    else if (kind === 'project') {
      fold(id, true);
      p.onArrangeSessions(id || undefined, placed(ids(sessionsOf(id)), dragged.id));
    } else {
      const target = p.sessions.find((s) => s.id === id);
      if (target) p.onArrangeSessions(projectOf(target) || undefined, placed(ids(sessionsOf(projectOf(target))), dragged.id, id, over.after));
    }
    end();
  };
  const mark = (id: string, kind: Kind) => (over?.id !== id || over.kind !== kind || !dragged ? '' : dragged.kind !== kind ? ' drop-into' : over.after ? ' drop-after' : ' drop-before');
  const dragging = (id: string) => (dragged?.id === id ? ' dragging' : '');
  const twisty = (open: boolean, label: string, key: string) => (
    <button className="twisty" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`} onClick={() => fold(key, !open)}>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4.5 2.5L8 6l-3.5 3.5" />
      </svg>
    </button>
  );

  const sessionRow = (s: Session) => (
    <div
      key={s.id}
      className={`tree-row session${dragging(s.id)}${mark(s.id, 'session')}`}
      draggable={renaming?.id !== s.id}
      onDragStart={start({ kind: 'session', id: s.id })}
      onDragEnd={end}
      onDragOver={hover('session', s.id)}
      onDrop={drop('session', s.id)}
    >
      {renaming?.id === s.id ? (
        rename(s.id, 'Session title', (title) => p.onRename(s.id, title))
      ) : (
        <button className="tree-label" title={`${s.title}${s.description ? `\n${s.description}` : ''}${s.source ? `\n${s.source}` : ''}\nDouble-click to rename; drag to move`} onClick={() => p.onOpen(s.id)} onDoubleClick={() => setRenaming({ id: s.id, value: s.title })}>
          <SessionIcon node={p.rootOf(s)} />
          <span className="name">{s.title}</span>
          {p.open.has(s.id) && <span className="open-dot" title="Open in a tab" aria-label="Open in a tab" />}
        </button>
      )}
      <span className={`row-actions${s.favorite ? ' fav' : ''}${s.pinned ? ' pinned' : ''}`}>
        <Mark d={HEART} on={s.favorite} label={s.favorite ? 'A favorite: press to unmark' : 'Mark as a favorite'} onClick={() => p.onChange(s.id, { favorite: !s.favorite })} />
        <Mark d={PIN} on={s.pinned} label={s.pinned ? 'Pinned: opens whenever its project is opened. Press to unpin' : 'Pin: open it whenever its project is opened'} onClick={() => p.onChange(s.id, { pinned: !s.pinned })} />
        <IconButton icon="close" label="Move this session to the trash" onClick={() => p.onDelete(s.id)} />
      </span>
    </div>
  );

  const projectRow = (id: string, label: string, project?: Project) => {
    const sessions = sessionsOf(id);
    const open = folds[id] ?? !project;
    return (
      <section key={id || 'none'} className="lib-project">
        <div
          className={`tree-row project${confirming === id ? ' busy' : ''}${dragging(id)}${mark(id, 'project')}`}
          draggable={!!project && renaming?.id !== id}
          onDragStart={project ? start({ kind: 'project', id }) : undefined}
          onDragEnd={end}
          onDragOver={hover('project', id)}
          onDrop={drop('project', id)}
        >
          {twisty(open, label, id)}
          {project && renaming?.id === id ? (
            rename(id, 'Project name', (value) => p.onRenameProject(id, value))
          ) : (
            <button className="tree-label" title={project ? `${label}\nDouble-click to rename; drag to move` : 'Sessions that are in no project'} onClick={() => fold(id, !open)} onDoubleClick={project ? () => setRenaming({ id, value: label }) : undefined}>
              {sign(project ? FOLDER : TRAY)}
              <span className="name">{label}</span>
              <span className="count">{sessions.length}</span>
            </button>
          )}
          <span className="row-actions">
            {confirming !== id && sessions.length > 0 && (
              <button className="btn" title={`Open ${label} as a group of tabs: its pinned sessions, or all of them when none is pinned`} onClick={() => p.onOpenProject(id)}>
                Open
              </button>
            )}
            {project && confirm(id, `the project ${label}. Its sessions are kept, under Unsorted`, () => p.onDeleteProject(id))}
          </span>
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

  const groupSection = (id: string, label: string, group?: ProjectGroup) => {
    const projects = projectsOf(id);
    const key = `g:${id}`;
    const open = folds[key] ?? true;
    return (
      <section key={key} className="lib-group">
        <div
          className={`lib-heading${confirming === key ? ' busy' : ''}${dragging(id)}${mark(id, 'group')}`}
          draggable={!!group && renaming?.id !== key}
          onDragStart={group ? start({ kind: 'group', id }) : undefined}
          onDragEnd={end}
          onDragOver={hover('group', id)}
          onDrop={drop('group', id)}
        >
          {group && renaming?.id === key ? (
            rename(key, 'Group name', (value) => p.onRenameGroup(id, value))
          ) : (
            <button className="lib-heading-name" aria-expanded={open} title={group ? `${label}\nDouble-click to rename; drag to move` : label} onClick={() => fold(key, !open)} onDoubleClick={group ? () => setRenaming({ id: key, value: label }) : undefined}>
              {label}
            </button>
          )}
          <span className="row-actions">
            {confirming !== key && <IconButton icon="plus" label={`New project in ${label}`} onClick={() => { fold(key, true); setNaming({ what: `p:${id}`, value: '' }); }} />}
            {group && confirm(key, `the group ${label}. Its projects are kept, under Projects`, () => p.onDeleteGroup(id))}
          </span>
        </div>
        {open && projects.map((pr) => projectRow(pr.id, pr.name, pr))}
        {name(`p:${id}`, 'New project name', (value) => p.onNewProject(value, id || undefined))}
      </section>
    );
  };

  const trashOpen = folds[TRASH] ?? false;
  return (
    <aside className="sidebar library">
      <div className="sidebar-head">
        <span className="lib-title">Research Tree</span>
        <button className="btn lib-new" title="A new heading to put projects under" onClick={() => setNaming({ what: '', value: '' })}>
          New group
        </button>
      </div>
      <nav className="sidebar-scroll" aria-label="Projects and sessions">
        {projectRow(NONE, 'Unsorted')}
        {(projectsOf(NONE).length > 0 || groups.length === 0 || naming?.what === 'p:') && groupSection(NONE, 'Projects')}
        {groups.map((g) => groupSection(g.id, g.name, g))}
        {name('', 'New group name', p.onNewGroup)}
        <section className="lib-project lib-trash">
          <div className={`tree-row project${mark(TRASH, 'project')}`} onDragOver={hover('project', TRASH)} onDrop={drop('project', TRASH)}>
            {twisty(trashOpen, 'Trash', TRASH)}
            <button className="tree-label" title="Deleted sessions, kept for 30 days" onClick={() => fold(TRASH, !trashOpen)}>
              {sign(BIN)}
              <span className="name">Trash</span>
              <span className="count">{p.trash.length}</span>
            </button>
            <span className="row-actions">
              {p.trash.length > 0 &&
                (confirming === TRASH ? (
                  <span className="confirm">
                    Empty?
                    <button className="link danger" onClick={() => { setConfirming(null); p.onPurge(p.trash.map((s) => s.id)); }}>Yes</button>
                    <button className="link" onClick={() => setConfirming(null)}>No</button>
                  </span>
                ) : (
                  <button className="btn" title="Clear the trash for good" onClick={() => setConfirming(TRASH)}>Empty</button>
                ))}
            </span>
          </div>
          {trashOpen &&
            p.trash.map((s) => (
              <div key={s.id} className="tree-row session gone">
                <span className="tree-label" title={s.title}>
                  <SessionIcon node={p.rootOf(s)} />
                  <span className="name">{s.title}</span>
                </span>
                <span className="row-actions">
                  <button className="btn" title="Put this session back where it was" onClick={() => p.onRestore(s.id)}>Restore</button>
                  <IconButton icon="close" label="Delete this session for good" onClick={() => p.onPurge([s.id])} />
                </span>
              </div>
            ))}
        </section>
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
