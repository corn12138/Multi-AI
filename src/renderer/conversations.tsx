import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  MessageSquare,
  PanelTopOpen,
  Pause,
  PencilLine,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings2,
} from 'lucide-react';
import type {
  Account,
  ChatMessage,
  Conversation,
  MessageCursor,
  MessagePage,
  Permission,
  Project,
} from '../shared/types';
import { providerLabels, stateLabels } from '../shared/types';
import { call, Empty, Modal, time, type Guard } from './ui';

export const sourceName = (c: Conversation) =>
  c.source === 'local' ? 'Multi-AI' : providerLabels[c.source];
const activeTurn = (c: Conversation) =>
  c.state && ['running', 'waiting', 'desktop', 'attention'].includes(c.state);

export function ProjectBranch({
  project,
  chats,
  active,
  selected,
  enter,
  open,
  create,
  manage,
  options,
}: {
  project: Project;
  chats: Conversation[];
  active: boolean;
  selected?: string;
  enter: () => void;
  open: (c: Conversation) => void;
  create: () => void;
  manage: (c: Conversation) => void;
  options: () => void;
}) {
  const key = 'project-expanded-' + project.id;
  const [expanded, setExpanded] = useState(() => localStorage.getItem(key) !== 'false');
  const change = (v: boolean) => {
    setExpanded(v);
    localStorage.setItem(key, String(v));
  };
  useEffect(() => {
    if (active) change(true);
  }, [active, selected]);
  const items = chats.filter((c) => !c.archived);
  const shown = items.slice(0, 7);
  const current = items.find((c) => c.id === selected);
  if (current && !shown.includes(current)) shown.push(current);
  return (
    <div className="project-branch">
      <div
        className={'branch-head' + (active ? ' current' : '')}
        onContextMenu={(e) => {
          e.preventDefault();
          options();
        }}
      >
        <button
          className="branch-icon"
          aria-expanded={expanded}
          aria-label={(expanded ? '折叠 ' : '展开 ') + project.name}
          onClick={() => change(!expanded)}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </button>
        <button
          className="branch-name"
          title={project.path}
          onClick={() => {
            change(true);
            enter();
          }}
        >
          <Folder size={15} />
          <span>{project.name}</span>
        </button>
        <button
          className="branch-icon"
          aria-label={'在 ' + project.name + ' 新建对话'}
          title="新建对话"
          onClick={() => {
            change(true);
            create();
          }}
        >
          <PencilLine />
        </button>
      </div>
      {expanded && (
        <div className="branch-threads">
          {shown.map((c) => (
            <button
              key={c.id}
              className={'branch-thread' + (selected === c.id ? ' selected' : '')}
              title={c.title}
              onClick={() => open(c)}
              onContextMenu={(e) => {
                e.preventDefault();
                manage(c);
              }}
            >
              {c.pinned ? (
                <Pin size={12} />
              ) : (
                <span className={'thread-dot' + (c.state === 'running' ? ' live' : '')} />
              )}
              <span>{c.title}</span>
            </button>
          ))}
          {items.length > shown.length && (
            <button className="branch-all" onClick={enter}>
              查看全部 {items.length} 条
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function ProjectChats({
  project,
  chats,
  create,
  open,
  manage,
  options,
  route,
  guard,
  children,
}: {
  project: Project;
  chats: Conversation[];
  create: () => void;
  open: (c: Conversation) => void;
  manage: (c: Conversation) => void;
  options: () => void;
  route: () => void;
  guard: Guard;
  children: ReactNode;
}) {
  const [archive, setArchive] = useState(false),
    [search, setSearch] = useState(''),
    [refreshing, setRefreshing] = useState(false);
  const visible = chats.filter(
    (c) =>
      c.archived === archive &&
      (c.title + ' ' + sourceName(c)).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const refresh = () =>
    guard(async () => {
      setRefreshing(true);
      try {
        await call({ type: 'project.sync', projectId: project.id });
      } finally {
        setRefreshing(false);
      }
    });
  return (
    <>
      <header className="page-heading project-heading">
        <div>
          <div className="heading-symbol">
            <FolderOpen size={16} />
            本地项目
          </div>
          <h1>{project.name}</h1>
          <div className="subpath">{project.path}</div>
        </div>
        <div className="actions">
          <button aria-label="项目设置" title="项目设置" onClick={options}>
            <Ellipsis size={17} />
          </button>
          <button className="primary" onClick={create}>
            <Plus size={16} />
            新建对话
          </button>
        </div>
      </header>
      <div className="conversation-toolbar">
        <div className="view-tabs">
          {[false, true].map((v) => (
            <button
              key={String(v)}
              className={v === archive ? 'chosen' : ''}
              aria-pressed={v === archive}
              onClick={() => setArchive(v)}
            >
              {v ? '已归档' : '项目对话'}{' '}
              <small>{chats.filter((c) => c.archived === v).length}</small>
            </button>
          ))}
        </div>
        <label className="chat-search">
          <Search size={15} />
          <input
            type="search"
            value={search}
            placeholder="搜索对话"
            aria-label="搜索项目对话"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      <div className="surface thread-list">
        {visible.map((c) => (
          <div
            className="thread-line"
            key={c.id}
            onContextMenu={(e) => {
              e.preventDefault();
              manage(c);
            }}
          >
            <button className="thread-link" onClick={() => open(c)}>
              <span className={'source-mark ' + c.source}>
                <MessageSquare size={18} />
              </span>
              <span className="thread-summary">
                <strong>
                  {c.pinned && <Pin size={12} />} {c.title}
                </strong>
                <small>
                  {sourceName(c)}
                  {c.issue ? ' · ' + c.issue : activeTurn(c) ? ' · ' + stateLabels[c.state!] : ''}
                </small>
              </span>
              <time>{time(c.updated, true)}</time>
            </button>
            <button
              className="icon-button"
              title="对话操作"
              aria-label={'管理对话 ' + c.title}
              onClick={() => manage(c)}
            >
              <Ellipsis size={16} />
            </button>
          </div>
        ))}
        {!visible.length && (
          <Empty
            title={
              search
                ? '没有匹配的对话'
                : archive
                ? '还没有归档对话'
                : project.syncing
                ? '正在查找本机项目对话…'
                : '还没有项目对话'
            }
          >
            {!search && !archive && !project.syncing && (
              <button onClick={create}>开始第一段对话</button>
            )}
          </Empty>
        )}
      </div>
      <div className="index-info">
        <span role="status">
          {project.syncIssue ||
            (refreshing || project.syncing
              ? '正在同步本机对话…'
              : project.checked
              ? '最近同步 ' + time(project.checked, true)
              : '正在查找本机对话…')}
        </span>
        <button className="text" disabled={refreshing || project.syncing} onClick={refresh}>
          <RefreshCw size={13} />
          同步对话
        </button>
        <button className="text" onClick={route}>
          <Settings2 size={14} />
          接手账号
        </button>
      </div>
      {children}
    </>
  );
}

export function ConversationSettings({
  chat,
  close,
  guard,
  changed,
}: {
  chat: Conversation;
  close: () => void;
  guard: Guard;
  changed: () => void;
}) {
  const [title, setTitle] = useState(chat.title);
  return (
    <Modal title="对话设置" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          guard(async () => {
            await call({ type: 'chat.rename', chatId: chat.id, title: title.trim() });
            close();
          });
        }}
      >
        <label>
          对话名称
          <input
            autoFocus
            maxLength={150}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div className="actions">
          <button className="primary" disabled={!title.trim() || title.trim() === chat.title}>
            保存名称
          </button>
        </div>
      </form>
      <div className="manage-actions">
        <button
          onClick={() =>
            guard(async () => {
              await call({ type: 'chat.pin', chatId: chat.id, value: !chat.pinned });
              close();
            })
          }
        >
          <Pin size={15} />
          {chat.pinned ? '取消置顶' : '置顶对话'}
        </button>
        <button
          disabled={!!activeTurn(chat) && !chat.archived}
          onClick={() =>
            guard(async () => {
              await call({ type: 'chat.archive', chatId: chat.id, value: !chat.archived });
              changed();
            })
          }
        >
          {chat.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}{' '}
          {chat.archived ? '恢复对话' : '归档对话'}
        </button>
      </div>
    </Modal>
  );
}
export function ProjectSettings({
  project,
  close,
  guard,
  hidden,
}: {
  project: Project;
  close: () => void;
  guard: Guard;
  hidden: () => void;
}) {
  const [title, setTitle] = useState(project.name),
    [confirm, setConfirm] = useState(false);
  return (
    <Modal title="项目设置" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          guard(async () => {
            await call({ type: 'project.rename', projectId: project.id, title: title.trim() });
            close();
          });
        }}
      >
        <label>
          项目名称
          <input value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <p className="subpath">{project.path}</p>
        <div className="actions">
          <button className="primary" disabled={!title.trim() || project.name === title.trim()}>
            保存名称
          </button>
        </div>
      </form>
      <div className="manage-actions">
        {confirm && <p>再次打开这个目录即可恢复项目和对话。</p>}
        <button
          onClick={() => {
            if (!confirm) {
              setConfirm(true);
              return;
            }
            guard(async () => {
              await call({ type: 'project.hide', projectId: project.id });
              hidden();
            });
          }}
        >
          {confirm ? '确认从侧栏移除' : '从侧栏移除项目'}
        </button>
      </div>
    </Modal>
  );
}

interface Draft {
  text: string;
  requestId: string;
}
const freshDraft = (text = ''): Draft => ({ text, requestId: crypto.randomUUID() });
function readDraft(key: string): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null');
    if (d && typeof d.text === 'string' && typeof d.requestId === 'string') return d;
  } catch {}
  return freshDraft();
}
export function ConversationView({
  chat,
  project,
  accounts,
  permissions,
  guard,
  manage,
  details,
  route,
}: {
  chat: Conversation;
  project: Project;
  accounts: Account[];
  permissions: Permission[];
  guard: Guard;
  manage: () => void;
  details: () => void;
  route: () => void;
}) {
  const draftKey = 'chat-draft-' + chat.id;
  const [draft, setDraft] = useState<Draft>(() => readDraft(draftKey)),
    [sending, setSending] = useState(false),
    [pages, setPages] = useState(1);
  const [feed, setFeed] = useState<{ items: ChatMessage[]; more: boolean; pages: number } | null>(
      null,
    ),
    [readError, setReadError] = useState('');
  const scroller = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    previous = useRef({ pages: 0, height: 0 }),
    lock = useRef(false);
  useEffect(() => {
    let live = true;
    const update = async () => {
      let items: ChatMessage[] = [],
        more = false,
        before: MessageCursor | undefined;
      for (let i = 0; i < pages && live; i++) {
        const page: MessagePage = await call({ type: 'chat.messages', chatId: chat.id, before });
        items = [...page.messages, ...items];
        more = page.more;
        if (!more || !page.messages.length) break;
        const { at, origin, pos } = page.messages[0];
        before = { at, origin, pos };
      }
      if (live) {
        setReadError('');
        setFeed({ items, more, pages });
      }
    };
    void update().catch((e) => {
      if (live) setReadError(String(e));
    });
    return () => {
      live = false;
    };
  }, [chat.id, pages, chat.messageVersion]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !feed) return;
    if (previous.current.pages && feed.pages > previous.current.pages)
      el.scrollTop += el.scrollHeight - previous.current.height;
    else if (follow.current) el.scrollTop = el.scrollHeight;
    previous.current = { pages: feed.pages, height: el.scrollHeight };
  }, [feed]);
  const write = (v: Draft) => {
    setDraft(v);
    if (v.text) localStorage.setItem(draftKey, JSON.stringify(v));
    else localStorage.removeItem(draftKey);
  };
  const blocked = !!activeTurn(chat) || chat.archived || !project.route.length;
  const send = () => {
    if (blocked || lock.current || !draft.text.trim()) return;
    lock.current = true;
    setSending(true);
    guard(async () => {
      try {
        await call({ type: 'chat.send', chatId: chat.id, ...draft });
        write(freshDraft());
        follow.current = true;
      } finally {
        lock.current = false;
        setSending(false);
      }
    });
  };
  const routeNames = project.route
    .map((id) => accounts.find((a) => a.id === id)?.label)
    .filter(Boolean)
    .join(' → ');
  return (
    <section className="chat-workspace">
      <header className="chat-head">
        <div>
          <small>
            {project.name} · {sourceName(chat)}
          </small>
          <h1>{chat.title}</h1>
        </div>
        <div className="actions">
          {chat.taskId && (
            <button onClick={details}>
              <PanelTopOpen size={15} />
              执行记录
            </button>
          )}
          <button aria-label="对话设置" onClick={manage}>
            <Ellipsis size={16} />
          </button>
        </div>
      </header>
      <div
        ref={scroller}
        className="chat-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="chat-body">
          {feed?.more && (
            <button
              className="older"
              disabled={pages > feed.pages}
              onClick={() => setPages((n) => n + 1)}
            >
              加载更早消息
            </button>
          )}
          {!feed && !readError && <p className="history-notice">正在读取对话…</p>}
          {readError && <p role="alert">{readError}</p>}
          {chat.issue && <p className="history-notice">{chat.issue}</p>}
          {feed && !feed.items.length && !chat.issue && (
            <div className="chat-empty">
              <MessageSquare size={28} />
              <h2>在 {project.name} 开始对话</h2>
            </div>
          )}
          {feed?.items.map((m) => (
            <article key={m.origin + '-' + m.pos} className={'chat-msg ' + m.role}>
              <header>
                <strong>
                  {m.role === 'user'
                    ? '你'
                    : m.role === 'note'
                    ? '工作记录'
                    : m.account || sourceName(chat)}
                </strong>
                {m.at > 0 && <time>{time(m.at, true)}</time>}
              </header>
              <div>{m.text}</div>
            </article>
          ))}
        </div>
      </div>
      <footer className="chat-dock">
        <div className="dock-inner">
          {permissions.map((p) => (
            <section key={p.id} className="chat-approval">
              <strong>{p.title}</strong>
              <pre>{p.description}</pre>
              <div className="actions">
                {[false, true].map((allow) => (
                  <button
                    key={String(allow)}
                    onClick={() => guard(() => call({ type: 'approval', id: p.id, allow }))}
                  >
                    {allow ? '允许' : '拒绝'}
                  </button>
                ))}
              </div>
            </section>
          ))}
          {activeTurn(chat) && (
            <div className="turn-status" role="status">
              <span>{chat.reason || stateLabels[chat.state!]}</span>
              {['waiting', 'running'].includes(chat.state!) ? (
                <button
                  onClick={() => guard(() => call({ type: 'task.pause', taskId: chat.taskId! }))}
                >
                  <Pause size={13} />
                  暂停
                </button>
              ) : (
                <button onClick={details}>处理当前轮次</button>
              )}
            </div>
          )}
          {chat.source !== 'local' && !chat.taskId && !chat.archived && (
            <p className="history-notice">
              继续发送后，项目接手账号的回复会保存在这段工作台对话中。
            </p>
          )}
          {chat.archived ? (
            <button
              onClick={() =>
                guard(() => call({ type: 'chat.archive', chatId: chat.id, value: false }))
              }
            >
              <ArchiveRestore size={15} />
              恢复对话后继续
            </button>
          ) : (
            <div className="composer">
              <textarea
                aria-label="对话消息"
                autoFocus
                placeholder="给这个项目发消息…"
                value={draft.text}
                readOnly={sending}
                onChange={(e) => write(freshDraft(e.target.value))}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.nativeEvent.keyCode !== 229
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <div className="composer-actions">
                <button className="text" onClick={route} title={routeNames || '配置项目接手账号'}>
                  <Settings2 size={14} />
                  {routeNames || '选择接手账号'}
                </button>
                <button
                  className="primary send"
                  aria-label="发送消息"
                  title="发送消息"
                  onClick={send}
                  disabled={blocked || sending || !draft.text.trim()}
                >
                  <ArrowUp size={18} />
                </button>
              </div>
            </div>
          )}
        </div>
      </footer>
    </section>
  );
}
