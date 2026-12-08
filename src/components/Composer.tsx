import { useEffect, useRef, useState } from 'react';
import { answerApproval, fileOf, isBusy, pendingApproval, queueMessage, queuedFor, replyInProgress, sendMessage, steer, stop, unqueue, useLive } from '../chat';
import type { Approval } from '../providers';
import { lineDiff } from '../text';
import { slashCommands } from '../folder';
import { realProviders } from '../providers';
import { DEMO_MODEL, defaultModel, isReady, useSettings } from '../settings';
import type { DocScope, ModelRef, ProviderId, TreeNode } from '../types';
import { useWorkspace } from '../workspace';

const encode = (m: ModelRef) => `${m.provider}|${m.model}`;
const decode = (v: string): ModelRef => {
  const i = v.indexOf('|');
  return { provider: v.slice(0, i) as ProviderId, model: v.slice(i + 1) };
};

/** A line of text in which `code` is set as code. */
function MessageText({ text }: { text: string }) {
  return (
    <div className="approval-what">
      {text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}
    </div>
  );
}

/** What a step would do, shown as it would change the file when it is a change to one; otherwise the request as given. */
function Change({ approval }: { approval: Approval }) {
  const { tool, input } = approval;
  const text = (key: string) => (typeof input?.[key] === 'string' ? (input[key] as string) : '');
  const pieces =
    tool === 'Edit'
      ? [{ before: text('old_string'), after: text('new_string') }]
      : tool === 'MultiEdit' && Array.isArray(input?.edits)
        ? (input.edits as Record<string, unknown>[]).map((e) => ({ before: String(e.old_string ?? ''), after: String(e.new_string ?? '') }))
        : tool === 'Write'
          ? [{ before: '', after: text('content') }]
          : null;
  if (!pieces) {
    return (
      <details>
        <summary>Details</summary>
        <pre>{approval.detail}</pre>
      </details>
    );
  }
  return (
    <div className="diff" aria-label="Proposed change">
      {tool === 'Write' && <div className="diff-note">The whole file would be written as below.</div>}
      {pieces.map((piece, i) => (
        <pre key={i}>
          {lineDiff(piece.before, piece.after).map((line, n) => (
            <span key={n} className={line.kind}>
              {line.kind === 'add' ? '+ ' : line.kind === 'drop' ? '- ' : '  '}
              {line.text}
              {'\n'}
            </span>
          ))}
        </pre>
      ))}
    </div>
  );
}

// Said in turn while the model works, so that a long wait visibly moves.
const WORKING = ['Working', 'Thinking it through', 'Reading', 'Putting it together', 'Still at it', 'Checking details', 'Making progress', 'Almost certainly not stuck'];

/** Shown while a reply is on its way: that the model is working, on what if known, and for how long. */
function Working({ nodeId }: { nodeId: string }) {
  const reply = replyInProgress(nodeId);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!reply) return null;
  const seconds = Math.max(0, Math.round((Date.now() - reply.startedAt) / 1000));
  const phrase = WORKING[Math.floor(seconds / 6) % WORKING.length];
  return (
    <div className="working-line" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="working-what">{reply.approval ? 'Waiting for your answer' : reply.status ?? `${phrase}…`}</span>
      <span className="working-time">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
    </div>
  );
}

const ACCESS: Record<string, string> = {
  ask: 'answer only',
  read: 'may read the project folder',
  approve: 'may change files and run commands, asking first',
  safe: 'may change files and run commands, asking before risky ones',
  auto: 'may change files and run commands, without asking',
};

// The message boxes now on screen, by conversation.
const drafts = new Map<string, (more: string) => void>();
/** Adds text to the message being written in a conversation's own box, and says whether that box is on screen. */
export function addToDraft(nodeId: string, more: string): boolean {
  const add = drafts.get(nodeId);
  add?.(more);
  return !!add;
}

export function Composer(props: { node: TreeNode; autoFocus: boolean }) {
  return props.node.terminal !== undefined ? <TerminalInput {...props} /> : <ChatComposer {...props} />;
}

/** The command line of a terminal panel: Enter runs, the arrow keys recall earlier commands. */
function TerminalInput({ node, autoFocus }: { node: TreeNode; autoFocus: boolean }) {
  const ws = useWorkspace();
  useLive();
  const busy = isBusy(node.id);
  const [text, setText] = useState('');
  // How far back in the earlier commands the arrow keys have gone; 0 is the line being typed.
  const [back, setBack] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const history = (ws.idx.messagesOf.get(node.id) ?? []).filter((m) => m.role === 'user').map((m) => m.content);

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  // Ready for the next command as soon as one finishes.
  useEffect(() => {
    if (!busy && document.activeElement === document.body) input.current?.focus();
  }, [busy]);

  const run = () => {
    const value = text.trim();
    if (!value || busy) return;
    setText('');
    setBack(0);
    void sendMessage(node.id, value, DEMO_MODEL);
  };
  const recall = (step: number) => {
    const next = Math.max(0, Math.min(history.length, back + step));
    setBack(next);
    setText(next ? history[history.length - next] : '');
  };
  // The folder the next command starts in: its last two parts are enough to know where one is.
  const where = node.terminal ? node.terminal.split('/').filter(Boolean).slice(-2).join('/') : 'project folder';

  return (
    <form
      className="composer terminal"
      onSubmit={(e) => {
        e.preventDefault();
        run();
      }}
    >
      <label className="prompt">
        <span title={node.terminal || undefined}>{where} $</span>
        <input
          ref={input}
          aria-label="Command"
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => {
            setText(e.target.value);
            setBack(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              recall(e.key === 'ArrowUp' ? 1 : -1);
            }
          }}
        />
      </label>
      <div className="composer-row">
        <span className="hint">One command at a time; programs that take over the screen (editors, pagers) do not work here.</span>
        {busy ? (
          <button type="button" className="btn" onClick={() => stop(node.id)}>Stop</button>
        ) : (
          <button type="submit" className="btn primary" disabled={!text.trim()}>Run</button>
        )}
      </div>
    </form>
  );
}

function ChatComposer({ node, autoFocus }: { node: TreeNode; autoFocus: boolean }) {
  const settings = useSettings();
  const ws = useWorkspace();
  // The paper this conversation is about, if any: the nearest PDF above it in the tree.
  let paper: TreeNode | undefined;
  for (let cur = node.parentId ? ws.idx.byId.get(node.parentId) : undefined; cur && !paper; cur = cur.parentId ? ws.idx.byId.get(cur.parentId) : undefined) {
    if (cur.doc) paper = cur;
  }
  useLive();
  const busy = isBusy(node.id);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<ModelRef | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // A passage chosen elsewhere can be added to what is being written here.
  useEffect(() => {
    drafts.set(node.id, (more) => {
      setText((was) => (was.trim() ? `${was.replace(/\s+$/, '')}\n\n${more}` : more));
      requestAnimationFrame(() => {
        const el = input.current;
        el?.focus();
        el?.setSelectionRange(el.value.length, el.value.length);
      });
    });
    return () => void drafts.delete(node.id);
  }, [node.id]);

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  const usable = (m?: ModelRef | null) => !!m && isReady(settings, m.provider);
  const model = (usable(picked) ? picked : usable(node.model) ? node.model : defaultModel())!;

  // A local server may offer to work in the project's folder; the choice is per conversation.
  const levels = model.provider === 'custom' ? settings.custom?.levels ?? [] : [];
  const access = node.access && levels.includes(node.access) ? node.access : 'ask';

  const full = access === 'auto' || access === 'approve' || access === 'safe';
  const approval = pendingApproval(node.id);
  // At the full levels the server's tool takes slash commands; typing "/" lists them.
  const [commands, setCommands] = useState<string[]>([]);
  const [choice, setChoice] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (full) void slashCommands().then(setCommands);
  }, [access]);
  const typed = full && !dismissed && /^\/[^\s]*$/.test(text) ? text.slice(1).toLowerCase() : null;
  const matches = typed === null ? [] : commands.filter((c) => c.toLowerCase().includes(typed)).sort((a, b) => Number(b.toLowerCase().startsWith(typed)) - Number(a.toLowerCase().startsWith(typed))).slice(0, 8);
  const pick = Math.min(choice, matches.length - 1);
  const complete = (name: string) => {
    setText(`/${name} `);
    input.current?.focus();
  };

  const waiting = queuedFor(node.id);
  // While a reply is coming, a new message waits its turn: it is sent when the reply ends.
  const send = () => {
    const value = text.trim();
    if (!value) return;
    setText('');
    if (busy) queueMessage(node.id, value, model);
    else void sendMessage(node.id, value, model);
  };
  // Or it is handed to the model now, to take up at its next step. If nothing can take it, it waits its turn.
  const steerNow = async () => {
    const value = text.trim();
    if (!value) return;
    setText('');
    if (!(await steer(node.id, value))) queueMessage(node.id, value, model);
  };

  return (
    <form
      className={busy ? 'composer working' : 'composer'}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {busy && <Working nodeId={node.id} />}
      {waiting.length > 0 && (
        <ul className="queue" aria-label="Messages waiting to be sent">
          {waiting.map((item, i) => (
            <li key={i}>
              <span>{item.text}</span>
              <button type="button" className="link" aria-label="Remove this message from the queue" onClick={() => unqueue(node.id, i)}>✕</button>
            </li>
          ))}
        </ul>
      )}
      {approval && (
        <div className="approval" role="alertdialog" aria-label="Permission needed">
          <div className="approval-ask">Allow this step?</div>
          {approval.risk && <div className="approval-risk">{approval.risk}</div>}
          <MessageText text={approval.summary} />
          <Change approval={approval} />
          <div className="composer-row approval-buttons">
            <button type="button" className="btn primary" onClick={() => void answerApproval(node.id, true)}>Allow</button>
            <button type="button" className="btn" onClick={() => void answerApproval(node.id, false)}>Decline</button>
            {fileOf(approval) && (
              <button type="button" className="btn" title="Allow this and the rest of this reply's changes to this file" onClick={() => void answerApproval(node.id, true, 'file')}>
                Allow all for this file
              </button>
            )}
            <button type="button" className="btn" title="Allow this and everything else in this reply, without asking" onClick={() => void answerApproval(node.id, true, 'all')}>
              Allow all
            </button>
          </div>
        </div>
      )}
      {matches.length > 0 && (
        <ul className="commands" role="listbox" aria-label="Commands">
          {matches.map((name, i) => (
            <li key={name} role="option" aria-selected={i === pick}>
              <button type="button" tabIndex={-1} className={i === pick ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => complete(name)}>
                /{name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={input}
        aria-label="Message"
        rows={2}
        value={text}
        placeholder={node.parentId ? 'Ask in this branch' : 'Ask anything'}
        onChange={(e) => {
          setText(e.target.value);
          setChoice(0);
          setDismissed(false);
        }}
        onKeyDown={(e) => {
          if (matches.length && !e.nativeEvent.isComposing) {
            const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
            if (step) {
              e.preventDefault();
              setChoice((pick + step + matches.length) % matches.length);
              return;
            }
            // Enter sends a command typed in full; otherwise it, like Tab, fills in the chosen one.
            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && matches[pick] !== text.slice(1))) {
              e.preventDefault();
              complete(matches[pick]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setDismissed(true);
              return;
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      {paper && (
        <label className="scope">
          Paper context
          <select
            value={node.scope ?? 'paper'}
            title="How much of the paper the model is given with each message"
            onChange={(e) => void ws.setScope(node.id, e.target.value as DocScope)}
          >
            <option value="paper">the whole paper, cached{paper.doc!.pages ? ` (${paper.doc!.pages} pages)` : ''}</option>
            <option value="page">only the passage's page and page 1</option>
            <option value="none">only the passage</option>
          </select>
        </label>
      )}
      {levels.length > 1 && (
        <label className={`scope${access === 'auto' ? ' danger' : ''}`}>
          On this computer
          <select
            value={access}
            title="What the model may do in this project's folder on your computer"
            onChange={(e) => void ws.setAccess(node.id, e.target.value)}
          >
            {levels.map((l) => <option key={l} value={l}>{ACCESS[l] ?? l}</option>)}
          </select>
        </label>
      )}
      <div className="composer-row">
        <select aria-label="Model" value={encode(model)} onChange={(e) => setPicked(decode(e.target.value))}>
          {realProviders.map((p) =>
            isReady(settings, p.id) ? (
              <optgroup key={p.id} label={p.label}>
                {(settings.models[p.id] ?? []).map((m) => (
                  <option key={m.id} value={encode({ provider: p.id, model: m.id })}>
                    {m.id}
                  </option>
                ))}
              </optgroup>
            ) : null,
          )}
          <option value={encode(DEMO_MODEL)}>Demo (no AI)</option>
        </select>
        {busy ? (
          <>
            <button type="submit" className="btn" disabled={!text.trim()} title="Send this when the reply in progress ends (Enter)">
              Queue
            </button>
            {full && (
              <button type="button" className="btn" disabled={!text.trim()} title="Hand this to the model now; it takes it up at its next step" onClick={() => void steerNow()}>
                Steer
              </button>
            )}
            <button type="button" className="btn" onClick={() => stop(node.id)}>
              Stop
            </button>
          </>
        ) : (
          <button type="submit" className="btn primary" disabled={!text.trim()}>
            Send
          </button>
        )}
      </div>
    </form>
  );
}
