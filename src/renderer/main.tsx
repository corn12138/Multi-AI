import { workbench } from './bridge';
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { Account, Conversation, Project, SearchHit, Snapshot, Task } from '../shared/types';
import { L, useLang, when, clock, windowName } from './i18n';
import { call, Chip, Dialog, PM, PROV, errorText, pathHint, projectTile, stateLabel, trapTab, type Guard, type Say, type Tone } from './ui';
import { units, excerpt } from './blocks';
import { hasDraft, primary, reading, responder } from './model';
import { ChatView, type ChatMeta, type ChatTarget } from './chat';
import { AccountsView } from './accounts';
import { ProjectView } from './project';
import { SettingsView, type Theme } from './settings';
import { TaskView } from './task';
import { PluginsView } from './plugins';
import { localize } from './coreText';
import { UpdatePopover, useUpdates } from './updates';
import { AccountForm, AddAccount, HistoryForm, NewTask } from './forms';
import { hideWindow, mod, on, onFocusChange, platform, quitApp, trayStatus } from './native';
import './legacy.css';
import './shell.css';

type View = 'empty' | 'chat' | 'project' | 'accounts' | 'task' | 'settings' | 'plugins';
type Page = { view: View; project?: string; chat?: string; task?: string };
type Pop =
  | { type: 'account'; id: string }
  | { type: 'add-account' }
  | { type: 'history'; id: string }
  | { type: 'new-task'; id: string }
  | null;
type Dlg = 'close' | 'quit' | 'remove-project' | null;
const ACTIVE = ['running', 'waiting', 'desktop', 'attention'];
const readPage = (): Page => {
  try {
    const p = JSON.parse(localStorage.getItem('multi-ai.page') || 'null');
    if (p && typeof p.view === 'string') return p;
  } catch {}
  return { view: 'empty' };
};

function App() {
  const lang = useLang();
  const [raw, setData] = useState<Snapshot | null>(null),
    [tick, setTick] = useState(0),
    [page, setPage] = useState<Page>(readPage),
    [target, setTarget] = useState<ChatTarget>(null),
    [pop, setPop] = useState<Pop>(null),
    [dlg, setDlg] = useState<Dlg>(null),
    [toast, setToast] = useState<{ text: string; action?: () => void; label?: string; error?: boolean } | null>(null),
    [width, setWidth] = useState(window.innerWidth),
    [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem('multi-ai.theme') as Theme) || 'system'),
    [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches),
    [reduce, setReduceState] = useState(() => localStorage.getItem('multi-ai.reduceMotion') === '1'),
    [panelPinned, setPanelPinned] = useState(() => localStorage.getItem('multi-ai.detailsPinned') === '1'),
    [panelOpen, setPanelOpen] = useState(() => localStorage.getItem('multi-ai.detailsPinned') === '1'),
    [drawerFrom, setDrawerFrom] = useState<'header' | 'more' | null>(null),
    [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
      try {
        return JSON.parse(localStorage.getItem('multi-ai.expanded') || '{}');
      } catch {
        return {};
      }
    }),
    [query, setQuery] = useState(''),
    [searchIdx, setSearchIdx] = useState(0),
    [hits, setHits] = useState<SearchHit[]>([]),
    [ctx, setCtx] = useState<{ chat: Conversation; x: number; y: number } | null>(null),
    [renaming, setRenaming] = useState<string | null>(null),
    [offline, setOffline] = useState(!navigator.onLine),
    [inactive, setInactive] = useState(false),
    [pickerCancelled, setPickerCancelled] = useState(false),
    [meta, setMeta] = useState<ChatMeta | null>(null),
    [updOpen, setUpdOpen] = useState(false),
    [openError, setOpenError] = useState('');
  // Core-written sentences follow the interface language, including ones saved before a switch.
  const data = useMemo(() => raw && localize(raw), [raw, lang]);
  const revision = useRef(0),
    searchEl = useRef<HTMLInputElement>(null),
    lastFocus = useRef<HTMLElement | null>(null),
    toastTimer = useRef(0),
    inFlight = useRef(new Set<string>());
  const updates = useUpdates();

  const say: Say = useCallback((text, options = {}) => {
    setToast({ text, ...options });
    clearTimeout(toastTimer.current);
    // Errors and undo need time to read and act on.
    toastTimer.current = window.setTimeout(() => setToast(null), options.error || options.action ? 10000 : 4200);
  }, []);
  const reload = useCallback(async () => {
    const version = ++revision.current;
    const s = await call<Snapshot>({ type: 'state' });
    if (version !== revision.current) return;
    setData(s);
    setOpenError('');
    setTick((n) => n + 1);
  }, []);
  useEffect(() => {
    void reload().catch(reloadFailed);
    let timer: number | undefined;
    const off = workbench.subscribe(() => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void reload().catch(reloadFailed);
      }, 65);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [reload, say]);
  // Before the first snapshot there is no window to show a toast in, so the opening screen shows it.
  const reloadFailed = (e: unknown) => {
    setOpenError(errorText(e));
    say(errorText(e), { error: true });
  };
  const guard: Guard = (fn, key) => {
    if (key && inFlight.current.has(key)) return;
    if (key) inFlight.current.add(key);
    void (async () => {
      try {
        await fn();
        await reload();
      } catch (e) {
        say(errorText(e), { error: true });
      } finally {
        if (key) inFlight.current.delete(key);
      }
    })();
  };

  // ---------- environment ----------
  useEffect(() => {
    const r = () => setWidth(window.innerWidth);
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const m = () => setSystemDark(mq.matches);
    const up = () => setOffline(false),
      down = () => setOffline(true);
    const track = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target !== document.body) lastFocus.current = e.target;
    };
    addEventListener('resize', r);
    mq.addEventListener('change', m);
    addEventListener('online', up);
    addEventListener('offline', down);
    document.addEventListener('focusin', track);
    const offs = [
      onFocusChange((f) => setInactive(!f)),
      on('window:restored', () => {
        // Return to where the developer left: the last focused control, else the composer.
        const el = lastFocus.current;
        if (el?.isConnected) el.focus();
        else document.getElementById('composer')?.focus();
      }),
    ];
    return () => {
      removeEventListener('resize', r);
      mq.removeEventListener('change', m);
      removeEventListener('online', up);
      removeEventListener('offline', down);
      document.removeEventListener('focusin', track);
      offs.forEach((f) => f());
    };
  }, []);
  const setTheme = (t: Theme) => {
    setThemeState(t);
    localStorage.setItem('multi-ai.theme', t);
  };
  const setReduce = (v: boolean) => {
    setReduceState(v);
    localStorage.setItem('multi-ai.reduceMotion', v ? '1' : '0');
  };
  const dark = theme === 'dark' || (theme === 'system' && systemDark);

  // ---------- navigation ----------
  const go = (next: Page, t: ChatTarget = null) => {
    setPage(next);
    setTarget(t);
    setCtx(null);
    setUpdOpen(false);
    setDrawerFrom(null);
    if (next.view === 'chat' && next.chat !== page.chat) {
      setMeta(null);
      setPanelOpen(panelPinned);
    }
    if (next.project) setExpanded((x) => (x[next.project!] ? x : { ...x, [next.project!]: true }));
    localStorage.setItem('multi-ai.page', JSON.stringify(next));
  };
  useEffect(() => localStorage.setItem('multi-ai.expanded', JSON.stringify(expanded)), [expanded]);
  const openChat = (c: Conversation, t: ChatTarget = null) => go({ view: 'chat', project: c.projectId, chat: c.id }, t);
  const openFolder = () =>
    guard(async () => {
      const before = new Set(data?.projects.map((p) => p.id));
      const id = await call<string | null>({ type: 'project.open' });
      if (!id) {
        // The picker returns null on cancel: no error, just a quiet note.
        setPickerCancelled(true);
        return;
      }
      setPickerCancelled(false);
      const s = await call<Snapshot>({ type: 'state' });
      setData(s);
      const p = s.projects.find((x) => x.id === id);
      if (before.has(id) && p)
        say(L(p.name + '（' + pathHint(p.path) + '）已经打开，正在显示。', p.name + ' (' + pathHint(p.path) + ') is already open. Showing it.'));
      go({ view: 'project', project: id });
    }, 'open-folder');
  const newChat = (projectId: string) =>
    guard(async () => {
      const id = await call<string>({ type: 'chat.create', projectId });
      await reload();
      const p = data?.projects.find((x) => x.id === projectId);
      go({ view: 'chat', project: projectId, chat: id });
      if (p) say(L('已在 ' + p.name + ' 新建对话', 'New chat in ' + p.name + ' · ' + pathHint(p.path)));
    }, 'new-chat');

  // ---------- derived ----------
  const project = data?.projects.find((p) => p.id === page.project) || null;
  const chat = data?.conversations.find((c) => c.id === page.chat && c.projectId === page.project) || null;
  const task = data?.tasks.find((t) => t.id === page.task) || null;
  const view: View = !data
    ? 'empty'
    : !data.projects.length && !['accounts', 'plugins'].includes(page.view)
    ? 'empty'
    : page.view === 'chat' && !chat
    ? project
      ? 'project'
      : 'empty'
    : (page.view === 'project' || page.view === 'settings') && !project
    ? 'empty'
    : page.view === 'task' && !task
    ? 'empty'
    : page.view;
  const narrow = width < 1240,
    tiny = width < 1100;
  const sbW = tiny ? 236 : width > 1600 ? 288 : 272;
  const activeTasks = data?.tasks.filter((t) => ACTIVE.includes(t.state)) || [];
  const runningTask = data?.tasks.find((t) => t.state === 'running');
  const accountName = (id?: string) => data?.accounts.find((a) => a.id === id)?.label || '';

  // Land somewhere sensible when the stored page no longer exists.
  useEffect(() => {
    if (!data) return;
    if (view === 'empty' && data.projects.length) go({ view: 'project', project: data.projects[0].id });
  }, [data, view]);

  // ---------- native shell wiring ----------
  const onClose = useEffectEvent(() => {
    if (activeTasks.length) setDlg('close');
    else void hideWindow();
  });
  const onQuit = useEffectEvent(() => {
    if (activeTasks.length) setDlg('quit');
    else void quitApp();
  });
  const pauseRunning = useEffectEvent(() => {
    for (const t of data?.tasks.filter((x) => x.state === 'running' || x.state === 'waiting') || [])
      guard(() => call({ type: 'task.pause', taskId: t.id }));
  });
  const openFromNotification = useEffectEvent(({ taskId }: { taskId?: string }) => {
    const t = data?.tasks.find((x) => x.id === taskId);
    if (!t) return;
    const c = data?.conversations.find((x) => x.taskId === t.id);
    if (c) openChat(c);
    else go({ view: 'task', project: t.projectId, task: t.id });
  });
  const checkFromTray = useEffectEvent(() => {
    setUpdOpen(true);
    void updates.check();
  });
  useEffect(() => {
    const offs = [
      on('window:close-requested', () => onClose()),
      on('app:quit-requested', () => onQuit()),
      on('tray:pause', () => pauseRunning()),
      on('tray:check-updates', () => checkFromTray()),
      on<{ taskId?: string }>('notification:open', (p) => openFromNotification(p)),
    ];
    return () => offs.forEach((f) => f());
  }, []);
  useEffect(() => {
    if (!data) return;
    const status = runningTask
      ? L(runningTask.title + ' 进行中', runningTask.title + ' · working')
      : activeTasks.length
      ? L(activeTasks.length + ' 个任务需要关注', activeTasks.length + ' tasks need attention')
      : L('没有进行中的任务', 'No task running');
    void trayStatus(
      {
        open: L('打开工作台', 'Open workbench'),
        pause: L('暂停任务', 'Pause task'),
        updates: L('检查更新…', 'Check for updates…'),
        quit: L('退出 Multi-AI', 'Quit Multi-AI'),
        review: L('待验收', 'Ready for review'),
        attention: L('需要你核对', 'Needs your check'),
      },
      status,
      !!runningTask || activeTasks.some((t) => t.state === 'waiting'),
    );
  }, [data, useLang()]);

  // ---------- shortcuts ----------
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (ctx) setCtx(null);
      else if (updOpen) setUpdOpen(false);
      return;
    }
    const m = platform === 'mac' ? e.metaKey : e.ctrlKey;
    if (!m || e.altKey || e.shiftKey || e.repeat || document.querySelector('dialog[open], .scrim')) return;
    const k = e.key.toLowerCase();
    if (k === 'o') {
      e.preventDefault();
      openFolder();
    } else if (k === 'n' && project) {
      e.preventDefault();
      newChat(project.id);
    } else if (k === ',' && project) {
      e.preventDefault();
      go({ view: 'settings', project: project.id });
    }
  });
  useEffect(() => {
    const l = (e: KeyboardEvent) => shortcut(e);
    addEventListener('keydown', l);
    return () => removeEventListener('keydown', l);
  }, []);

  // ---------- search: chat titles first, then messages; one list, one count ----------
  const q = query.trim(),
    ql = q.toLowerCase();
  useEffect(() => {
    if (ql.length < 3) {
      setHits([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void call<SearchHit[]>({ type: 'chat.search', query: q })
        .then((r) => alive && setHits(r))
        .catch(() => alive && setHits([]));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [ql, tick]);
  const where = (p?: Project) => {
    if (!p) return '';
    const dup = (data?.projects.filter((x) => x.name === p.name).length || 0) > 1;
    return p.name + (dup ? ' · ' + pathHint(p.path) : '');
  };
  type Result = { kind: string; pre: string; hit: string; post: string; where: string; open: () => void };
  const results: Result[] = useMemo(() => {
    if (!ql || !data) return [];
    const out: Result[] = [];
    for (const c of data.conversations) {
      if (c.archived) continue;
      const i = c.title.toLowerCase().indexOf(ql);
      if (i < 0) continue;
      const p = data.projects.find((x) => x.id === c.projectId);
      out.push({
        kind: L('对话', 'Chat'),
        pre: c.title.slice(0, i),
        hit: c.title.slice(i, i + q.length),
        post: c.title.slice(i + q.length),
        where: where(p) + ' · ' + when(c.updated),
        open: () => openChat(c),
      });
    }
    for (const h of hits) {
      if (out.length >= 16) break;
      const c = data.conversations.find((x) => x.id === h.chatId);
      if (!c) continue;
      const key = h.origin + '-' + h.pos;
      let text = h.text,
        el: string | undefined;
      if (h.role === 'assistant') {
        const u = units(h.text, 'pt-' + key).find((x) => x[0].toLowerCase().includes(ql));
        if (u) [text, el] = u;
      }
      const k = text.toLowerCase().indexOf(ql);
      if (k < 0) continue;
      const p = data.projects.find((x) => x.id === c.projectId);
      out.push({
        kind: h.role === 'user' ? L('你', 'You') : h.account || PROV[c.source].name(),
        ...excerpt(text.replace(/\s+/g, ' '), text.replace(/\s+/g, ' ').toLowerCase().indexOf(ql), q.length),
        where: c.title + ' · ' + where(p),
        // A message result opens its chat without taking the editor's focus and reveals the paragraph.
        open: () => openChat(c, { kind: 'message', key, el }),
      });
    }
    return out;
  }, [ql, hits, data]);
  const sIdx = Math.min(searchIdx, Math.max(0, results.length - 1));
  const clearSearch = () => {
    setQuery('');
    setSearchIdx(0);
    searchEl.current?.focus();
  };

  // ---------- Details: inspector at full width, modal dialog below 1240 ----------
  const drawerBox = useRef<HTMLDivElement>(null);
  const openDetails = (from: 'header' | 'more') => {
    if (narrow) setDrawerFrom(from);
    else if (from === 'more') setPanelOpen(true);
    else setPanelOpen(!panelOpen);
  };
  const closeDrawer = () => {
    const from = drawerFrom;
    setDrawerFrom(null);
    // Focus returns to the control that opened it: More details beside the draft, or Details in the header.
    const back = () =>
      (document.querySelector<HTMLElement>(from === 'more' ? '#why-more' : '[data-details-trigger="header"]'))?.focus();
    requestAnimationFrame(back);
  };
  useEffect(() => {
    if (drawerFrom) drawerBox.current?.querySelector<HTMLElement>('[data-close-details]')?.focus();
  }, [drawerFrom]);
  useEffect(() => {
    if (!narrow && drawerFrom) {
      setDrawerFrom(null);
      setPanelOpen(true);
    }
  }, [narrow]);

  if (!data)
    return (
      <div className={'mw pf-' + platform + (dark ? ' dark' : '')}>
        {openError ? (
          <div className="startup" role="alert">
            <b>{L('工作台没能打开', "The workbench couldn't open")}</b>
            <span>{openError}</span>
            <span>{L('你的项目和对话仍保存在本机。', 'Your projects and chats are still saved on this computer.')}</span>
            <button
              className="btn btn-p"
              onClick={() => {
                setOpenError('');
                void reload().catch(reloadFailed);
              }}
            >
              {L('重试', 'Try again')}
            </button>
          </div>
        ) : (
          <div className="startup" role="status">Multi-AI · {L('正在打开工作台…', 'Opening the workbench…')}</div>
        )}
      </div>
    );

  // ---------- sidebar pieces ----------
  const permsByTask = new Map<string, number>();
  for (const a of data.approvals) permsByTask.set(a.taskId, (permsByTask.get(a.taskId) || 0) + 1);
  const routed = new Set(data.projects.flatMap((p) => p.route));
  const attention: { title: string; sub: string; tone: Tone; go: () => void }[] = [];
  for (const a of data.approvals) {
    const c = data.conversations.find((x) => x.taskId === a.taskId);
    if (c && view === 'chat' && chat?.id === c.id) continue;
    const t = data.tasks.find((x) => x.id === a.taskId);
    attention.push({
      title: a.title,
      sub: t?.title || '',
      tone: 'att',
      go: () => (c ? openChat(c, { kind: 'request', id: a.id }) : t && go({ view: 'task', project: t.projectId, task: t.id })),
    });
  }
  for (const t of data.tasks.filter((x) => x.state === 'attention')) {
    const c = data.conversations.find((x) => x.taskId === t.id);
    attention.push({
      title: L('核对一个不确定的结果', 'Check an uncertain result'),
      sub: t.title,
      tone: 'att',
      go: () => (c ? openChat(c) : go({ view: 'task', project: t.projectId, task: t.id })),
    });
  }
  for (const a of data.accounts.filter((x) => routed.has(x.id) && ['unknown', 'login', 'mismatch'].includes(x.state))) {
    attention.push({
      title: L(a.label + ' 尚未核验', a.label + ' not verified'),
      sub: L('账号 · 需要登录', 'Accounts · sign-in needed'),
      tone: 'wait',
      go: () => go({ view: 'accounts', project: page.project }),
    });
  }
  if (updates.state.kind === 'ready' && runningTask)
    attention.push({ title: L('更新等待安装', 'Update waiting'), sub: L('任务结束后安装', 'Install after the task'), tone: 'wait', go: () => setUpdOpen(true) });

  const treeShows = (pid: string) => !!expanded[pid];
  const tmInfo = (c: Conversation) => {
    const sel = view === 'chat' && chat?.id === c.id;
    if (!sel && hasDraft(c.id)) return { label: L('草稿', 'Draft'), cls: 'draft', aria: L('未发送的草稿', 'Unsent draft') };
    if (!sel && c.state === 'review') return { label: L('待验收', 'Review'), cls: 'review', aria: L('待验收', 'Ready for review') };
    return { label: when(c.updated), cls: '', aria: when(c.updated, true) };
  };
  const chatRow = (c: Conversation, flat: boolean) => {
    const isSel = view === 'chat' && chat?.id === c.id && (flat ? !treeShows(c.projectId) : treeShows(c.projectId));
    const tm = tmInfo(c);
    const busy = c.state === 'running';
    const waiting = !!(c.taskId && permsByTask.get(c.taskId));
    return (
      <button
        key={c.id}
        className={'crow' + (flat ? ' flat' : '') + (isSel ? ' sel' : '')}
        role={flat ? undefined : 'treeitem'}
        aria-current={isSel ? 'page' : undefined}
        title={c.title + (flat ? ' · ' + (data.projects.find((p) => p.id === c.projectId)?.name || '') : '')}
        onClick={() => openChat(c)}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtx({ chat: c, x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            setCtx({ chat: c, x: r.left + 40, y: r.bottom });
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            moveTree(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
          }
          if (e.key === 'ArrowLeft' && !flat) {
            e.preventDefault();
            e.currentTarget.closest('[role=treeitem][aria-expanded]')?.querySelector<HTMLElement>('.disc')?.focus();
          }
        }}
      >
        <PM p={c.source} label={L('来源：', 'Source: ') + PROV[c.source].name()} />
        <span className="t">{c.title}</span>
        {c.pinned && (
          <svg width="11" height="11" viewBox="0 0 12 12" aria-label={L('已置顶', 'Pinned')}>
            <path d="M4 1.5h4l-.6 3.2L9.5 7h-7l2.1-2.3zM6 7v4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          </svg>
        )}
        {busy && <Chip tone="run" bare label={L('进行中', 'Running')} />}
        {waiting && <Chip tone="att" bare label={L('等待你的批准', 'Waiting for your approval')} />}
        {!isSel && (
          <span className={'tm ' + tm.cls} aria-label={tm.aria}>
            {tm.label}
          </span>
        )}
      </button>
    );
  };
  const selInTree = view === 'chat' && chat && treeShows(chat.projectId);
  let recent = [...data.conversations]
    .filter((c) => !c.archived && !(selInTree && c.id === chat?.id))
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 4);
  if (view === 'chat' && chat && !treeShows(chat.projectId) && !recent.some((c) => c.id === chat.id)) recent = [chat, ...recent];
  const accAttn = data.accounts.filter((a) => routed.has(a.id) && ['unknown', 'login', 'mismatch', 'offline'].includes(a.state)).length;

  // ---------- inspector content ----------
  const next = project ? responder(project, chat, data.accounts, meta?.working) : null;
  const chatTask = chat?.taskId ? data.tasks.find((t) => t.id === chat.taskId) : undefined;
  const taskTone = (s: Task['state']): Tone =>
    ({ running: 'run', waiting: 'wait', attention: 'att', paused: 'wait', review: 'ok', done: 'done', desktop: 'wait', draft: 'info' } as const)[s];
  const order = (project?.route || []).map((id, i) => {
    const a = data.accounts.find((x) => x.id === id);
    const r = a ? primary(a) : null;
    const skip = next?.skipped.find((s) => s.accountId === id);
    return {
      id,
      pos: i + 1,
      a,
      reading: r ? (({ value, unit }) => value + (unit ? ' ' + unit : ''))(reading(r)) : L('暂无读数', 'No reading yet'),
      cur: id === next?.accountId,
      tone: (skip ? 'att' : id === next?.accountId ? 'ok' : 'info') as Tone,
      stText: skip ? L('已跳过', 'Skipped') : id === next?.accountId ? L('下一个', 'Next') : L('可用', 'Available'),
    };
  });
  const nextAcc = data.accounts.find((a) => a.id === next?.accountId);
  const deep: [string, string][] = nextAcc
    ? [
        [L('身份', 'Identity'), nextAcc.identity || L('未核验', 'Not verified yet')],
        [L('额度来源', 'Quota source'), nextAcc.quotaSource || PROV[nextAcc.provider].name()],
        [L('观测时间', 'Observed'), nextAcc.observed ? when(nextAcc.observed, true) : L('暂无读数', 'No reading yet')],
        [
          L('额度窗口', 'Windows'),
          nextAcc.buckets.map((b) => windowName(b.label) + ' ' + (({ value, unit }) => value + (unit ? ' ' + unit : ''))(reading(b))).join(' · ') || '—',
        ],
        [L('跳过', 'Skipped'), next!.skipped.length ? next!.skipped.map((s) => s.account).join(' · ') : L('无', 'None')],
      ]
    : [[L('原因', 'Reason'), next?.short || '']];
  const srcLabelShort = chat
    ? chat.source === 'local'
      ? 'Multi-AI'
      : PROV[chat.source].name() + (meta && !meta.importedCount && meta.loaded ? L(' · 仅标题', ' · title only') : '')
    : '';
  const continued = !!(meta && meta.loaded && chat && chat.source !== 'local' && (chat.taskId || (meta.lastAt && meta.importedCount === 0)));
  const savedIn = chat
    ? chat.source === 'local'
      ? 'Multi-AI'
      : continued
      ? L('Multi-AI（继续之后）', 'Multi-AI, from the continuation')
      : L(PROV[chat.source].name() + '（这里只读）', PROV[chat.source].name() + ' (read-only here)')
    : '';
  const working = chat?.state === 'running';
  const inspector = (compact: boolean) =>
    chat &&
    next && (
      <>
        {!compact && <h2>{L('这段对话', 'This chat')}</h2>}
        <div className="ir" style={compact ? { marginTop: 10 } : undefined}>
          <span className="l">{L('历史来自', 'History from')}</span>
          <span className="v">
            <PM p={chat.source} />
            {srcLabelShort}
          </span>
        </div>
        {!compact && (
          <div className="ir">
            <span className="l">{L('保存在', 'Saved in')}</span>
            <span className="v">{savedIn}</span>
          </div>
        )}
        {working ? (
          <div className="ir">
            <span className="l">{L('正在处理', 'Working now')}</span>
            <span className="v">
              <b>{next.name}</b>
            </span>
          </div>
        ) : (
          <div className="ir" style={{ alignItems: 'flex-start', paddingTop: 5 }}>
            <span className="l">{L('上次回复', 'Last reply')}</span>
            <span className="v" style={{ flexWrap: 'wrap' }}>
              {meta?.lastProvider && <PM p={meta.lastProvider} />}
              <b>{meta?.lastName || L('还没有回复', 'No replies yet')}</b>
              <span className="hint" style={{ flexBasis: '100%' }}>
                {meta?.lastAt ? when(meta.lastAt, true) : chat.source !== 'local' && meta && !meta.importedCount ? L('只导入了标题', 'Only the title was imported') : ''}
              </span>
            </span>
          </div>
        )}
        <div className="ir" style={{ alignItems: 'flex-start', paddingTop: 5 }}>
          <span className="l">{L('下一条回复', 'Next reply')}</span>
          <span className="v" style={{ flexWrap: 'wrap' }}>
            {nextAcc && <PM p={nextAcc.provider} />}
            <b>{next.name}</b>
            <span className="hint" style={{ flexBasis: '100%' }}>
              {next.why}
            </span>
          </span>
        </div>
        {chatTask && (
          <>
            {compact ? (
              <div className="ir">
                <span className="l">{L('任务', 'Task')}</span>
                <span className="v">{stateLabel(chatTask.state)}</span>
              </div>
            ) : (
              <>
                <h2>{L('任务', 'Task')}</h2>
                <div className="ir">
                  <span className="l">{L('状态', 'Status')}</span>
                  <span className="v">
                    <Chip tone={taskTone(chatTask.state)}>{stateLabel(chatTask.state)}</Chip>
                  </span>
                </div>
                <button className="btn btn-s md" style={{ marginTop: 6 }} onClick={() => go({ view: 'task', project: chatTask.projectId, task: chatTask.id })}>
                  {L('打开任务', 'Open task')}
                </button>
              </>
            )}
          </>
        )}
        {compact && <h2 style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '.04em', margin: '16px 0 8px' }}>{L('接手顺序', 'Handoff order')}</h2>}
        {!compact && <h2 id="why-details">{L('为什么是 ' + next.name, 'Why ' + next.name)}</h2>}
        {!compact &&
          deep.map(([k, v]) => (
            <div className="ir" key={k} style={{ alignItems: 'flex-start', padding: '3px 0' }}>
              <span className="l">{k}</span>
              <span className="v" style={{ flexWrap: 'wrap', lineHeight: '18px' }}>
                {v}
              </span>
            </div>
          ))}
        {!compact && <h2>{L('接手顺序', 'Handoff order')}</h2>}
        {order.map((o) => (
          <div className={'ord' + (o.cur ? ' cur' : '')} key={o.id}>
            <span className="n">{o.pos}</span>
            {!compact && o.a && <PM p={o.a.provider} />}
            <span className="t">
              {o.a?.label || o.id}
              <small>{o.reading}</small>
            </span>
            {!compact && <Chip tone={o.tone} bare label={o.stText} />}
          </div>
        ))}
        {!order.length && <p className="hint">{L('还没有接手顺序。', 'No handoff order yet.')}</p>}
        {compact && (
          <>
            <h2 style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '.04em', margin: '16px 0 8px' }}>
              {L('为什么是 ' + next.name, 'Why ' + next.name)}
            </h2>
            {deep.map(([k, v]) => (
              <div className="ir" key={k} style={{ alignItems: 'flex-start', padding: '3px 0' }}>
                <span className="l">{k}</span>
                <span className="v" style={{ flexWrap: 'wrap', lineHeight: '18px' }}>
                  {v}
                </span>
              </div>
            ))}
          </>
        )}
        <div className="actions" style={{ marginTop: 12 }}>
          {compact && chatTask && (
            <button className="btn btn-s md" onClick={() => go({ view: 'task', project: chatTask.projectId, task: chatTask.id })}>
              {L('打开任务', 'Open task')}
            </button>
          )}
          <button className={'btn btn-g ' + (compact ? 'md' : 'sm')} onClick={() => go({ view: 'settings', project: project!.id })}>
            {compact ? L('编辑接手顺序', 'Edit handoff order') : L('编辑顺序', 'Edit order')}
          </button>
        </div>
      </>
    );

  const crumbLeaf =
    view === 'chat'
      ? project
        ? pathHint(project.path)
        : ''
      : view === 'project'
      ? project && data.projects.filter((x) => x.name === project.name).length > 1
        ? pathHint(project.path)
        : L('对话', 'Chats')
      : view === 'accounts'
      ? L('账号', 'Accounts')
      : view === 'task'
      ? L('任务审阅', 'Task review')
      : view === 'settings'
      ? L('项目设置', 'Project settings')
      : view === 'plugins'
      ? L('插件与技能', 'Plugins and skills')
      : L('欢迎', 'Welcome');
  const syncing = data.projects.some((p) => p.syncing);
  const hasProject = !!project && view !== 'empty';
  const activeName = runningTask ? accountName(runningTask.id) || L('当前账号', 'The working account') : '';

  return (
    <div className={['mw', 'pf-' + platform, dark ? 'dark' : '', reduce ? 'reduce' : '', inactive ? 'inactive' : ''].join(' ')} data-appearance={dark ? 'dark' : 'light'} data-platform={platform}>
      <div className="win">
        <div className="tb">
          {/* Windows keeps its native title bar (Snap Layouts, caption buttons); this row sits below it. */}
          {platform === 'mac' && <div className="tb-mac-pad" data-tauri-drag-region />}
          <div style={{ width: Math.max(0, sbW - (platform === 'mac' ? 78 : 0)), flex: 'none' }} data-tauri-drag-region />
          <nav className="crumb" aria-label={L('位置', 'Location')}>
            {hasProject && (
              <>
                <button className="btn btn-g sm" style={{ padding: '0 6px' }} onClick={() => go({ view: 'project', project: project!.id })}>
                  {project!.name}
                </button>
                <span aria-hidden="true">›</span>
              </>
            )}
            <strong>{crumbLeaf}</strong>
          </nav>
          <div className="tb-drag" data-tauri-drag-region aria-hidden="true" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, paddingRight: 8 }}>
            {syncing && (
              <span role="status">
                <Chip tone="run">{L('正在同步历史', 'Syncing history')}</Chip>
              </span>
            )}
            {offline && (
              <span role="status">
                <Chip tone="att">{L('离线', 'Offline')}</Chip>
              </span>
            )}
            {hasProject && (
              <button className="btn btn-s sm" onClick={() => newChat(project!.id)} title={L('在 ' + project!.name + ' 新建对话', 'New chat in ' + project!.name) + ' (' + mod + 'N)'}>
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                {L('新建对话', 'New chat')}
                <span className="kbd">{mod}N</span>
              </button>
            )}
          </div>
        </div>

        <div className="body">
          <aside className="sb" style={{ width: sbW }} aria-label={L('项目与对话', 'Projects and chats')}>
            <div style={{ padding: '8px 8px 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <button className="btn btn-s" style={{ justifyContent: 'flex-start', width: '100%' }} onClick={openFolder}>
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M1.5 4.5v8h13v-7H8L6.5 4H2z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                </svg>
                {L('打开项目目录', 'Open project folder')}
                <span className="kbd" style={{ marginLeft: 'auto' }}>
                  {mod}O
                </span>
              </button>
              {data.projects.length > 0 && (
                <label className="srch" style={{ margin: 0 }}>
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                    <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                  <span className="sr">{L('搜索所有项目的对话', 'Search chats in all projects')}</span>
                  <input
                    id="side-search"
                    ref={searchEl}
                    role="combobox"
                    aria-expanded={!!ql}
                    aria-controls="search-results"
                    aria-activedescendant={results.length ? 'sr-' + sIdx : undefined}
                    aria-autocomplete="list"
                    placeholder={L('搜索对话和消息', 'Search chats and messages')}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setSearchIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        if (!results.length) return;
                        e.preventDefault();
                        const n = (sIdx + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
                        setSearchIdx(n);
                        document.getElementById('sr-' + n)?.scrollIntoView({ block: 'nearest' });
                      } else if (e.key === 'Enter') {
                        if (!results.length || e.nativeEvent.isComposing) return;
                        e.preventDefault();
                        results[sIdx].open();
                      } else if (e.key === 'Escape' && ql) {
                        e.preventDefault();
                        e.stopPropagation();
                        setQuery('');
                        setSearchIdx(0);
                      }
                    }}
                  />
                </label>
              )}
            </div>
            <div className="sb-scroll">
              {ql ? (
                results.length ? (
                  <>
                    <div className="sec">
                      <span aria-live="polite">{L(results.length + ' 个结果', results.length === 1 ? '1 result' : results.length + ' results')}</span>
                      <button className="btn btn-g sm" style={{ textTransform: 'none', letterSpacing: 0 }} onClick={clearSearch}>
                        {L('清除', 'Clear')}
                      </button>
                    </div>
                    <div id="search-results" role="listbox" aria-label={L('搜索结果', 'Search results')}>
                      {results.map((r, n) => (
                        <div key={n} className={'sres' + (n === sIdx ? ' active' : '')} id={'sr-' + n} role="option" aria-selected={n === sIdx} onClick={r.open}>
                          <span className="t">
                            <span className="sres-k">{r.kind}</span>
                            {r.pre}
                            <mark>{r.hit}</mark>
                            {r.post}
                            <small>{r.where}</small>
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="sempty" role="status">
                    <p>{L('没有匹配“' + q + '”的结果。', 'No matches for “' + q + '”.')}</p>
                    <button className="btn btn-s md" onClick={clearSearch}>
                      {L('清除', 'Clear')}
                    </button>
                  </div>
                )
              ) : (
                <>
                  {attention.length > 0 && (
                    <>
                      <div className="sec">
                        <span>{L('需要你处理', 'Needs your attention')}</span>
                        <span className="count" aria-label={L(attention.length + ' 项', attention.length + ' items')}>
                          {attention.length}
                        </span>
                      </div>
                      {attention.map((a, i) => (
                        <button className="arow" key={i} onClick={a.go}>
                          <Chip tone={a.tone} bare style={{ width: 20, justifyContent: 'center' }} />
                          <span className="t">
                            {a.title}
                            <small>{a.sub}</small>
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                  {data.projects.length > 0 && (
                    <>
                      <div className="sec">
                        <span>{L('项目', 'Projects')}</span>
                      </div>
                      <div role="tree" aria-label={L('项目', 'Projects')}>
                        {data.projects.map((p) => {
                          const dup = data.projects.filter((x) => x.name === p.name).length > 1;
                          const chats = data.conversations
                            .filter((c) => c.projectId === p.id && !c.archived)
                            .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
                          const open = !!expanded[p.id];
                          const tile = projectTile(p);
                          const toggle = (v = !open) => setExpanded((x) => ({ ...x, [p.id]: v }));
                          return (
                            <div role="treeitem" aria-expanded={open} aria-selected={project?.id === p.id} key={p.id}>
                              <div className={'prow' + (project?.id === p.id ? ' cur' : '')}>
                                <button
                                  className={'disc' + (open ? ' open' : '')}
                                  aria-label={(open ? L('折叠 ', 'Collapse ') : L('展开 ', 'Expand ')) + p.name}
                                  onClick={() => toggle()}
                                  onKeyDown={(e) => {
                                    if (e.key === 'ArrowRight') {
                                      e.preventDefault();
                                      if (!open) toggle(true);
                                      else e.currentTarget.closest('[role=treeitem]')?.querySelector<HTMLElement>('.crow')?.focus();
                                    }
                                    if (e.key === 'ArrowLeft') {
                                      e.preventDefault();
                                      toggle(false);
                                    }
                                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                      e.preventDefault();
                                      moveTree(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
                                    }
                                  }}
                                >
                                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                                    <path d="M3.5 1.5L7 5l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                                  </svg>
                                </button>
                                <span className="ptile" style={{ background: tile.color }} aria-hidden="true">
                                  {tile.initials}
                                </span>
                                <button
                                  className={'pname' + (dup ? ' two' : '')}
                                  title={p.name + ' — ' + p.path}
                                  onClick={() => go({ view: 'project', project: p.id })}
                                >
                                  <span>{p.name}</span>
                                  {dup && <span className="phint">{pathHint(p.path)}</span>}
                                </button>
                                <button
                                  className="ib compose"
                                  aria-label={L('在 ' + p.name + ' 新建对话', 'New chat in ' + p.name) + (dup ? ', ' + pathHint(p.path) : '')}
                                  title={L('新建对话', 'New chat')}
                                  onClick={() => newChat(p.id)}
                                >
                                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                                    <path d="M9.5 2.5h-6a1 1 0 00-1 1v9a1 1 0 001 1h9a1 1 0 001-1v-6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                                    <path d="M12.5 1.8l1.7 1.7-6 6-2.3.6.6-2.3z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                                  </svg>
                                </button>
                              </div>
                              {open && (
                                <div role="group">
                                  {chats.slice(0, 9).map((c) => chatRow(c, false))}
                                  {chat && chat.projectId === p.id && !chats.slice(0, 9).includes(chat) && !chat.archived && chatRow(chat, false)}
                                  {chats.length > 9 && (
                                    <button className="crow" style={{ color: 'var(--text-3)' }} onClick={() => go({ view: 'project', project: p.id })}>
                                      <span className="t">{L('查看全部 ' + chats.length + ' 个对话', 'All ' + chats.length + ' chats')}</span>
                                    </button>
                                  )}
                                  {!chats.length && (
                                    <div className="hint" style={{ padding: '4px 8px 6px 30px' }}>
                                      {p.syncing ? L('正在查找对话…', 'Looking for chats…') : L('还没有对话', 'No chats yet')}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {recent.length > 0 && (
                        <>
                          <div className="sec">
                            <span>{L('最近对话', 'Recent chats')}</span>
                          </div>
                          {recent.map((c) => chatRow(c, true))}
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
            <div className="sbfoot">
              <button className={'frow' + (view === 'accounts' ? ' sel' : '')} onClick={() => go({ view: 'accounts', project: page.project })}>
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="5.5" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M2.5 14c.6-2.8 2.8-4.3 5.5-4.3s4.9 1.5 5.5 4.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
                </svg>
                {L('账号', 'Accounts')}
                {accAttn > 0 && (
                  <span className="count" style={{ marginLeft: 4 }}>
                    {accAttn}
                  </span>
                )}
                <span className="k">{L(routed.size + ' 个在用', routed.size + ' in use')}</span>
              </button>
              {hasProject && (
                <button className={'frow' + (view === 'settings' ? ' sel' : '')} onClick={() => go({ view: 'settings', project: project!.id })}>
                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3 4h10M3 8h10M3 12h10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                    <circle cx="6" cy="4" r="1.5" fill="var(--side)" stroke="currentColor" strokeWidth="1.3" />
                    <circle cx="10" cy="8" r="1.5" fill="var(--side)" stroke="currentColor" strokeWidth="1.3" />
                    <circle cx="5" cy="12" r="1.5" fill="var(--side)" stroke="currentColor" strokeWidth="1.3" />
                  </svg>
                  {L('项目设置', 'Project settings')}
                </button>
              )}
              <button className={'frow' + (view === 'plugins' ? ' sel' : '')} onClick={() => go({ view: 'plugins', project: page.project })}>
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="2" y="2" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
                  <rect x="9" y="2" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
                  <rect x="2" y="9" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" />
                  <path d="M11.5 9v5M9 11.5h5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                </svg>
                {L('插件与技能', 'Plugins and skills')}
              </button>
              <UpdatePopover
                updates={updates}
                open={updOpen}
                setOpen={setUpdOpen}
                running={runningTask ? { title: runningTask.title, account: activeName } : null}
                pause={() => runningTask && guard(() => call({ type: 'task.pause', taskId: runningTask.id }))}
                viewTask={() => runningTask && go({ view: 'task', project: runningTask.projectId, task: runningTask.id })}
              />
            </div>
          </aside>

          <main className="main" aria-label={view === 'chat' ? L('对话', 'Chat') : crumbLeaf}>
            {offline && (
              <div className="banner att" role="status">
                <Chip tone="att" bare />
                <span style={{ flex: 1 }}>
                  {L('你已离线。草稿会保留，发送的消息会在恢复网络后发出。', "You're offline. Drafts stay here, and messages you send wait until you're back online.")}
                </span>
              </div>
            )}
            {view === 'empty' && (
              <div className="empty">
                <div className="emptyin">
                  <div className="logo">
                    <svg width="28" height="28" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4 11.5V4.5l4 4 4-4v7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <h1 style={{ margin: 0, fontSize: 22, lineHeight: '28px', fontWeight: 600 }}>{L('打开一个项目目录开始', 'Open a project folder to start')}</h1>
                  <p style={{ margin: 0, color: 'var(--text-2)', fontSize: 14, lineHeight: '21px' }}>
                    {L(
                      'Multi-AI 会在 Codex、Claude Code、Gemini CLI 和 DeepSeek Harness 中找到这个目录之前的对话，并把新对话保存在它们旁边。',
                      'Multi-AI finds earlier chats for that folder in Codex, Claude Code, Gemini CLI and DeepSeek Harness, and keeps new chats beside them.',
                    )}
                  </p>
                  <button className="btn btn-p" style={{ height: 36, padding: '0 18px', fontSize: 14 }} onClick={openFolder}>
                    {L('打开项目目录', 'Open project folder')}
                    <span className="kbd">{mod}O</span>
                  </button>
                  {pickerCancelled && (
                    <p role="status" className="hint" style={{ margin: 0 }}>
                      {L('没有打开目录。准备好后随时可以打开。', "No folder was opened. You can open one whenever you're ready.")}
                    </p>
                  )}
                  <p className="hint" style={{ margin: '8px 0 0' }}>
                    {L('账号可以稍后在左下角的“账号”中添加。', 'Accounts can be added later from Accounts at the bottom left.')}
                  </p>
                </div>
              </div>
            )}
            {view === 'chat' && chat && project && (
              <ChatView
                key={chat.id}
                chat={chat}
                project={project}
                accounts={data.accounts}
                permissions={data.approvals.filter((p) => p.taskId === chat.taskId)}
                tick={tick}
                guard={guard}
                target={target}
                narrow={narrow}
                detailsOpen={narrow ? !!drawerFrom : panelOpen}
                onDetails={openDetails}
                openTask={() => chat.taskId && go({ view: 'task', project: project.id, task: chat.taskId })}
                openSettings={() => go({ view: 'settings', project: project.id })}
                onMeta={setMeta}
                offline={offline}
                say={say}
              />
            )}
            {view === 'project' && project && (
              <ProjectView
                key={project.id}
                project={project}
                projects={data.projects}
                chats={data.conversations.filter((c) => c.projectId === project.id)}
                tasks={data.tasks.filter((t) => t.projectId === project.id && !data.conversations.some((c) => c.taskId === t.id))}
                guard={guard}
                openChat={openChat}
                newChat={() => newChat(project.id)}
                openTask={(t) => go({ view: 'task', project: t.projectId, task: t.id })}
                newTask={() => setPop({ type: 'new-task', id: project.id })}
                history={() => setPop({ type: 'history', id: project.id })}
                remove={() => setDlg('remove-project')}
                menu={(c, x, y) => setCtx({ chat: c, x, y })}
                renaming={renaming}
                setRenaming={setRenaming}
                say={say}
              />
            )}
            {view === 'accounts' && (
              <AccountsView
                say={say}
                accounts={data.accounts}
                projects={data.projects}
                guard={guard}
                contentWidth={width - sbW}
                advanced={(id) => setPop({ type: 'account', id })}
                add={() => setPop({ type: 'add-account' })}
              />
            )}
            {view === 'settings' && project && (
              <SettingsView
                key={project.id}
                project={project}
                accounts={data.accounts}
                guard={guard}
                theme={theme}
                setTheme={setTheme}
                reduce={reduce}
                setReduce={setReduce}
                addAccount={() => setPop({ type: 'add-account' })}
              />
            )}
            {view === 'task' && task && (
              <TaskView
                key={task.id}
                task={task}
                accounts={data.accounts}
                permissions={data.approvals.filter((a) => a.taskId === task.id)}
                tick={tick}
                guard={guard}
                back={(() => {
                  const c = data.conversations.find((x) => x.taskId === task.id);
                  return c ? () => openChat(c) : () => go({ view: 'project', project: task.projectId });
                })()}
              />
            )}
            {view === 'plugins' && (
              <PluginsView projects={data.projects} activeProjectId={page.project} tick={tick} guard={guard} />
            )}
          </main>

          {view === 'chat' && chat && !narrow && panelOpen && (
            <aside className="insp" id="details-panel" aria-label={L('详情', 'Details')}>
              <div className="panelh">
                <b>{L('详情', 'Details')}</b>
                <button
                  className="btn btn-g sm"
                  aria-pressed={panelPinned}
                  onClick={() => {
                    const v = !panelPinned;
                    localStorage.setItem('multi-ai.detailsPinned', v ? '1' : '0');
                    setPanelPinned(v);
                    setPanelOpen(true);
                  }}
                >
                  {panelPinned ? L('已固定', 'Pinned') : L('固定', 'Pin')}
                </button>
                <button className="ib" aria-label={L('关闭详情', 'Close details')} onClick={() => setPanelOpen(false)}>
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" />
                  </svg>
                </button>
              </div>
              {inspector(false)}
            </aside>
          )}
          {view === 'chat' && chat && narrow && drawerFrom && (
            <>
              <div className="dscrim" aria-hidden="true" onClick={closeDrawer} />
              <div
                ref={drawerBox}
                className="drawer"
                id="details-dlg"
                role="dialog"
                aria-modal="true"
                aria-labelledby="dtl"
                onKeyDown={(e) => {
                  // The dialog handles Escape first so no app-level shortcut sees it.
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    e.nativeEvent.stopImmediatePropagation();
                    closeDrawer();
                    return;
                  }
                  if (e.key === 'Tab') trapTab(e, e.currentTarget);
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', marginTop: 10, gap: 8 }}>
                  <h2 className="dt" id="dtl">
                    {L('详情', 'Details')}
                  </h2>
                  <button className="ib" style={{ width: 32, height: 32 }} aria-label={L('关闭详情', 'Close details')} data-close-details onClick={closeDrawer}>
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" />
                    </svg>
                  </button>
                </div>
                {inspector(true)}
              </div>
            </>
          )}
        </div>

        {ctx && (
          <ChatMenu
            ctx={ctx}
            close={() => setCtx(null)}
            open={() => openChat(ctx.chat)}
            rename={() => {
              go({ view: 'project', project: ctx.chat.projectId });
              setRenaming(ctx.chat.id);
            }}
            pin={() => guard(() => call({ type: 'chat.pin', chatId: ctx.chat.id, value: !ctx.chat.pinned }))}
            archive={() => {
              const { id, archived } = ctx.chat;
              const set = (value: boolean) => call({ type: 'chat.archive', chatId: id, value });
              guard(async () => {
                await set(!archived);
                if (archived) say(L('对话已恢复', 'Chat restored'));
                else
                  say(L('对话已归档', 'Chat archived'), {
                    label: L('撤销', 'Undo'),
                    action: () => {
                      setToast(null);
                      guard(() => set(false), 'archive:' + id);
                    },
                  });
              }, 'archive:' + id);
            }}
          />
        )}
        {toast && (
          <div className="toast" role={toast.error ? 'alert' : 'status'}>
            <span>{toast.text}</span>
            {toast.action && <button onClick={toast.action}>{toast.label}</button>}
            <button aria-label={L('关闭提示', 'Dismiss')} onClick={() => setToast(null)} style={{ textDecoration: 'none' }}>
              ×
            </button>
          </div>
        )}
        {dlg === 'close' && (
          <Dialog
            title={L('关闭窗口？', 'Close the window?')}
            close={() => setDlg(null)}
            actions={
              <>
                <button className="btn btn-g" onClick={() => setDlg('quit')}>
                  {L('退出工作台', 'Quit workbench')}
                </button>
                <span style={{ flex: 1 }} />
                <button className="btn btn-s" onClick={() => setDlg(null)}>
                  {L('取消', 'Cancel')}
                </button>
                <button
                  className="btn btn-p"
                  data-default
                  onClick={() => {
                    setDlg(null);
                    void hideWindow();
                  }}
                >
                  {L('关闭窗口', 'Close window')}
                </button>
              </>
            }
          >
            <p style={{ margin: 0 }}>
              {L(
                '有任务仍在进行。关闭窗口后任务会继续运行，可以从' + (platform === 'mac' ? '菜单栏' : '系统托盘') + '图标回来；需要你时会通知你。',
                (activeTasks[0]?.title || 'A task') + ' is still running. Closing the window keeps the task running. Return from the ' + (platform === 'mac' ? 'menu bar' : 'system tray') + " icon; you'll get a notification when it needs you.",
              )}
            </p>
          </Dialog>
        )}
        {dlg === 'quit' && (
          <Dialog
            alert
            title={L('退出 Multi-AI？', 'Quit Multi-AI?')}
            close={() => setDlg(null)}
            actions={
              <>
                <button className="btn btn-s" data-default onClick={() => setDlg(null)}>
                  {L('取消', 'Cancel')}
                </button>
                <button className="btn btn-d" onClick={() => void quitApp()}>
                  {L('退出工作台', 'Quit workbench')}
                </button>
              </>
            }
          >
            <p style={{ margin: 0 }}>
              {L(
                '进行中的任务会停止。进度、已改文件和草稿都会保存，重新打开后可以继续。',
                'The task in ' + (data.projects.find((p) => p.id === activeTasks[0]?.projectId)?.name || 'this project') + ' stops. Its progress, changed files and your drafts are saved, and you can resume it after you reopen Multi-AI.',
              )}
            </p>
          </Dialog>
        )}
        {dlg === 'remove-project' && project && (
          <Dialog
            alert
            title={L('从 Multi-AI 移除 ' + project.name + '？', 'Remove ' + project.name + ' from Multi-AI?')}
            close={() => setDlg(null)}
            actions={
              <>
                <button className="btn btn-s" data-default onClick={() => setDlg(null)}>
                  {L('取消', 'Cancel')}
                </button>
                <button
                  className={'btn btn-d' + (activeTasks.some((t) => t.projectId === project.id) ? ' dis' : '')}
                  aria-disabled={activeTasks.some((t) => t.projectId === project.id)}
                  onClick={() => {
                    if (activeTasks.some((t) => t.projectId === project.id)) return;
                    setDlg(null);
                    guard(async () => {
                      await call({ type: 'project.hide', projectId: project.id });
                      go({ view: 'empty' });
                    });
                  }}
                >
                  {L('移除项目', 'Remove project')}
                </button>
              </>
            }
          >
            <p style={{ margin: 0 }}>
              {L('它会离开侧栏，这里不再列出它的对话。目录 ', 'It leaves the sidebar, and its chats are no longer listed here. The folder ')}
              <code className="ic">{project.path}</code>
              {L(
                ' 和其中的文件保留在磁盘上，Codex、Claude、Gemini 和 DeepSeek 的原始历史不受影响。再次打开该目录即可恢复项目。',
                " and its files stay on disk, and the original Codex, Claude, Gemini and DeepSeek histories aren't changed. Opening the folder again brings the project back.",
              )}
            </p>
            {activeTasks.some((t) => t.projectId === project.id) && (
              <div className="inl att" style={{ margin: 0 }}>
                <span className="grow">
                  <b>{L('这里还有任务在进行。', 'A task is still running here.')}</b> {L('请先暂停或完成它。', 'Pause or finish it first.')}
                </span>
              </div>
            )}
          </Dialog>
        )}
      </div>
      {pop && (
        <div className="legacy" style={{ display: 'contents' }}>
          {pop.type === 'account' && data.accounts.some((a) => a.id === pop.id) && (
            <AccountForm
              key={pop.id}
              account={data.accounts.find((a) => a.id === pop.id)!}
              presets={data.presets || []}
              close={() => setPop(null)}
              onChange={() => void reload()}
              say={say}
              onSelectAccount={async (id) => {
                await reload();
                setPop({ type: 'account', id });
              }}
              projectCount={data.projects.filter((p) => p.route.includes(pop.id)).length}
            />
          )}
          {pop.type === 'add-account' && (
            <AddAccount
              accounts={data.accounts}
              presets={data.presets || []}
              projectCount={data.projects.length}
              close={() => setPop(null)}
              created={async (id, openSettings) => {
                await reload();
                setPop(openSettings ? { type: 'account', id } : null);
              }}
            />
          )}
          {pop.type === 'history' && data.projects.some((p) => p.id === pop.id) && (
            <HistoryForm p={data.projects.find((p) => p.id === pop.id)!} close={() => setPop(null)} />
          )}
          {pop.type === 'new-task' && data.projects.some((p) => p.id === pop.id) && (
            <NewTask
              project={data.projects.find((p) => p.id === pop.id)!}
              close={() => setPop(null)}
              created={(id) => {
                void reload();
                go({ view: 'task', project: pop.id, task: id });
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Up/Down move between visible tree rows (projects and chats) without leaving the tree. */
function moveTree(from: HTMLElement, d: 1 | -1) {
  const tree = from.closest('[role=tree]');
  if (!tree) return;
  const rows = [...tree.querySelectorAll<HTMLElement>('.disc, .crow')];
  const i = rows.indexOf(from);
  rows[Math.max(0, Math.min(rows.length - 1, i + d))]?.focus();
}

function ChatMenu({
  ctx,
  close,
  open,
  rename,
  pin,
  archive,
}: {
  ctx: { chat: Conversation; x: number; y: number };
  close: () => void;
  open: () => void;
  rename: () => void;
  pin: () => void;
  archive: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('.mi')?.focus();
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && close();
    addEventListener('mousedown', away);
    return () => {
      removeEventListener('mousedown', away);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  const act = (f: () => void) => () => {
    close();
    f();
  };
  const x = Math.min(ctx.x, innerWidth - 220),
    y = Math.min(ctx.y, innerHeight - 200);
  return (
    <div
      ref={box}
      className="menu"
      role="menu"
      aria-label={L('对话操作', 'Chat actions')}
      style={{ left: x, top: y, position: 'fixed' }}
      onKeyDown={(e) => {
        const items = [...(box.current?.querySelectorAll<HTMLElement>('.mi') || [])];
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <button className="mi" role="menuitem" onClick={act(open)}>
        {L('打开', 'Open')}
      </button>
      <button className="mi" role="menuitem" onClick={act(rename)}>
        {L('重命名', 'Rename')}
      </button>
      <button className="mi" role="menuitem" onClick={act(pin)}>
        {ctx.chat.pinned ? L('取消置顶', 'Unpin') : L('置顶', 'Pin')}
      </button>
      <button className="mi" role="menuitem" onClick={act(archive)}>
        {ctx.chat.archived ? L('恢复', 'Restore') : L('归档', 'Archive')}
      </button>
      <div className="msep" />
      <button className="mi" role="menuitem" onClick={close}>
        {L('取消', 'Cancel')}
        <span className="k">Esc</span>
      </button>
    </div>
  );
}
export type { Account };
createRoot(document.getElementById('root')!).render(<App />);
export { clock };
