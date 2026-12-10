import { useState } from 'react';
import type { Conversation, Project, Task } from '../shared/types';
import { L, when } from './i18n';
import { call, Chip, PM, PROV, pathHint, stateLabel, type Guard, type Tone } from './ui';
import { mod, copyText } from './native';

type Src = Conversation['source'];
const ORDER: Src[] = ['codex', 'claude', 'gemini', 'deepseek', 'local'];

export function ProjectView({
  project,
  projects,
  chats,
  tasks,
  guard,
  openChat,
  newChat,
  openTask,
  newTask,
  history,
  remove,
  menu,
  renaming,
  setRenaming,
  say,
}: {
  project: Project;
  projects: Project[];
  chats: Conversation[];
  tasks: Task[];
  guard: Guard;
  openChat: (c: Conversation) => void;
  newChat: () => void;
  openTask: (t: Task) => void;
  newTask: () => void;
  history: () => void;
  remove: () => void;
  menu: (c: Conversation, x: number, y: number) => void;
  renaming: string | null;
  setRenaming: (id: string | null) => void;
  say: (text: string, action?: () => void, label?: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [tab, setTab] = useState<Src | 'all'>('all');
  const [title, setTitle] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  if (renaming && renaming !== editing) {
    setEditing(renaming);
    setTitle(chats.find((c) => c.id === renaming)?.title || '');
  }
  const dup = projects.filter((p) => p.name === project.name).length > 1;
  const visible = chats.filter((c) => archived || !c.archived);
  const counts = new Map<Src, number>();
  for (const c of visible) counts.set(c.source, (counts.get(c.source) || 0) + 1);
  const q = query.trim().toLowerCase();
  const list = visible
    .filter((c) => (tab === 'all' || c.source === tab) && (!q || c.title.toLowerCase().includes(q)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);
  const imported = chats.filter((c) => c.source !== 'local');
  const finishRename = (save: boolean) => {
    const id = editing;
    setEditing(null);
    setRenaming(null);
    if (save && id && title.trim()) guard(() => call({ type: 'chat.rename', chatId: id, title: title.trim() }));
  };
  const sources = ORDER.filter((s) => s !== 'local').map((s) => {
    const n = chats.filter((c) => c.source === s).length;
    const issue = project.syncIssue && project.syncIssue.toLowerCase().includes(s) ? project.syncIssue : '';
    const tone: Tone = issue ? 'fail' : n ? 'ok' : project.syncing ? 'run' : 'info';
    return {
      s,
      tone,
      text: issue
        ? L('读取失败', "Couldn't read")
        : n
        ? L(n + ' 个对话', n === 1 ? '1 chat' : n + ' chats')
        : project.syncing
        ? L('正在查找…', 'Looking…')
        : L('没有找到', 'None found'),
      issue,
    };
  });
  const found = sources.filter((x) => x.tone === 'ok').length;
  const tone = (s: Task['state']): Tone =>
    ({ running: 'run', waiting: 'wait', attention: 'att', paused: 'wait', review: 'ok', done: 'done', desktop: 'wait', draft: 'info' } as const)[s];

  return (
    <>
      <div className="vh">
        <h1>{project.name}</h1>
        <span className="pathbox" title={project.path}>
          <span>
            {/* The box truncates from the left (rtl); bdi keeps the path's own slashes in order. */}
            <bdi dir="ltr">{dup ? pathHint(project.path) : project.path}</bdi>
          </span>
          <button
            className="btn btn-g sm"
            aria-label={L('复制路径 ', 'Copy path ') + project.path}
            onClick={() => void copyText(project.path).then(() => say(L('已复制路径', 'Path copied')))}
          >
            {L('复制路径', 'Copy path')}
          </button>
        </span>
        <span style={{ flex: 1 }} />
        <button className="btn btn-s sm" disabled={project.syncing} onClick={() => guard(() => call({ type: 'project.sync', projectId: project.id }))}>
          {project.syncing ? L('正在同步…', 'Syncing…') : L('立即同步', 'Sync now')}
        </button>
        <button className="btn btn-p sm" onClick={newChat}>
          {L('新建对话', 'New chat')}
          <span className="kbd">{mod}N</span>
        </button>
      </div>
      <div className="scroll">
        <div className="panel">
          <div className="card" style={{ margin: '0 0 16px' }}>
            <div className="cardh">
              <span className="grow">{L('这个目录的历史来源', 'History sources for this folder')}</span>
              <span className="hint" style={{ fontWeight: 400 }}>
                {project.checked
                  ? L(found + ' 个来源有对话 · ' + when(project.checked, true) + ' 检查', found + ' with chats · checked ' + when(project.checked, true))
                  : L('尚未检查', 'Not checked yet')}
              </span>
            </div>
            <div className="cardb" style={{ gap: 0, paddingTop: 2, paddingBottom: 4 }}>
              {sources.map((x) => (
                <div className="src" key={x.s}>
                  <PM p={x.s} />
                  <span className="grow">
                    {PROV[x.s].name()}
                    {x.issue && <small className="hint" style={{ display: 'block' }}>{x.issue}</small>}
                  </span>
                  <Chip tone={x.tone}>{x.text}</Chip>
                  {x.issue && (
                    <button className="btn btn-s sm" onClick={() => guard(() => call({ type: 'project.sync', projectId: project.id }))}>
                      {L('重试', 'Retry')}
                    </button>
                  )}
                </div>
              ))}
              <div className="src">
                <span className="grow hint">{L('只想导入部分对话？', 'Only want some of them?')}</span>
                <button className="btn btn-g sm" onClick={history}>
                  {L('选择要导入的历史…', 'Choose history to import…')}
                </button>
              </div>
            </div>
          </div>
          {!imported.length && !project.syncing && (
            <div className="inl info" style={{ margin: '0 0 16px' }}>
              <span className="grow">
                {L('没有找到这个目录之前的对话。新建一个对话，它会保存在 Multi-AI 里。', "No earlier chats were found for this folder. Start a new chat; it's saved here in Multi-AI.")}
              </span>
              <button className="btn btn-p sm" onClick={newChat}>
                {L('新建对话', 'New chat')}
              </button>
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
            <label className="srch" style={{ flex: 1, minWidth: 220, margin: 0 }}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              <span className="sr">{L('搜索这个项目的对话', 'Search chats in this project')}</span>
              <input
                placeholder={L('搜索 ' + project.name + ' 的对话', 'Search chats in ' + project.name)}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.stopPropagation();
                    setQuery('');
                  }
                }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text-2)' }}>
              <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
              {L('显示已归档', 'Show archived')}
            </label>
          </div>
          <div className="tabs" role="group" aria-label={L('按来源筛选', 'Filter by source')} style={{ marginBottom: 12 }}>
            <button className={'tab' + (tab === 'all' ? ' on' : '')} aria-pressed={tab === 'all'} onClick={() => setTab('all')}>
              {L('全部', 'All')}{' '}
              <span className="num" style={{ opacity: 0.75 }}>
                {visible.length}
              </span>
            </button>
            {ORDER.filter((s) => counts.get(s)).map((s) => (
              <button key={s} className={'tab' + (tab === s ? ' on' : '')} aria-pressed={tab === s} onClick={() => setTab(s)}>
                {PROV[s].name()}{' '}
                <span className="num" style={{ opacity: 0.75 }}>
                  {counts.get(s)}
                </span>
              </button>
            ))}
          </div>
          <div role="list" aria-label={L('对话', 'Chats')} style={{ borderTop: '1px solid var(--line)' }}>
            {list.map((c) => (
              <div className="lrow" role="listitem" key={c.id}>
                <PM p={c.source} size="lg" label={PROV[c.source].name()} />
                {editing === c.id ? (
                  <span style={{ display: 'flex', gap: 6 }}>
                    <label className="sr" htmlFor="rn">
                      {L('对话标题', 'Chat title')}
                    </label>
                    <input
                      id="rn"
                      className="inp sm"
                      autoFocus
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) finishRename(true);
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          finishRename(false);
                        }
                      }}
                    />
                    <button className="btn btn-p sm" onClick={() => finishRename(true)}>
                      {L('保存', 'Save')}
                    </button>
                    <button className="btn btn-g sm" onClick={() => finishRename(false)}>
                      {L('取消', 'Cancel')}
                    </button>
                  </span>
                ) : (
                  <button className="t" onClick={() => openChat(c)} style={{ textAlign: 'left' }}>
                    <b>{c.title}</b>
                    <small>
                      {c.source === 'local' ? L('在 Multi-AI 中创建', 'Created in Multi-AI') : L('导入自 ' + PROV[c.source].name(), 'Imported from ' + PROV[c.source].name())}
                      {c.archived && L(' · 已归档', ' · Archived')}
                      {c.pinned && L(' · 已置顶', ' · Pinned')}
                      {c.state && c.state !== 'done' && ' · ' + stateLabel(c.state)}
                    </small>
                  </button>
                )}
                <span className="hint">{when(c.updated)}</span>
                <span>
                  {c.archived && (
                    <button
                      className="btn btn-s sm"
                      onClick={() => {
                        guard(() => call({ type: 'chat.archive', chatId: c.id, value: false }));
                        say(L('对话已恢复', 'Chat restored'));
                      }}
                    >
                      {L('恢复', 'Restore')}
                    </button>
                  )}
                </span>
                <button
                  className="ib"
                  aria-label={L(c.title + ' 的更多操作', 'More actions for ' + c.title)}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    menu(c, r.right - 200, r.bottom + 4);
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
                    <circle cx="8" cy="8" r="1.3" fill="currentColor" />
                    <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
                  </svg>
                </button>
              </div>
            ))}
            {!list.length && q && <p className="hint" style={{ padding: '16px 4px' }}>{L('没有匹配“' + query.trim() + '”的对话。', 'No chats match “' + query.trim() + '”.')}</p>}
            {!list.length && !q && <p className="hint" style={{ padding: '16px 4px' }}>{L('还没有对话。', 'No chats yet.')}</p>}
          </div>

          <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1 }}>{L('任务', 'Tasks')}</span>
            <button className="btn btn-s sm" onClick={newTask}>
              {L('新建任务…', 'New task…')}
            </button>
          </h2>
          {tasks.length ? (
            <div role="list" style={{ borderTop: '1px solid var(--line)' }}>
              {[...tasks]
                .sort((a, b) => b.updated - a.updated)
                .map((t) => (
                  <div className="lrow" role="listitem" key={t.id} style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}>
                    <button className="t" onClick={() => openTask(t)} style={{ textAlign: 'left' }}>
                      <b>{t.title}</b>
                      <small>{t.reason || t.goal}</small>
                    </button>
                    <Chip tone={tone(t.state)}>{stateLabel(t.state)}</Chip>
                    <span className="hint">{when(t.updated)}</span>
                  </div>
                ))}
            </div>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              {L('任务会写明目标和验收条件，由接手顺序中的账号完成，然后交给你验收。', 'A task states a goal and acceptance checks. Accounts in the handoff order work on it, then hand it to you for review.')}
            </p>
          )}

          <div style={{ marginTop: 28, paddingTop: 16, borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className="hint" style={{ flex: 1 }}>
              {L('移除项目只是把它移出 Multi-AI，目录里的文件不受影响。', 'Removing a project takes it out of Multi-AI. Files in the folder are not touched.')}
            </span>
            <button className="btn btn-s sm" onClick={remove}>
              {L('移除项目…', 'Remove project…')}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
