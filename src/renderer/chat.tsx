import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  SlashSuggestion,
} from '../shared/types';
import { L, clock, when, plural } from './i18n';
import { call, Chip, PM, PROV, errorText, rawError, stateLabel, type Guard, type Say, type Tone } from './ui';
import { Prose, Terminal, userText } from './blocks';
import { coreText } from './coreText';
import { draftKey, responder, type Responder } from './model';
import { mod } from './native';
import {
  AttachmentPickerButton,
  ComposerAttachmentStrip,
  MessageAttachments,
  useAttachmentDropZone,
} from './attachments';

export type ChatTarget =
  | { kind: 'message'; key: string; el?: string }
  | { kind: 'request'; id: string }
  | null;
export interface ChatMeta {
  lastName: string;
  lastAt: number | null;
  lastProvider: Account['provider'] | 'local' | null;
  working: string;
  importedCount: number;
  loaded: boolean;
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
    if (d && typeof d.text === 'string' && typeof d.requestId === 'string')
      return {
        text: d.text,
        requestId: d.requestId,
        attachmentIds: Array.isArray(d.attachmentIds)
          ? d.attachmentIds.filter((x: unknown): x is string => typeof x === 'string')
          : undefined,
      };
  } catch {}
  return freshDraft();
}
const readJSON = <T,>(k: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(k) || 'null');
  } catch {
    return null;
  }
};
const keyOf = (m: MessageCursor) => m.origin + '-' + m.pos;
const live = (c: Conversation) => !!c.state && ['running', 'waiting', 'desktop', 'attention'].includes(c.state);

/** A message the user sent that the core hasn't confirmed yet. */
interface Pending {
  text: string;
  requestId: string;
  attachmentIds?: string[];
  at: number;
  status: 'sending' | 'queued' | 'unknown' | 'checking';
}
type Row =
  | { t: 'msg'; m: ChatMessage }
  | { t: 'divider'; at: number }
  | { t: 'run'; steps: ChatMessage[]; account: string; active: boolean; key: string };

export function ChatView({
  chat,
  project,
  accounts,
  permissions,
  tick,
  guard,
  target,
  narrow,
  detailsOpen,
  onDetails,
  openTask,
  openSettings,
  onMeta,
  offline,
  say,
}: {
  chat: Conversation;
  project: Project;
  accounts: Account[];
  permissions: Permission[];
  tick: number;
  guard: Guard;
  target: ChatTarget;
  narrow: boolean;
  detailsOpen: boolean;
  onDetails: (from: 'header' | 'more') => void;
  openTask: () => void;
  openSettings: () => void;
  onMeta: (m: ChatMeta) => void;
  offline: boolean;
  say: Say;
}) {
  const dKey = draftKey(chat.id);
  const [draft, setDraft] = useState<Draft>(() => readDraft(dKey)),
    [attachments, setAttachments] = useState<AttachmentItem[]>([]),
    [attachError, setAttachError] = useState(''),
    [slashes, setSlashes] = useState<SlashSuggestion[]>([]),
    [slashIdx, setSlashIdx] = useState(0),
    [slashDismissed, setSlashDismissed] = useState(false),
    [pending, setPending] = useState<Pending | null>(() => readJSON<Pending>('chat-pending-' + chat.id)),
    [pages, setPages] = useState(1),
    [feed, setFeed] = useState<{ items: ChatMessage[]; more: boolean; pages: number } | null>(null),
    [readError, setReadError] = useState(''),
    [whyOpen, setWhyOpen] = useState(false),
    [composing, setComposing] = useState(false),
    [unseen, setUnseen] = useState(0),
    [atBottom, setAtBottom] = useState(true),
    [expanded, setExpanded] = useState<Record<string, boolean>>({}),
    [decided, setDecided] = useState<{ id: string; allow: boolean; title: string; at: number }[]>([]),
    [flash, setFlash] = useState(''),
    [permVisible, setPermVisible] = useState(true),
    [liveMsg, setLiveMsg] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null),
    scroller = useRef<HTMLDivElement>(null),
    whyBtn = useRef<HTMLButtonElement>(null),
    lock = useRef(false),
    composingNow = useRef(false),
    compEndAt = useRef(0),
    previous = useRef({ pages: 0, height: 0, count: 0 }),
    restored = useRef(false),
    jumpDone = useRef<string | null>(null);

  // ---------- reading ----------
  useEffect(() => {
    let alive = true;
    (async () => {
      let items: ChatMessage[] = [],
        more = false,
        before: MessageCursor | undefined;
      for (let i = 0; i < pages && alive; i++) {
        const page: MessagePage = await call({ type: 'chat.messages', chatId: chat.id, before });
        items = [...page.messages, ...items];
        more = page.more;
        if (!more || !page.messages.length) break;
        const { at, origin, pos } = page.messages[0];
        before = { at, origin, pos };
      }
      if (!alive) return;
      setReadError('');
      // Background sync replaces records by id; the list itself is never re-mounted.
      setFeed({ items, more, pages });
    })().catch((e) => alive && setReadError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [chat.id, pages, chat.messageVersion]);

  const lastAI = feed?.items.filter((m) => m.role === 'assistant').pop();
  const workingName = useMemo(() => {
    const it = feed?.items || [];
    for (let i = it.length - 1; i >= 0; i--) if (it[i].origin === 1 && it[i].account) return it[i].account;
    return '';
  }, [feed]);
  const importedCount = feed?.items.filter((m) => m.origin === 0).length ?? 0;
  useEffect(() => {
    onMeta({
      lastName: lastAI ? lastAI.account || PROV[chat.source].name() : '',
      lastAt: lastAI?.at ?? null,
      lastProvider: lastAI ? (lastAI.origin === 0 ? chat.source : accounts.find((a) => a.label === lastAI.account)?.provider ?? null) : null,
      working: workingName,
      importedCount,
      loaded: !!feed,
    });
  }, [lastAI?.at, lastAI?.account, workingName, importedCount, !!feed]);

  // ---------- scroll anchoring ----------
  const anchorKey = 'chat-scroll-' + chat.id;
  const saveAnchor = () => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) {
      localStorage.setItem(anchorKey, JSON.stringify({ bottom: true }));
      return;
    }
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll<HTMLElement>('[data-key]')].find((n) => n.getBoundingClientRect().bottom > top);
    if (first)
      localStorage.setItem(
        anchorKey,
        JSON.stringify({ key: first.dataset.key, offset: first.getBoundingClientRect().top - top }),
      );
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !feed) return;
    const prev = previous.current;
    if (prev.pages && feed.pages > prev.pages) {
      // Older page prepended: keep the reader's place (overflow-anchor isn't reliable in WKWebView).
      el.scrollTop += el.scrollHeight - prev.height;
    } else if (!restored.current) {
      restored.current = true;
      const a = readJSON<{ bottom?: boolean; key?: string; offset?: number }>(anchorKey);
      const node = a?.key ? el.querySelector<HTMLElement>('[data-key="' + a.key + '"]') : null;
      if (node && !target) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - (a!.offset || 0);
      else el.scrollTop = el.scrollHeight;
      setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
    } else if (feed.items.length > prev.count) {
      // New records arrived. Follow only when the reader is within 40 px of the bottom.
      if (atBottom) el.scrollTop = el.scrollHeight;
      else {
        const added = feed.items.slice(prev.count).filter((m) => m.role === 'assistant').length;
        if (added) {
          setUnseen((n) => {
            if (n === 0) setLiveMsg(L('下方有新回复，可用“跳到最新”查看。', 'New reply below. Use Jump to latest to read it.'));
            return n + added;
          });
        }
      }
    }
    previous.current = { pages: feed.pages, height: el.scrollHeight, count: feed.items.length };
  }, [feed]);
  useLayoutEffect(() => {
    if (pending && atBottom && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [pending?.requestId]);

  // ---------- deliberate navigation: a search hit or a pending request ----------
  useEffect(() => {
    if (!target || !feed || !scroller.current) return;
    const id = target.kind === 'message' ? target.key + (target.el || '') : target.id;
    if (jumpDone.current === id) return;
    const sc = scroller.current;
    if (target.kind === 'request') {
      const card = sc.querySelector<HTMLElement>('#perm-' + target.id);
      if (!card) return;
      jumpDone.current = id;
      const vh = sc.clientHeight,
        h = card.offsetHeight;
      // Scroll so the whole card fits, then focus its question; the editor keeps its focus otherwise.
      sc.scrollTop = h + 32 <= vh ? Math.max(0, card.offsetTop + h + 16 - vh) : Math.max(0, card.offsetTop - 16);
      card.querySelector<HTMLElement>('.permq')?.focus({ preventScroll: true });
      setPermVisible(true);
      return;
    }
    const msg = sc.querySelector<HTMLElement>('#msg-' + target.key);
    if (!msg) {
      if (feed.more && feed.pages < 25) setPages(feed.pages + 1);
      return;
    }
    jumpDone.current = id;
    const tgt = (target.el && sc.querySelector<HTMLElement>('#' + CSS.escape(target.el))) || msg;
    const a = sc.getBoundingClientRect(),
      b = tgt.getBoundingClientRect();
    sc.scrollTop = Math.max(0, sc.scrollTop + (b.top - a.top) - Math.max(24, (sc.clientHeight - b.height) / 3));
    tgt.setAttribute('tabindex', '-1');
    tgt.addEventListener('blur', () => tgt.removeAttribute('tabindex'), { once: true });
    tgt.focus({ preventScroll: true });
    setFlash(target.key);
    setTimeout(() => setFlash(''), 1900);
  }, [target, feed]);

  // ---------- composer focus and selection memory ----------
  const selKey = 'chat-sel-' + chat.id;
  useEffect(() => {
    if (target) return;
    const t = textarea.current;
    if (!t) return;
    t.focus({ preventScroll: true });
    const sel = readJSON<[number, number]>(selKey);
    if (sel) {
      try {
        t.setSelectionRange(sel[0], sel[1]);
      } catch {}
    } else t.setSelectionRange(t.value.length, t.value.length);
  }, [chat.id]);

  // ---------- drafts and attachments ----------
  const write = (v: Draft) => {
    setDraft(v);
    if (v.text || v.attachmentIds?.length) localStorage.setItem(dKey, JSON.stringify(v));
    else localStorage.removeItem(dKey);
  };
  useEffect(() => {
    const ids = readDraft(dKey).attachmentIds || [];
    if (!ids.length) {
      setAttachments([]);
      return;
    }
    let alive = true;
    void Promise.all(
      ids.map((attachmentId) => call<AttachmentItem>({ type: 'attachment.get', attachmentId }).catch(() => null)),
    ).then((rows) => alive && setAttachments(rows.filter((x): x is AttachmentItem => x !== null)));
    return () => {
      alive = false;
    };
  }, [chat.id, dKey]);
  const appendAttachments = (added: AttachmentItem[]) => {
    setAttachError('');
    setAttachments((prev) => {
      const seen = new Set(prev.map((x) => x.id));
      const merged = [...prev, ...added.filter((x) => !seen.has(x.id))];
      write(freshDraft(draft.text, merged.map((x) => x.id)));
      return merged;
    });
  };
  const removeAttachment = (id: string) =>
    setAttachments((prev) => {
      const next = prev.filter((x) => x.id !== id);
      write(freshDraft(draft.text, next.map((x) => x.id)));
      return next;
    });
  const dz = useAttachmentDropZone(attachments, appendAttachments, setAttachError, !!pending || chat.archived);

  useEffect(() => {
    let valid = true;
    void call<PluginListResponse>({ type: 'plugin.list', projectId: project.id })
      .then((res) => valid && setSlashes(res.slashes || []))
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [project.id, tick]);

  // ---------- sending ----------
  const next: Responder = responder(project, chat, accounts, workingName);
  const savePending = (p: Pending | null) => {
    setPending(p);
    if (p) localStorage.setItem('chat-pending-' + chat.id, JSON.stringify(p));
    else localStorage.removeItem('chat-pending-' + chat.id);
  };
  const deliver = async (p: Pending) => {
    savePending({ ...p, status: p.status === 'checking' ? 'checking' : 'sending' });
    try {
      // The request id is the idempotency key: a repeat after an unknown outcome is the lookup.
      await call({ type: 'chat.send', chatId: chat.id, requestId: p.requestId, text: p.text, attachments: p.attachmentIds });
      savePending(null);
      if (p.status === 'checking') setLiveMsg(L('上一条消息已送达，继续。', 'Previous message was received. Continuing.'));
    } catch (e) {
      const msg = errorText(e);
      if (!navigator.onLine) savePending({ ...p, status: 'queued' });
      else if (/连接|调度器|connection|closed|timeout/i.test(rawError(e))) savePending({ ...p, status: 'unknown' });
      else {
        // The core refused it outright: nothing was sent, so the text goes back to the draft.
        savePending(null);
        write(freshDraft(p.text, p.attachmentIds || []));
        say(msg, { error: true });
      }
    } finally {
      lock.current = false;
    }
  };
  useEffect(() => {
    if (!offline && pending?.status === 'queued') {
      lock.current = true;
      void deliver(pending);
    }
  }, [offline]);
  const busy = live(chat) || !!pending;
  const blocked =
    busy || chat.archived || !next.accountId || (next.waiting && chat.state !== 'waiting' && project.preview.mode !== 'verify');
  const canSend = !blocked && !dz.staging && Boolean(draft.text.trim() || attachments.length);
  const send = () => {
    if (!canSend || lock.current) return;
    lock.current = true;
    const ids = attachments.map((a) => a.id);
    const p: Pending = {
      text: draft.text,
      requestId: draft.requestId,
      attachmentIds: ids.length ? ids : undefined,
      at: Date.now(),
      status: offline ? 'queued' : 'sending',
    };
    setAttachments([]);
    write(freshDraft());
    localStorage.removeItem(selKey);
    setAtBottom(true);
    if (offline) {
      savePending(p);
      lock.current = false;
      return;
    }
    void deliver(p);
  };
  const moveBack = () => {
    if (!pending) return;
    // Restores the text without a second copy; nothing was sent.
    const cur = draft.text;
    write(freshDraft(cur ? pending.text + '\n' + cur : pending.text, pending.attachmentIds || []));
    savePending(null);
    setLiveMsg(L('未确认的消息已放回草稿，没有发送任何内容。', 'Your unconfirmed message was moved back to the draft. Nothing was sent.'));
    textarea.current?.focus();
  };

  // ---------- slash commands ----------
  const slashMatch = !slashDismissed ? draft.text.match(/^\/([^\s\n]*)$/) : null;
  const slashSuggestions = slashMatch
    ? slashes
        .filter((s) => {
          const q = slashMatch[1].toLowerCase();
          return !q || s.slash.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
        })
        .slice(0, 8)
    : [];
  const activeSlash = slashSuggestions.length ? Math.min(slashIdx, slashSuggestions.length - 1) : 0;
  const pickSlash = (s: SlashSuggestion) => {
    write(freshDraft('/' + s.slash + ' ', attachments.map((x) => x.id)));
    setSlashIdx(0);
    setSlashDismissed(false);
    textarea.current?.focus();
  };

  // ---------- transcript rows ----------
  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    const items = feed?.items || [];
    let sawImported = false,
      divided = false;
    for (let i = 0; i < items.length; i++) {
      const m = items[i];
      if (m.origin === 0) sawImported = true;
      if (m.origin === 1 && sawImported && !divided && chat.source !== 'local') {
        out.push({ t: 'divider', at: m.at });
        divided = true;
      }
      if (m.role === 'note') {
        const steps = [m];
        while (i + 1 < items.length && items[i + 1].role === 'note') steps.push(items[++i]);
        const last = i === items.length - 1;
        out.push({ t: 'run', steps, account: steps.find((s) => s.account)?.account || '', active: last && chat.state === 'running', key: keyOf(m) });
        continue;
      }
      out.push({ t: 'msg', m });
    }
    return out;
  }, [feed, chat.state, chat.source]);

  const providerOf = (name: string) => accounts.find((a) => a.label === name)?.provider;
  const turnStatus = (): { tone: Tone; text: string } | null => {
    if (!pending) return null;
    return {
      sending: { tone: 'run' as Tone, text: L('发送中', 'Sending') },
      queued: { tone: 'wait' as Tone, text: L('等待网络', 'Waiting for connection') },
      unknown: { tone: 'att' as Tone, text: L('送达状态未知', 'Delivery unknown') },
      checking: { tone: 'run' as Tone, text: L('正在核对上一条…', 'Checking previous result…') },
    }[pending.status];
  };

  // ---------- composer state line, driven by the same responder ----------
  let cst: { tone: Tone; text: string } = {
    tone: 'info',
    text: L('Enter 发送 · Shift+Enter 换行', 'Enter sends · Shift+Enter adds a line'),
  };
  if (pending?.status === 'sending') cst = { tone: 'run', text: L('正在发送你的消息…', 'Sending your message…') };
  else if (pending?.status === 'queued')
    cst = { tone: 'wait', text: L('离线中。恢复网络后只发送一次。', "Offline. Your message sends once when you're back online.") };
  else if (pending?.status === 'unknown' || pending?.status === 'checking')
    cst = { tone: 'att', text: L('先核对上一条消息，再继续发送', 'Check your previous message before sending again') };
  else if (permissions.length) cst = { tone: 'att', text: L(next.name + ' 在上方等待你的批准。', next.name + ' is waiting for your approval above.') };
  else if (chat.state === 'running') cst = { tone: 'run', text: L(next.name + ' 正在处理，你可以先写下一条。', next.name + ' is working. You can write your next message.') };
  else if (chat.state === 'attention') cst = { tone: 'att', text: L('先核对上方结果，再继续。', 'Check the uncertain result above before continuing.') };
  else if (chat.state === 'waiting') cst = { tone: 'wait', text: next.why };
  else if (chat.state === 'desktop') cst = { tone: 'wait', text: L('等待你在桌面端发送并回填结果', 'Waiting for you to send it in the desktop app') };
  else if (chat.state === 'review') cst = { tone: 'ok', text: L('任务待验收', 'Task ready for review') };
  else if (chat.state === 'paused') cst = { tone: 'wait', text: L('任务已暂停，可在任务页恢复。', 'Task paused. Resume it from the task page.') };
  else if (next.waiting && project.preview.mode === 'verify') cst = { tone: 'att', text: next.why };
  const sendLabel = pending?.status === 'sending' ? L('发送中…', 'Sending…') : L('发送', 'Send');

  const nextGateway = !busy && next.accountId ? accounts.find((a) => a.id === next.accountId && a.provider === 'gateway') : undefined;
  const titleOnly = chat.source !== 'local' && feed && importedCount === 0 && !feed.items.length;
  const firstContinuation = chat.source !== 'local' && !chat.archived && !(feed?.items || []).some((m) => m.origin === 1);
  const srcName = PROV[chat.source].name();
  const origin =
    chat.source === 'local'
      ? L('在 Multi-AI 中创建', 'Created in Multi-AI')
      : importedCount || !feed
      ? L('历史来自 ' + srcName, 'History from ' + srcName)
      : L('标题来自 ' + srcName, 'Title from ' + srcName);
  const taskTone: Tone | null = chat.taskId
    ? ({ running: 'run', waiting: 'wait', attention: 'att', paused: 'wait', review: 'ok', done: 'done', desktop: 'wait', draft: 'info' } as const)[chat.state || 'draft']
    : null;

  const showViewReq = permissions.length > 0 && !permVisible;
  const checkPerm = () => {
    const sc = scroller.current,
      el = sc?.querySelector<HTMLElement>('.perm-card');
    if (!sc || !el) return setPermVisible(true);
    const a = sc.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    setPermVisible(b.top >= a.top - 1 && b.bottom <= a.bottom + 1);
  };
  useEffect(checkPerm, [permissions.length, feed]);

  const decide = (p: Permission, allow: boolean) => {
    // Decisions are idempotent on the request id; a repeated click records one decision.
    if (decided.some((d) => d.id === p.id)) return;
    setDecided((d) => [...d, { id: p.id, allow, title: p.title, at: Date.now() }]);
    guard(() => call({ type: 'approval', id: p.id, allow }));
  };
  const reconcile = (text: string, rerun: boolean) =>
    guard(async () => {
      await call({ type: 'task.reconcile', taskId: chat.taskId!, text });
      if (rerun) await call({ type: 'task.start', taskId: chat.taskId! });
    });

  const narrowHeader = narrow;
  return (
    <>
      <div className="vh">
        <h1 className="ct" title={chat.title}>
          {chat.title}
        </h1>
        {!narrowHeader && (
          <span className="chip origin" title={L('这段对话的历史来源', "Where this chat's history came from")}>
            <PM p={chat.source} />
            {origin}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {chat.archived && <Chip tone="info">{L('已归档', 'Archived')}</Chip>}
        {chat.taskId && taskTone && (
          <button className="btn btn-g sm" onClick={openTask}>
            <Chip tone={taskTone} bare />
            {(narrowHeader ? '' : L('任务：', 'Task: ')) + stateLabel(chat.state || 'draft')}
          </button>
        )}
        <button
          className="btn btn-s md"
          data-details-trigger="header"
          aria-expanded={detailsOpen}
          aria-haspopup={narrow ? 'dialog' : undefined}
          aria-controls={narrow ? 'details-dlg' : 'details-panel'}
          onClick={() => onDetails('header')}
        >
          {L('详情', 'Details')}
        </button>
      </div>
      <div
        ref={scroller}
        className="scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          const b = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (b !== atBottom) setAtBottom(b);
          if (b && unseen) {
            setUnseen(0);
            setLiveMsg('');
          }
          checkPerm();
          saveAnchor();
        }}
      >
        <div className="read" role="log" aria-label={L('消息', 'Messages')}>
          {feed?.more && (
            <div style={{ textAlign: 'center' }}>
              <button className="btn btn-g sm" disabled={pages > feed.pages} onClick={() => setPages((n) => n + 1)}>
                {L('显示更早的消息', 'Show earlier messages')}
              </button>
            </div>
          )}
          {!feed && !readError && <p className="hint" style={{ textAlign: 'center', paddingTop: 40 }}>{L('正在读取对话…', 'Reading this chat…')}</p>}
          {readError && <div className="inl fail" role="alert" style={{ margin: '16px 0 0' }}>{readError}</div>}
          {chat.issue && <div className="inl wait" style={{ margin: '16px 0 0' }}><span className="grow">{chat.issue}</span></div>}
          {feed && !feed.items.length && !pending && (
            <div style={{ padding: '80px 0 0', textAlign: 'center', color: 'var(--text-3)' }}>
              <p style={{ fontSize: 15, margin: '0 0 6px', color: 'var(--text-2)' }}>
                {titleOnly
                  ? L('只导入了对话标题', 'Only the chat title was imported')
                  : L('在 ' + project.name + ' 新建的对话', 'New chat in ' + project.name)}
              </p>
              <p style={{ margin: '0 auto', maxWidth: 460, lineHeight: '19px' }}>
                {titleOnly
                  ? L(srcName + ' 只导出了标题，没有消息，这里的历史从你的下一条消息开始。', srcName + " exported this chat's title without its messages, so the history here starts with your next message.")
                  : L('你的第一条消息会发给 ' + next.name + ' · ' + next.why + '。', 'Your first message goes to ' + next.name + ' · ' + next.why + '.')}
              </p>
            </div>
          )}
          {rows.map((r) => {
            if (r.t === 'divider')
              return (
                <div className="divd" role="separator" key={'div-' + r.at}>
                  {L('在 Multi-AI 中继续 · ' + when(r.at), 'Continued in Multi-AI · ' + when(r.at))}
                </div>
              );
            if (r.t === 'run') {
              const prov = providerOf(r.account);
              if (r.active)
                return (
                  <section className="card msg" key={r.key} data-key={r.key} aria-label={L(r.account + ' 的进展', r.account + ' activity')}>
                    <div className="cardh">
                      {prov && <PM p={prov} size="lg" />}
                      <span className="grow">{r.account || L('执行器', 'Executor')}</span>
                      <Chip tone="run">{L('进行中', 'Working')}</Chip>
                    </div>
                    <div className="cardb">
                      {r.steps.map((s) => (
                        <div className="step" key={keyOf(s)} id={'msg-' + keyOf(s)}>
                          <Chip tone="done" bare />
                          <span>{s.text}</span>
                          <span className="tm">{clock(s.at)}</span>
                        </div>
                      ))}
                    </div>
                  </section>
                );
              const open = !!expanded[r.key];
              return (
                <div className="hline msg" key={r.key} data-key={r.key}>
                  <button className="hbtn" aria-expanded={open} onClick={() => setExpanded((x) => ({ ...x, [r.key]: !open }))}>
                    <Chip tone="done" bare />
                    <span>
                      {(r.account ? r.account + ' · ' : '') +
                        plural(r.steps.length, '个步骤', 'step', 'steps') +
                        ' · ' +
                        clock(r.steps[r.steps.length - 1].at)}
                    </span>
                    <Chev />
                  </button>
                  {open && (
                    <div className="hpanel">
                      {r.steps.map((s) => (
                        <div className="step" key={keyOf(s)} id={'msg-' + keyOf(s)}>
                          <span>{s.text}</span>
                          <span className="tm">{clock(s.at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }
            const m = r.m,
              k = keyOf(m),
              cls = flash === k ? ' flash' : '';
            if (m.role === 'user')
              return (
                <div className={'u msg' + cls} id={'msg-' + k} data-key={k} key={k}>
                  <div className="bub">
                    <MessageAttachments items={m.attachments} />
                    {userText(m.text)}
                  </div>
                  <div className="meta">
                    <span>{when(m.at, true)}</span>
                    {m.origin === 1 && <Chip tone="ok" style={{ height: 18, fontSize: 11 }}>{L('已发送', 'Sent')}</Chip>}
                  </div>
                </div>
              );
            if (m.role === 'handoff') {
              const open = !!expanded[k];
              return (
                <div className="hline msg" key={k} id={'msg-' + k} data-key={k}>
                  <button className="hbtn" aria-expanded={open} onClick={() => setExpanded((x) => ({ ...x, [k]: !open }))}>
                    <Chip tone="done" bare glyph="→" />
                    <span>
                      <span className="num">{clock(m.at)}</span> · {L(m.account + ' 接手了任务', m.account + ' took over')}
                    </span>
                    <Chev />
                  </button>
                  {open && (
                    <div className="hpanel">
                      <div>
                        <b>{L('原因。', 'Why.')}</b> {coreText(m.text)}
                      </div>
                      <div>
                        <b>{m.account}.</b>{' '}
                        {L('带着目标、已改文件和未完成的检查继续。不需要你操作。', 'Continues with the goal, changed files and open checks. Nothing for you to do.')}
                      </div>
                      {chat.taskId && (
                        <div>
                          <button className="btn btn-s sm" onClick={openTask}>
                            {L('查看交接详情', 'View handoff details')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            }
            const prov: Account['provider'] | 'local' = m.origin === 0 ? chat.source : providerOf(m.account) || 'local';
            const who = m.account || PROV[chat.source].name();
            return (
              <article className={'ai msg' + cls} id={'msg-' + k} data-key={k} key={k} aria-label={L(who + ' 的回复', 'Reply from ' + who)}>
                <div className="who">
                  <PM p={prov} size="lg" />
                  {who}
                  <small>
                    {(m.origin === 0 ? L('导入自 ', 'via ') + PROV[chat.source].name() : 'Multi-AI') + ' · ' + when(m.at, true)}
                  </small>
                </div>
                <MessageAttachments items={m.attachments} />
                <Prose text={m.text} id={'pt-' + k} />
              </article>
            );
          })}
          {pending && (
            <div className="u msg" data-key="pending">
              <div className="bub">{pending.text}</div>
              <div className="meta">
                <span>{clock(pending.at)}</span>
                {(() => {
                  const s = turnStatus()!;
                  return <Chip tone={s.tone} style={{ height: 18, fontSize: 11 }}>{s.text}</Chip>;
                })()}
              </div>
              {pending.status === 'unknown' && (
                <div className="card att" style={{ margin: '8px 0 0', maxWidth: 560, alignSelf: 'flex-end' }}>
                  <div className="cardb">
                    <span style={{ lineHeight: '19px', color: 'var(--text)' }}>
                      {L(
                        '在 ' + next.name + ' 确认之前连接中断了。再发送前请先核对，避免发送两次。',
                        'Multi-AI lost the connection before ' + next.name + " confirmed this message. Check before sending anything else, so it isn't sent twice.",
                      )}
                    </span>
                    <div className="actions">
                      <button className="btn btn-p md" onClick={() => void deliver({ ...pending, status: 'checking' })}>
                        {L('核对上一次结果', 'Check previous result')}
                      </button>
                      <button className="btn btn-s md" onClick={moveBack}>
                        {L('放回草稿', 'Move back to draft')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          {chat.state === 'waiting' && (
            <section className="ho msg waitq" aria-label={L('等待额度', 'Waiting for quota')}>
              <div className="hoh">{L('等待额度恢复', 'Waiting for quota')}</div>
              <div className="foot" style={{ gridColumn: '1/-1' }}>
                <Chip tone="wait">{chat.wake ? L(clock(chat.wake) + ' 复核', 'Checks again at ' + clock(chat.wake)) : L('等待中', 'Waiting')}</Chip>
                <span style={{ flex: 1, minWidth: 160, lineHeight: '18px' }}>{chat.reason || next.short}</span>
                <button className="btn btn-s sm" onClick={openTask}>{L('打开任务', 'Open task')}</button>
              </div>
            </section>
          )}
          {chat.state === 'attention' && (
            <section className="card msg att" aria-label={L('结果需要核对', 'Outcome needs checking')}>
              <div className="cardh">
                <Chip tone="att">{L('结果未知 · 需要你核对', 'Outcome unknown · needs your check')}</Chip>
                <span className="grow" />
              </div>
              <div className="cardb">
                <p style={{ margin: 0, lineHeight: '20px' }}>
                  {chat.reason ||
                    L('结果到达前连接中断，在你核对之前 Multi-AI 不会重新运行。', "The connection dropped before a result arrived, so Multi-AI won't run it again until you check.")}
                </p>
                <span style={{ fontWeight: 600 }}>{L('你核对的结果是？', 'What did you verify?')}</span>
                <div className="actions">
                  <button className="btn btn-s" onClick={() => reconcile(L('核对通过：测试都已通过', 'Verified: the tests passed'), false)}>
                    {L('测试都通过了', 'Both tests passed')}
                  </button>
                  <button className="btn btn-s" onClick={() => reconcile(L('核对结果：有测试失败', 'Verified: a test failed'), false)}>
                    {L('有测试失败', 'A test failed')}
                  </button>
                  <button className="btn btn-p" onClick={() => reconcile(L('核对后要求再运行一次', 'Asked to run the tests once more'), true)}>
                    {L('再运行一次测试', 'Run the tests once more')}
                  </button>
                </div>
              </div>
            </section>
          )}
          {decided.map((d) => (
            <div className="hline msg" key={'d-' + d.id}>
              <div className="hbtn" tabIndex={-1} style={{ cursor: 'default' }}>
                <Chip tone={d.allow ? 'ok' : 'fail'} bare />
                <span>
                  {clock(d.at) + ' · ' + (d.allow ? L('已允许一次：', 'Allowed once: ') : L('已拒绝：', 'Denied: ')) + d.title}
                </span>
              </div>
            </div>
          ))}
          {permissions
            .filter((p) => !decided.some((d) => d.id === p.id))
            .map((p) => (
              <section className="card msg att perm-card" id={'perm-' + p.id} key={p.id} role="group" aria-labelledby={'permq-' + p.id}>
                <div className="cardb" style={{ paddingTop: 12 }}>
                  <h3 className="permq" id={'permq-' + p.id} tabIndex={-1}>
                    {p.title}
                  </h3>
                  <dl className="kv">
                    <dt>{L('项目', 'Project')}</dt>
                    <dd>{project.name + ' · ' + project.path}</dd>
                    <dt>{L('内容', 'Request')}</dt>
                    <dd style={{ whiteSpace: 'pre-wrap' }}>{p.description}</dd>
                  </dl>
                  <div className="actions">
                    <button className="btn btn-p md" onClick={() => decide(p, true)}>
                      {L('允许一次', 'Allow once')}
                    </button>
                    <button className="btn btn-s md" onClick={() => decide(p, false)}>
                      {L('拒绝', 'Deny')}
                    </button>
                    <span className="hint">{L('你选择之前不会运行任何内容。', 'Nothing runs until you choose.')}</span>
                  </div>
                </div>
              </section>
            ))}
          {chat.state === 'review' && (
            <section className="card msg" aria-label={L('结果', 'Result')}>
              <div className="cardb" style={{ paddingTop: 12, gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-3)' }}>
                  {lastAI && <PM p={providerOf(lastAI.account) || 'local'} />}
                  {(lastAI?.account || '') + (lastAI ? ' · ' + clock(lastAI.at) : '')}
                  <span style={{ flex: 1 }} />
                  <Chip tone="ok">{L('待验收', 'Ready for review')}</Chip>
                </div>
                {lastAI && <p className="res-head">{lastAI.text.split('\n').find((l) => l.trim())?.replace(/[#*`]/g, '').slice(0, 200)}</p>}
                <div className="actions">
                  <button className="btn btn-p md" data-review-trigger="true" onClick={openTask}>
                    {L('查看改动', 'Review changes')}
                  </button>
                </div>
              </div>
            </section>
          )}
          <div style={{ height: 8 }} />
        </div>
      </div>
      <div className="sr" role="status" aria-live="polite">
        {liveMsg}
      </div>
      {(!atBottom || showViewReq) && (
        <div className="newrow">
          {(unseen > 0 || !atBottom) && (
            <button
              className={'btn md ' + (unseen > 0 ? 'btn-s' : 'btn-g')}
              onClick={() => {
                const el = scroller.current;
                if (el) el.scrollTop = el.scrollHeight;
                setUnseen(0);
                setAtBottom(true);
                setLiveMsg('');
                textarea.current?.focus();
              }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M6 1.5v9M2.5 7L6 10.5 9.5 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              {unseen > 0
                ? L(unseen + ' 条新回复 · 跳到最新', unseen === 1 ? '1 new reply · Jump to latest' : unseen + ' new replies · Jump to latest')
                : L('跳到最新', 'Jump to latest')}
            </button>
          )}
          {showViewReq && (
            <button
              className="btn btn-g md"
              onClick={() => {
                jumpDone.current = null;
                const sc = scroller.current,
                  card = sc?.querySelector<HTMLElement>('.perm-card');
                if (sc && card) {
                  sc.scrollTop = Math.max(0, card.offsetTop + card.offsetHeight + 16 - sc.clientHeight);
                  card.querySelector<HTMLElement>('.permq')?.focus({ preventScroll: true });
                }
                setPermVisible(true);
              }}
            >
              {L('查看请求', 'View request')}
            </button>
          )}
        </div>
      )}
      <div className="comp">
        <div className="compin">
          {firstContinuation && (
            <div className="cnote">
              <Chip tone="info" bare />
              <span>
                {(importedCount
                  ? L('继续 ' + srcName + ' 的对话。', 'Continues the ' + srcName + ' chat.')
                  : L('标题导入自 ' + srcName + '。', 'Title imported from ' + srcName + '.')) +
                  ' ' +
                  L(next.name + ' 在这里回复，新回复保存在 Multi-AI。', next.name + ' answers here; new replies are saved in Multi-AI.')}
              </span>
            </div>
          )}
          {chat.archived ? (
            <div className="cbox" style={{ padding: 14, display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ flex: 1, color: 'var(--text-2)' }}>{L('这段对话已归档，恢复后才能继续。', 'This chat is archived. Restore it to continue.')}</span>
              <button className="btn btn-p" onClick={() => guard(() => call({ type: 'chat.archive', chatId: chat.id, value: false }))}>
                {L('恢复对话以继续', 'Restore chat to continue')}
              </button>
            </div>
          ) : (
            <div className={'cbox' + (dz.dragging ? ' drag-over' : '')} {...dz.dropProps}>
              {slashSuggestions.length > 0 && (
                <div className="slash-popover" role="listbox" aria-label={L('插件命令与技能', 'Plugin commands and skills')}>
                  {slashSuggestions.map((s, i) => (
                    <button
                      key={s.kind + ':' + s.slash}
                      type="button"
                      role="option"
                      aria-selected={i === activeSlash}
                      className={'slash-option' + (i === activeSlash ? ' active' : '')}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickSlash(s);
                      }}
                    >
                      <code className="ic">/{s.slash}</code>
                      <span className="hint">{s.kind === 'skill' ? L('技能', 'Skill') : s.ecosystem}</span>
                      <small>{s.description}</small>
                    </button>
                  ))}
                </div>
              )}
              <div className="att-strip">
                <ComposerAttachmentStrip items={attachments} onRemove={removeAttachment} />
              </div>
              <label className="sr" htmlFor="composer">
                {L('发给 ' + next.name + ' 的消息', 'Message to ' + next.name)}
              </label>
              <textarea
                id="composer"
                ref={textarea}
                rows={2}
                placeholder={next.accountId ? L('给 ' + next.name + ' 发消息…', 'Message ' + next.name + '…') : L('暂时没有账号可以回复', 'No account can answer right now')}
                value={draft.text}
                aria-describedby="cstate"
                onPaste={dz.onPaste}
                onChange={(e) => {
                  setSlashDismissed(false);
                  setSlashIdx(0);
                  write(freshDraft(e.target.value, attachments.map((x) => x.id)));
                  e.target.style.height = 'auto';
                  e.target.style.height = Math.min(180, e.target.scrollHeight) + 'px';
                }}
                onSelect={(e) => {
                  const t = e.currentTarget;
                  localStorage.setItem(selKey, JSON.stringify([t.selectionStart, t.selectionEnd]));
                }}
                onCompositionStart={() => {
                  composingNow.current = true;
                  setComposing(true);
                }}
                onCompositionEnd={() => {
                  composingNow.current = false;
                  compEndAt.current = Date.now();
                  setComposing(false);
                }}
                onKeyDown={(e) => {
                  const ime = composingNow.current || e.nativeEvent.isComposing || e.keyCode === 229 || Date.now() - compEndAt.current < 30;
                  if (slashSuggestions.length && !ime) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const d = e.key === 'ArrowDown' ? 1 : -1;
                      setSlashIdx((i) => (i + d + slashSuggestions.length) % slashSuggestions.length);
                      return;
                    }
                    if (e.key === 'Tab') {
                      e.preventDefault();
                      pickSlash(slashSuggestions[activeSlash]);
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setSlashDismissed(true);
                      return;
                    }
                  }
                  if (e.key !== 'Enter' || e.shiftKey || ime) return;
                  e.preventDefault();
                  if (slashSuggestions.length && draft.text.trim() === '/') return pickSlash(slashSuggestions[activeSlash]);
                  send();
                }}
              />
              {attachError && (
                <p role="alert" className="hint" style={{ color: 'var(--fail)', margin: '0 14px' }}>
                  {attachError}
                </p>
              )}
              <div className="cbar">
                <span id="cstate" role="status" style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 150px', minWidth: 0 }}>
                  <Chip tone={cst.tone} bare />
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{cst.text}</span>
                </span>
                {composing && <Chip tone="info" style={{ height: 18, fontSize: 11 }}>{L('输入法组字中 · Enter 确认', 'Composing · Enter confirms')}</Chip>}
                <AttachmentPickerButton
                  disabled={!!pending}
                  staging={dz.staging}
                  openPicker={() => void dz.openPicker()}
                  fileInputRef={dz.fileInputRef}
                  onFilesSelected={(files) => void dz.ingestFiles(files)}
                />
                {nextGateway && nextGateway.modelCatalog.length > 1 && (
                  <select
                    className="modelsel"
                    aria-label={L('切换模型', 'Switch model')}
                    value={nextGateway.model}
                    onChange={(e) => {
                      const model = e.target.value;
                      guard(() => call({ type: 'account.selectModel', accountId: nextGateway.id, model }));
                    }}
                  >
                    {nextGateway.modelCatalog.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                )}
                {chat.state === 'running' && (
                  <button className="btn btn-s md" onClick={() => guard(() => call({ type: 'task.pause', taskId: chat.taskId! }))}>
                    {L('暂停任务', 'Pause task')}
                  </button>
                )}
                <button
                  ref={whyBtn}
                  className="nextbtn"
                  aria-expanded={whyOpen}
                  aria-controls="why-row"
                  onClick={() => setWhyOpen(!whyOpen)}
                  onKeyDown={(e) => closeWhyOnEscape(e)}
                >
                  {L('下一条回复 ·', 'Next reply ·')}
                  <PM p={accounts.find((a) => a.id === next.accountId)?.provider || 'local'} />
                  <b>{next.name}</b>
                  <svg className="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                    <path d="M2 3.5L5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                </button>
                {whyOpen && (
                  <div
                    className="whyrow"
                    style={{ order: 99, flex: '1 1 100%', margin: '2px -8px -8px -10px' }}
                    id="why-row"
                    role="region"
                    aria-label={L('为什么由 ' + next.name + ' 回复', 'Why ' + next.name + ' answers next')}
                    onKeyDown={(e) => closeWhyOnEscape(e)}
                  >
                    <span style={{ flex: '1 1 260px' }}>{next.short}</span>
                    <button className="btn btn-g sm" id="why-more" onClick={() => onDetails('more')}>
                      {L('更多详情', 'More details')}
                    </button>
                    {!next.accountId && (
                      <button className="btn btn-g sm" onClick={openSettings}>
                        {L('编辑顺序', 'Edit order')}
                      </button>
                    )}
                    <button
                      className="btn btn-g sm"
                      onClick={() => {
                        setWhyOpen(false);
                        whyBtn.current?.focus();
                      }}
                    >
                      {L('关闭', 'Close')}
                    </button>
                  </div>
                )}
                <button
                  className={'btn md ' + (canSend ? 'btn-p' : 'btn-s dis')}
                  aria-disabled={!canSend}
                  onClick={send}
                  title={L('发送 (Enter)', 'Send (Enter)')}
                >
                  {sendLabel}
                  <span className="kbd">↵</span>
                </button>
              </div>
            </div>
          )}
          {dz.dragging && <p className="hint" style={{ textAlign: 'center', margin: '6px 0 0' }}>{L('松开以添加图片或文件', 'Drop to attach images or files')}</p>}
          <p className="sr">{L('快捷键：' + mod + 'N 新建对话', 'Shortcut: ' + mod + 'N new chat')}</p>
        </div>
      </div>
    </>
  );
  function closeWhyOnEscape(e: React.KeyboardEvent) {
    if (e.key !== 'Escape' || !whyOpen) return;
    e.preventDefault();
    e.stopPropagation();
    setWhyOpen(false);
    whyBtn.current?.focus();
  }
}
export function Chev() {
  return (
    <svg className="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M3.5 1.5L7 5l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
export { Terminal };
