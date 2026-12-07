import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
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
  AttachmentItem,
  ChatMessage,
  Conversation,
  MessageCursor,
  MessagePage,
  Permission,
  PluginListResponse,
  Project,
  RoutePreview,
  SlashSuggestion,
} from '../shared/types';
import { providerLabels, stateLabels } from '../shared/types';
import { call, Empty, Modal, time, type Guard } from './ui';
import {
  AttachmentPickerButton,
  ComposerAttachmentStrip,
  MessageAttachments,
  useAttachmentDropZone,
} from './attachments';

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
  attachmentIds?: string[];
}
const freshDraft = (text = '', attachmentIds: string[] = []): Draft => ({
  text,
  requestId: crypto.randomUUID(),
  attachmentIds: attachmentIds.length ? attachmentIds : undefined,
});
function readDraft(key: string): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(key) || 'null');
    if (d && typeof d.text === 'string' && typeof d.requestId === 'string') {
      return {
        text: d.text,
        requestId: d.requestId,
        attachmentIds: Array.isArray(d.attachmentIds)
          ? d.attachmentIds.filter((x: unknown): x is string => typeof x === 'string')
          : undefined,
      };
    }
  } catch {}
  return freshDraft();
}
function routeCaption(preview: RoutePreview) {
  switch (preview.mode) {
    case 'auto':
      return '预计由 ' + preview.account + ' 回复';
    case 'desktop':
      return '由 ' + preview.account + ' 桌面端手动接手';
    case 'verify':
      return '发送时先核验 ' + preview.account;
    case 'waiting':
      return '暂无可用接手账号';
    case 'empty':
      return '选择接手账号';
  }
}
export function ConversationView({
  chat,
  project,
  accounts,
  permissions,
  tick = 0,
  guard,
  manage,
  details,
  route,
}: {
  chat: Conversation;
  project: Project;
  accounts: Account[];
  permissions: Permission[];
  tick?: number;
  guard: Guard;
  manage: () => void;
  details: () => void;
  route: () => void;
}) {
  const draftKey = 'chat-draft-' + chat.id;
  const [draft, setDraft] = useState<Draft>(() => readDraft(draftKey)),
    [attachments, setAttachments] = useState<AttachmentItem[]>([]),
    [attachError, setAttachError] = useState(''),
    [slashes, setSlashes] = useState<SlashSuggestion[]>([]),
    [slashIdx, setSlashIdx] = useState(0),
    [slashDismissed, setSlashDismissed] = useState(false),
    [sending, setSending] = useState(false),
    [pages, setPages] = useState(1);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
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
    if (v.text || v.attachmentIds?.length) localStorage.setItem(draftKey, JSON.stringify(v));
    else localStorage.removeItem(draftKey);
  };
  useEffect(() => {
    const savedIds = readDraft(draftKey).attachmentIds || [];
    if (!savedIds.length) {
      setAttachments([]);
      return;
    }
    let live = true;
    void Promise.all(
      savedIds.map((attachmentId) =>
        call<AttachmentItem>({ type: 'attachment.get', attachmentId }).catch(() => null),
      ),
    ).then((rows) => {
      if (!live) return;
      const valid = rows.filter((x): x is AttachmentItem => x !== null);
      setAttachments(valid);
    });
    return () => {
      live = false;
    };
  }, [chat.id, draftKey]);

  const appendAttachments = (added: AttachmentItem[]) => {
    setAttachError('');
    setAttachments((prev) => {
      const seen = new Set(prev.map((x) => x.id));
      const merged = [...prev, ...added.filter((x) => !seen.has(x.id))];
      write(
        freshDraft(
          draft.text,
          merged.map((x) => x.id),
        ),
      );
      return merged;
    });
  };
  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const next = prev.filter((x) => x.id !== id);
      write(
        freshDraft(
          draft.text,
          next.map((x) => x.id),
        ),
      );
      return next;
    });
  };
  const active = !!activeTurn(chat);
  const blocked = active || chat.archived || !project.route.length;
  const dz = useAttachmentDropZone(
    attachments,
    appendAttachments,
    setAttachError,
    sending || chat.archived,
  );
  const canSend =
    !blocked && !sending && !dz.staging && Boolean(draft.text.trim() || attachments.length);
  const send = () => {
    if (!canSend || lock.current) return;
    lock.current = true;
    setSending(true);
    setAttachError('');
    const attachmentIds = attachments.map((a) => a.id);
    guard(async () => {
      try {
        await call({
          type: 'chat.send',
          chatId: chat.id,
          requestId: draft.requestId,
          text: draft.text,
          attachments: attachmentIds.length ? attachmentIds : undefined,
        });
        setAttachments([]);
        write(freshDraft());
        follow.current = true;
      } finally {
        lock.current = false;
        setSending(false);
      }
    });
  };
  useEffect(() => {
    let valid = true;
    void call<PluginListResponse>({ type: 'plugin.list', projectId: project.id })
      .then((res) => {
        if (valid) setSlashes(res.slashes || []);
      })
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [project.id, tick]);

  const slashMatch = !slashDismissed ? draft.text.match(/^\/([^\s\n]*)$/) : null;
  const slashSuggestions = slashMatch
    ? slashes
        .filter((s) => {
          const q = slashMatch[1].toLowerCase();
          return (
            !q ||
            s.slash.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q)
          );
        })
        .slice(0, 8)
    : [];
  const activeSlashIdx = slashSuggestions.length
    ? Math.min(slashIdx, slashSuggestions.length - 1)
    : 0;
  const pickSlash = (s: SlashSuggestion) => {
    const nextText = '/' + s.slash + ' ';
    write(
      freshDraft(
        nextText,
        attachments.map((x) => x.id),
      ),
    );
    setSlashIdx(0);
    setSlashDismissed(false);
    textareaRef.current?.focus();
  };

  const routeNames = project.route
    .map((id) => accounts.find((a) => a.id === id)?.label)
    .filter(Boolean)
    .join(' → ');
  const preview = project.preview;
  const routeLabel = active ? '项目接手顺序' : routeCaption(preview);
  const nextGateway =
    !active && (preview.mode === 'auto' || preview.mode === 'verify')
      ? accounts.find((a) => a.id === preview.accountId && a.provider === 'gateway')
      : undefined;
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
          {feed?.items.map((m) => m.role === 'handoff' ? (
            <article key={m.origin + '-' + m.pos} className="chat-msg handoff">
              <header>
                <CornerDownRight size={14} aria-hidden="true" />
                <strong>{m.account} 已接手</strong>
                <time>{time(m.at, true)}</time>
              </header>
              <div>{m.text}</div>
            </article>
          ) : (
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
              <div>
                <MessageAttachments items={m.attachments} />
                {m.text && <span>{m.text}</span>}
              </div>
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
          {active && (
            <div className="turn-status" role="status">
              <div>
                <span>{chat.reason || stateLabels[chat.state!]}</span>
                {chat.state === 'waiting' && (
                  <small>{chat.wake ? '下次复核 · ' + time(chat.wake, true) : '等待账号状态更新后复核'}</small>
                )}
              </div>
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
            <div
              className={'composer' + (dz.dragging ? ' dragging' : '')}
              {...dz.dropProps}
            >
              {dz.dragging && <div className="drop-hint">松开以添加图片或文件</div>}
              {slashSuggestions.length > 0 && (
                <div className="slash-popover" role="listbox" aria-label="插件命令与技能补全">
                  {slashSuggestions.map((s, idx) => (
                    <button
                      key={s.kind + ':' + s.slash}
                      type="button"
                      role="option"
                      aria-selected={idx === activeSlashIdx}
                      className={'slash-option' + (idx === activeSlashIdx ? ' active' : '')}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickSlash(s);
                      }}
                    >
                      <code>/{s.slash}</code>
                      <span className="slash-kind">
                        {s.kind === 'skill' ? '技能' : s.ecosystem}
                      </span>
                      <small>{s.description}</small>
                    </button>
                  ))}
                </div>
              )}
              <ComposerAttachmentStrip items={attachments} onRemove={removeAttachment} />
              <textarea
                ref={textareaRef}
                aria-label="对话消息"
                autoFocus
                placeholder="给这个项目发消息（输入 / 唤起插件命令与技能，支持粘贴截图或文件）…"
                value={draft.text}
                readOnly={sending}
                onPaste={dz.onPaste}
                onChange={(e) => {
                  setSlashDismissed(false);
                  setSlashIdx(0);
                  write(
                    freshDraft(
                      e.target.value,
                      attachments.map((x) => x.id),
                    ),
                  );
                }}
                onKeyDown={(e) => {
                  if (slashSuggestions.length > 0 && !e.nativeEvent.isComposing) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setSlashIdx((i) => (i + 1) % slashSuggestions.length);
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSlashIdx(
                        (i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length,
                      );
                      return;
                    }
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      pickSlash(slashSuggestions[activeSlashIdx]);
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setSlashDismissed(true);
                      return;
                    }
                  }
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    e.nativeEvent.keyCode !== 229
                  ) {
                    e.preventDefault();
                    if (slashSuggestions.length > 0 && draft.text.trim() === '/') {
                      pickSlash(slashSuggestions[activeSlashIdx]);
                      return;
                    }
                    send();
                  }
                }}
              />
              {attachError && (
                <p role="alert" className="attach-error">
                  {attachError}
                </p>
              )}
              <div className="composer-actions">
                <div className="composer-left-tools">
                  <AttachmentPickerButton
                    disabled={sending}
                    staging={dz.staging}
                    openPicker={() => void dz.openPicker()}
                    fileInputRef={dz.fileInputRef}
                    onFilesSelected={(files) => void dz.ingestFiles(files)}
                  />
                  <button
                    className="text"
                    onClick={route}
                    aria-label={active ? routeLabel : routeLabel + '，编辑项目接手顺序'}
                    title={'项目接手顺序 · ' + (routeNames || '未配置')}
                  >
                    <Settings2 size={14} />
                    {routeLabel}
                  </button>
                  {nextGateway && nextGateway.modelCatalog.length > 1 ? (
                    <select
                      className="composer-model-select"
                      aria-label="切换当前模型"
                      title="直接切换当前网关账号使用的模型"
                      value={nextGateway.model}
                      onChange={(e) => {
                        const nextModel = e.target.value;
                        guard(async () => {
                          await call({
                            type: 'account.selectModel',
                            accountId: nextGateway.id,
                            model: nextModel,
                          });
                        });
                      }}
                    >
                      {nextGateway.modelCatalog.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : nextGateway?.model ? (
                    <span className="composer-model-pill" title="当前网关默认模型">
                      {nextGateway.model}
                    </span>
                  ) : null}
                </div>
                <button
                  className="primary send"
                  aria-label="发送消息"
                  title="发送消息"
                  onClick={send}
                  disabled={!canSend}
                >
                  <ArrowUp size={18} />
                </button>
              </div>
              {!active && preview.mode !== 'empty' && (preview.reason || preview.mode === 'waiting') && (
                <div className="route-feedback">
                  {preview.reason}
                  {preview.mode === 'waiting' && (
                    <span>{preview.wake ? '发送后等待，预计 ' + time(preview.wake, true) + ' 复核' : '发送后等待账号状态更新'}</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </footer>
    </section>
  );
}
