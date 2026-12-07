import { workbench } from './bridge';
import { createRoot } from 'react-dom/client';
import { useEffect, useState, useCallback, useRef, useMemo, useEffectEvent } from 'react';
import {
  LayoutDashboard,
  WalletCards,
  FolderOpen,
  Plus,
  ArrowUpRight,
  ArrowRight,
  Activity,
  GitPullRequest,
  CheckCheck,
  Layers,
  ChevronRight,
  RefreshCw,
  History,
  PanelLeft,
  MessageSquare,
  Blocks,
  X,
} from 'lucide-react';
import type { Account, Snapshot, Project, Task, Conversation } from '../shared/types';
import { AccountBadge, call, Empty, Mark, State, time, type Guard } from './ui';
import { AccountForm, AddAccount, HistoryForm, NewTask, RouteForm } from './forms';
import { TaskView } from './task';
import { PluginsView } from './plugins';
import { SoftwareUpdate } from './updates';
import {
  sourceName,
  ProjectBranch,
  ProjectChats,
  ProjectSettings,
  ConversationSettings,
  ConversationView,
} from './conversations';
import './style.css';
import './conversations.css';
type Page = {
  view: 'home' | 'accounts' | 'plugins' | 'project' | 'task' | 'chat';
  project?: string;
  task?: string;
  chat?: string;
};
type Pop = {
  type:
    | 'account'
    | 'add-account'
    | 'history'
    | 'route'
    | 'create'
    | 'chat-options'
    | 'project-options';
  id: string;
} | null;
function Brand() {
  return (
    <div className="brand">
      <span className="logo">
        <i />
        <i />
        <i />
      </span>
      <b>Multi-AI</b>
    </div>
  );
}
function AccountCard({ a, open }: { a: Account; open: () => void }) {
  const windows =
    a.provider === 'claude'
      ? a.buckets.filter((b) => b.label === '5 小时' || b.label === '7 天')
      : [];
  const b =
    windows.length > 1
      ? windows.reduce((min, x) => ((x.remaining ?? 100) < (min.remaining ?? 100) ? x : min))
      : a.buckets[0];
  let quota =
    a.provider === 'gateway'
      ? a.state === 'ready'
        ? '模型 · ' + (a.model || '已就绪')
        : '连接待核对'
      : '额度待观测';
  if (b) {
    if (windows.length > 1)
      quota = '剩余 ' + windows.map((w) => w.label + ' ' + (w.remaining ?? '—') + '%').join(' · ');
    else if ((b.unit === 'CNY' || b.unit === 'USD') && b.remaining !== null)
      quota =
        b.label +
        ' · ' +
        new Intl.NumberFormat('zh-CN', { style: 'currency', currency: b.unit }).format(b.remaining);
    else quota = b.label + ' · ' + (b.unit === '%' ? '剩余 ' : '') + (b.remaining ?? '—') + b.unit;
  }
  const previous =
    a.quotaStale ||
    !['ready', 'desktop', 'local'].includes(a.state) ||
    !a.observed ||
    Date.now() - a.observed > 15 * 60000;
  return (
    <button className="account-card" onClick={open}>
      <div className="card-top">
        <Mark provider={a.provider} />
        <AccountBadge a={a} />
      </div>
      <div className="card-title">
        {a.label}
        <ArrowUpRight size={14} />
      </div>
      <small className="account-meta">
        {a.identity ||
          {
            codex: 'ChatGPT 订阅',
            gemini: 'Antigravity 订阅',
            claude: a.quotaSource === 'claude-desktop' ? 'Claude Desktop 订阅' : 'Claude 订阅',
            deepseek: a.connection === 'native' ? '本机 DeepSeek Harness' : '开放平台 API',
            gateway: a.baseUrl
              ? a.baseUrl.replace(/^https?:\/\//, '').replace(/#$/, '') +
                (a.model ? ' · ' + a.model : '')
              : '第三方 / 自定义模型 API',
          }[a.provider]}
      </small>
      <div className={'meter ' + (!b || b.unit !== '%' ? 'no-sample' : '')}>
        <i
          style={{
            width: b?.unit === '%' ? Math.min(100, Math.max(0, b.remaining ?? 0)) + '%' : '0%',
          }}
        />
      </div>
      <div className="card-bottom">
        <span>
          {b && previous ? '上次记录 · ' : ''}
          {quota}
        </span>
        <small>{a.observed ? time(a.observed, true) : '—'}</small>
      </div>
    </button>
  );
}
function TaskRows({
  items,
  select,
  projects,
}: {
  items: Task[];
  select: (t: Task) => void;
  projects?: Project[];
}) {
  return (
    <div className="task-list">
      {items.map((t) => (
        <button className="task-row" key={t.id} onClick={() => select(t)}>
          <span className="row-icon">
            <GitPullRequest size={17} />
          </span>
          <span className="row-main">
            <strong>{t.title}</strong>
            <small>
              {projects?.find((p) => p.id === t.projectId)?.name || t.reason || t.acceptance}
            </small>
          </span>
          <State state={t.state} />
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
  );
}
function App() {
  const [data, setData] = useState<Snapshot | null>(null),
    [tick, setTick] = useState(0),
    [page, setPage] = useState<Page>(() => {
      try {
        return JSON.parse(localStorage.getItem('page') || '{"view":"home"}');
      } catch {
        return { view: 'home' };
      }
    }),
    [pop, setPop] = useState<Pop>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const reload = useCallback(async () => {
    const version = ++revision.current;
    const s = await call<Snapshot>({ type: 'state' });
    if (version !== revision.current) return;
    setData(s);
    setTick((n) => n + 1);
  }, []);
  useEffect(() => {
    void reload().catch((e) => setError(String(e)));
    let timer: number | undefined;
    const off = workbench.subscribe(() => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void reload().catch((e) => setError(String(e)));
      }, 65);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [reload]);
  const accountRows = data?.accounts;
  useEffect(() => {
    const nextReset = accountRows?.reduce<number | null>((earliest, a) => {
      if (!a.cooling || !a.cooldownUntil) return earliest;
      return Math.min(earliest ?? a.cooldownUntil, a.cooldownUntil);
    }, null);
    if (!nextReset) return;
    const timer = window.setTimeout(
      () => void reload().catch((e) => setError(String(e))),
      Math.min(2_147_483_647, Math.max(0, nextReset - Date.now()) + 1),
    );
    return () => clearTimeout(timer);
  }, [accountRows, reload]);
  const go = (next: Page) => {
    setPage(next);
    setPop(null);
    localStorage.setItem('page', JSON.stringify(next));
    document.querySelector('main')?.scrollTo(0, 0);
  };
  const guard: Guard = async (fn) => {
    try {
      setError('');
      await fn();
      await reload();
    } catch (e) {
      setError(
        String(e instanceof Error ? e.message : e).replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          '',
        ),
      );
    }
  };
  const openFolder = () =>
    guard(async () => {
      const id = await call<string | null>({ type: 'project.open' });
      if (id) {
        await reload();
        go({ view: 'project', project: id });
      }
    });
  const openTask = (t: Task) => go({ view: 'task', task: t.id, project: t.projectId });
  const openChat = (c: Conversation) => go({ view: 'chat', project: c.projectId, chat: c.id });
  const createChat = (projectId: string) =>
    guard(async () => {
      const chat = await call<string>({ type: 'chat.create', projectId });
      await reload();
      go({ view: 'chat', project: projectId, chat });
    });
  const hasProject = !!data?.projects.some((p) => p.id === page.project);
  useEffect(() => {
    if (!hasProject || !page.project) return;
    const id = page.project;
    let previous = 0;
    const sync = () => {
      if (document.visibilityState === 'hidden' || Date.now() - previous < 6000) return;
      previous = Date.now();
      void call({ type: 'project.sync', projectId: id }).catch((e) => setError(String(e)));
    };
    sync();
    const timer = window.setInterval(sync, 60000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [hasProject, page.project]);
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      !(e.metaKey || e.ctrlKey) ||
      e.altKey ||
      e.shiftKey ||
      e.repeat ||
      document.querySelector('dialog[open]')
    )
      return;
    if (e.key.toLowerCase() === 'o') {
      e.preventDefault();
      openFolder();
    }
    if (e.key.toLowerCase() === 'n' && hasProject && page.project) {
      e.preventDefault();
      createChat(page.project);
    }
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => shortcut(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
  const chatsByProject = useMemo(() => {
    const grouped = new Map<string, Conversation[]>();
    for (const c of data?.conversations || []) {
      const group = grouped.get(c.projectId);
      if (group) group.push(c);
      else grouped.set(c.projectId, [c]);
    }
    return grouped;
  }, [data?.conversations]);
  if (!data) return <div className="startup">Multi-AI · {error || '正在打开工作台…'}</div>;
  const project = data.projects.find((p) => p.id === page.project),
    task = data.tasks.find((t) => t.id === page.task),
    chat = data.conversations.find((c) => c.id === page.chat && c.projectId === page.project),
    taskChat = data.conversations.find((c) => !!task && c.taskId === task.id);
  const view =
    (page.view === 'chat' && (!chat || !project)) ||
    (page.view === 'project' && !project) ||
    (page.view === 'task' && (!task || !project))
      ? 'home'
      : page.view;
  const pPop = data.projects.find((p) => p.id === pop?.id),
    aPop = data.accounts.find((a) => a.id === pop?.id);
  const chatTasks = new Set(data.conversations.map((c) => c.taskId));
  const separateTasks = data.tasks.filter((t) => !chatTasks.has(t.id));
  const recent = [...data.conversations]
    .filter((c) => !c.archived)
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 5);
  const total = separateTasks.length,
    active = data.tasks.filter((t) => t.state === 'running').length,
    review = separateTasks.filter((t) => t.state === 'review').length,
    done = data.tasks.filter((t) => t.state === 'done').length;
  const refreshAll = () =>
    guard(async () => {
      setBusy(true);
      try {
        for (const a of data.accounts) await call({ type: 'account.refresh', accountId: a.id });
      } finally {
        setBusy(false);
      }
    });
  const addAccount = () => setPop({ type: 'add-account', id: '' });
  const accounts = data.accounts.length ? (
    <div className="account-grid">
      {data.accounts.map((a) => (
        <AccountCard a={a} key={a.id} open={() => setPop({ type: 'account', id: a.id })} />
      ))}
    </div>
  ) : (
    <Empty title="还没有账号">
      <button onClick={addAccount}>添加第一个账号</button>
    </Empty>
  );
  return (
    <div className="app">
      <aside>
        <div className="drag-spacer" data-tauri-drag-region />
        <Brand />
        <div className="nav-label">工作空间</div>
        <button
          className={'nav ' + (view === 'home' ? 'active' : '')}
          onClick={() => go({ view: 'home' })}
        >
          <LayoutDashboard />
          工作台总览
        </button>
        <button
          className={'nav ' + (view === 'accounts' ? 'active' : '')}
          onClick={() => go({ view: 'accounts' })}
        >
          <WalletCards />
          账号与额度<span className="nav-count">{data.accounts.length}</span>
        </button>
        <button
          className={'nav ' + (view === 'plugins' ? 'active' : '')}
          onClick={() => go({ view: 'plugins', project: page.project })}
        >
          <Blocks />
          插件与技能
        </button>
        <div className="nav-label projects-label">
          <span>本地项目</span>
          <button aria-label="添加本地项目" onClick={openFolder}>
            <Plus size={15} />
          </button>
        </div>
        <div className="project-nav">
          {data.projects.length ? (
            data.projects.map((p) => (
              <ProjectBranch
                key={p.id}
                project={p}
                chats={chatsByProject.get(p.id) || []}
                active={project?.id === p.id}
                selected={view === 'chat' ? chat?.id : taskChat?.id}
                enter={() => go({ view: 'project', project: p.id })}
                open={openChat}
                create={() => createChat(p.id)}
                options={() => setPop({ type: 'project-options', id: p.id })}
                manage={(c) => setPop({ type: 'chat-options', id: c.id })}
              />
            ))
          ) : (
            <button className="nav muted-nav" onClick={openFolder}>
              <FolderOpen />
              打开项目目录
            </button>
          )}
        </div>
        <SoftwareUpdate active={active} />
        <div className="sidebar-foot">
          <span className="pulse" />
          <span>本地调度器</span>
          <small>{active ? active + ' 项运行中' : '已就绪'}</small>
        </div>
      </aside>
      <main>
        <div className="titlebar" data-tauri-drag-region>
          <PanelLeft size={15} />
          <span>工作空间</span>
          <ChevronRight size={12} />
          <button
            onClick={() => {
              if (project && (view === 'task' || view === 'chat'))
                go({ view: 'project', project: project.id });
            }}
          >
            {view === 'home'
              ? '总览'
              : view === 'accounts'
              ? '账号与额度'
              : view === 'plugins'
              ? '插件与技能'
              : project?.name}
          </button>
          {view === 'chat' && (
            <>
              <ChevronRight size={12} />
              <span>对话</span>
            </>
          )}
          {view === 'task' && (
            <>
              <ChevronRight size={12} />
              {taskChat ? (
                <button onClick={() => openChat(taskChat)}>返回对话</button>
              ) : (
                <span>任务详情</span>
              )}
            </>
          )}
        </div>
        <div className={view === 'chat' ? 'content chat-content' : 'content'}>
          {view === 'home' ? (
            <>
              <header className="page-heading">
                <div>
                  <div className="heading-symbol">
                    <Activity size={16} />
                    工作空间概况
                  </div>
                  <h1>开发工作台</h1>
                </div>
                <button className="primary" onClick={openFolder}>
                  <FolderOpen size={16} />
                  打开项目
                </button>
              </header>
              <div className="metrics">
                {(
                  [
                    [Activity, '运行中', active],
                    [GitPullRequest, '待验收', review],
                    [CheckCheck, '已完成', done],
                    [Layers, '本地项目', data.projects.length],
                  ] as const
                ).map(([G, l, n]) => (
                  <div className="metric" key={l}>
                    <span>
                      <G size={16} />
                      {l}
                    </span>
                    <b>{n}</b>
                  </div>
                ))}
              </div>
              <div className="section-heading">
                <h2>最近对话</h2>
              </div>
              {recent.length ? (
                <div className="surface">
                  {recent.map((c) => (
                    <button key={c.id} className="task-row" onClick={() => openChat(c)}>
                      <span className="row-icon">
                        <MessageSquare size={17} />
                      </span>
                      <span className="row-main">
                        <strong>{c.title}</strong>
                        <small>
                          {data.projects.find((p) => p.id === c.projectId)?.name} · {sourceName(c)}
                        </small>
                      </span>
                      <ChevronRight size={15} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="start-panel">
                  <div className="folder-art" aria-hidden="true">
                    <FolderOpen size={44} strokeWidth={1.3} />
                    <i />
                    <i />
                  </div>
                  <div>
                    <h3>{data.projects.length ? '在项目下开始对话' : '从本机项目开始'}</h3>
                    <p>打开项目目录即可查看本机历史对话，或新建对话继续开发。</p>
                  </div>
                  <button
                    className="circle-button"
                    aria-label="进入项目"
                    onClick={() => {
                      if (data.projects[0]) go({ view: 'project', project: data.projects[0].id });
                      else openFolder();
                    }}
                  >
                    <ArrowRight size={18} />
                  </button>
                </div>
              )}
              {total > 0 && (
                <>
                  <div className="section-heading">
                    <h2>最近任务</h2>
                  </div>
                  <div className="surface">
                    <TaskRows
                      items={separateTasks.slice(0, 5)}
                      projects={data.projects}
                      select={openTask}
                    />
                  </div>
                </>
              )}
              <div className="section-heading">
                <h2>账号与额度</h2>
                <button className="text" onClick={() => go({ view: 'accounts' })}>
                  管理账号 <ArrowRight size={14} />
                </button>
              </div>
              {accounts}
            </>
          ) : view === 'accounts' ? (
            <>
              <header className="page-heading">
                <div>
                  <div className="heading-symbol">
                    <WalletCards size={16} />
                    本地连接
                  </div>
                  <h1>账号与额度</h1>
                </div>
                <div className="actions">
                  <button className="primary" onClick={addAccount}>
                    <Plus size={15} />
                    添加账号
                  </button>
                  <button disabled={busy || !data.accounts.length} onClick={refreshAll}>
                    <RefreshCw size={15} />
                    {busy ? '正在核对…' : '刷新全部'}
                  </button>
                </div>
              </header>
              <p className="intro">
                额度每 5 分钟自动核对。打开账号可查看所有额度窗口、数据来源和采集时间。
              </p>
              {accounts}
            </>
          ) : view === 'plugins' ? (
            <PluginsView
              projects={data.projects}
              activeProjectId={page.project}
              tick={tick}
              guard={guard}
            />
          ) : view === 'project' && project ? (
            <ProjectChats
              key={project.id}
              project={project}
              chats={chatsByProject.get(project.id) || []}
              create={() => createChat(project.id)}
              open={openChat}
              manage={(c) => setPop({ type: 'chat-options', id: c.id })}
              options={() => setPop({ type: 'project-options', id: project.id })}
              route={() => setPop({ type: 'route', id: project.id })}
              guard={guard}
            >
              <div className="section-heading">
                <h2>开发任务</h2>
                <button className="text" onClick={() => setPop({ type: 'create', id: project.id })}>
                  <Plus size={14} />
                  新建任务
                </button>
              </div>
              {separateTasks.some((t) => t.projectId === project.id) && (
                <div className="surface">
                  <TaskRows
                    items={separateTasks.filter((t) => t.projectId === project.id)}
                    select={openTask}
                  />
                </div>
              )}
              {separateTasks.some((t) => t.projectId === project.id) && (
                <button
                  className="text"
                  onClick={() => setPop({ type: 'history', id: project.id })}
                >
                  <History size={14} />
                  为开发任务选择历史资料
                </button>
              )}
            </ProjectChats>
          ) : view === 'chat' && chat && project ? (
            <ConversationView
              key={chat.id}
              chat={chat}
              project={project}
              accounts={data.accounts}
              permissions={data.approvals.filter((p) => p.taskId === chat.taskId)}
              tick={tick}
              guard={guard}
              manage={() => setPop({ type: 'chat-options', id: chat.id })}
              route={() => setPop({ type: 'route', id: project.id })}
              details={() => go({ view: 'task', project: project.id, task: chat.taskId! })}
            />
          ) : task ? (
            <TaskView
              key={task.id}
              task={task}
              accounts={data.accounts}
              permissions={data.approvals.filter((a) => a.taskId === task.id)}
              tick={tick}
              guard={guard}
            />
          ) : null}
        </div>
      </main>
      {pop?.type === 'project-options' && pPop && (
        <ProjectSettings
          project={pPop}
          guard={guard}
          close={() => setPop(null)}
          hidden={() => {
            if (page.project === pPop.id) go({ view: 'home' });
            else setPop(null);
          }}
        />
      )}
      {pop?.type === 'chat-options' &&
        (() => {
          const c = data.conversations.find((c) => c.id === pop.id);
          return (
            c && (
              <ConversationSettings
                chat={c}
                guard={guard}
                close={() => setPop(null)}
                changed={() => {
                  if (page.chat === c.id && !c.archived)
                    go({ view: 'project', project: c.projectId });
                  else setPop(null);
                }}
              />
            )
          );
        })()}
      {pop?.type === 'account' && aPop && (
        <AccountForm
          key={aPop.id}
          account={aPop}
          presets={data.presets || []}
          close={() => setPop(null)}
          onChange={() => void reload()}
          onSelectAccount={async (nextId) => {
            await reload();
            setPop({ type: 'account', id: nextId });
          }}
          projectCount={data.projects.filter((p) => p.route.includes(aPop.id)).length}
        />
      )}
      {pop?.type === 'add-account' && (
        <AddAccount
          accounts={data.accounts}
          presets={data.presets || []}
          projectCount={data.projects.length}
          close={() => setPop(null)}
          created={async (id, openSettings) => {
            await reload();
            if (openSettings) setPop({ type: 'account', id });
            else setPop(null);
          }}
        />
      )}
      {pop?.type === 'history' && pPop && <HistoryForm p={pPop} close={() => setPop(null)} />}
      {pop?.type === 'route' && pPop && (
        <RouteForm p={pPop} accounts={data.accounts} saved={reload} close={() => setPop(null)} />
      )}
      {pop?.type === 'create' && pPop && (
        <NewTask
          project={pPop}
          close={() => setPop(null)}
          created={(id) => {
            void reload();
            go({ view: 'task', project: pPop.id, task: id });
          }}
        />
      )}
      {error && (
        <div className="toast" role="alert">
          {error}
          <button aria-label="关闭提示" onClick={() => setError('')}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
