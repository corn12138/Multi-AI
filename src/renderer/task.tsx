import { useEffect, useState } from 'react';
import {
  Play,
  Pause,
  CheckCheck,
  MessageSquarePlus,
  FileDiff,
  Clock3,
  GitBranch,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { Account, AttachmentItem, Entry, Permission, Task, TaskDetail } from '../shared/types';
import { call, Empty, State, time, type Guard } from './ui';
import {
  AttachmentPickerButton,
  ComposerAttachmentStrip,
  MessageAttachments,
  useAttachmentDropZone,
} from './attachments';
const kinds: Record<Entry['kind'], string> = {
  request: '开发目标',
  note: '补充说明',
  message: 'Agent 回复',
  tool_start: '工具开始',
  tool_end: '工具结果',
  approval: '权限申请',
  handoff: '工作交接',
  system: '运行记录',
  review: '验收记录',
};
export function TaskView({
  task,
  accounts,
  permissions,
  tick,
  guard,
}: {
  task: Task;
  accounts: Account[];
  permissions: Permission[];
  tick: number;
  guard: Guard;
}) {
  const [detail, setDetail] = useState<TaskDetail | null>(null),
    [tab, setTab] = useState<'log' | 'diff' | 'info'>('log'),
    [feedback, setFeedback] = useState(''),
    [attachments, setAttachments] = useState<AttachmentItem[]>([]),
    [attachError, setAttachError] = useState(''),
    [loadError, setLoadError] = useState('');
  const desktop = accounts.find(
    (a) =>
      a.provider === 'claude' &&
      a.localProfile &&
      !a.profile &&
      ['desktop', 'ready'].includes(a.state),
  );
  useEffect(() => {
    let valid = true;
    const handle = setTimeout(
      () => {
        void call<TaskDetail>({ type: 'task.detail', taskId: task.id }).then(
          (d) => {
            if (valid) {
              setDetail(d);
              setLoadError('');
            }
          },
          (e) => {
            if (valid) setLoadError(String(e));
          },
        );
      },
      task.state === 'running' ? 120 : 0,
    );
    return () => {
      valid = false;
      clearTimeout(handle);
    };
  }, [task.id, task.state, tick]);
  const cmd = (type: 'task.pause' | 'task.start' | 'task.accept') =>
    guard(() => call({ type, taskId: task.id }));
  const external = task.state === 'desktop';
  const repoReview = task.state === 'review' || task.state === 'done',
    ack =
      task.state === 'attention' && (task.reason.includes('核对') || !!detail?.unresolved.length);
  const allowAttach = !external && !ack;
  const dz = useAttachmentDropZone(
    attachments,
    (added) => {
      setAttachError('');
      setAttachments((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...added.filter((x) => !seen.has(x.id))];
      });
    },
    setAttachError,
    !allowAttach,
  );
  const send = (type: 'task.revise' | 'task.note' | 'task.reconcile') =>
    guard(async () => {
      const ids = allowAttach ? attachments.map((a) => a.id) : [];
      await call({
        type,
        taskId: task.id,
        text: feedback,
        attachments: ids.length ? ids : undefined,
      });
      setFeedback('');
      setAttachments([]);
      setAttachError('');
    });
  const handback = (complete: boolean) =>
    guard(async () => {
      await call({ type: 'task.desktopReturn', taskId: task.id, text: feedback, complete });
      setFeedback('');
    });
  return (
    <>
      <header className="page-heading">
        <div>
          <div className="heading-symbol">
            <GitBranch size={17} />
            开发任务
          </div>
          <h1>{task.title}</h1>
        </div>
        <State state={task.state} />
      </header>
      <div className="surface task-controls">
        <div>
          <strong>{task.reason || '任务已建立'}</strong>
          {task.wake && <small>计划复核于 {time(task.wake, true)}</small>}
        </div>
        <div className="actions">
          {task.state === 'running' || task.state === 'waiting' ? (
            <button onClick={() => cmd('task.pause')}>
              <Pause size={15} />
              暂停
            </button>
          ) : null}
          {!repoReview && !external && task.state !== 'running' && !ack && (
            <button className="primary" onClick={() => cmd('task.start')}>
              <Play size={15} />
              {task.state === 'draft' ? '开始开发' : '继续任务'}
            </button>
          )}
          {['draft', 'paused', 'waiting'].includes(task.state) && desktop && (
            <button
              onClick={() =>
                guard(() => call({ type: 'task.desktop', taskId: task.id, accountId: desktop.id }))
              }
            >
              交给 Claude Desktop
            </button>
          )}
          {task.state === 'review' && (
            <button className="primary" onClick={() => cmd('task.accept')}>
              <CheckCheck size={16} />
              接受交付
            </button>
          )}
        </div>
      </div>
      {permissions.map((p) => (
        <section key={p.id} className="permission">
          <ShieldCheck size={18} />
          <div>
            <strong>{p.title}</strong>
            <pre>{p.description}</pre>
            <div className="actions">
              {[false, true].map((allow) => (
                <button
                  key={String(allow)}
                  className={allow ? 'primary' : ''}
                  onClick={() => guard(() => call({ type: 'approval', id: p.id, allow }))}
                >
                  {allow ? '允许一次' : '拒绝'}
                </button>
              ))}
            </div>
          </div>
        </section>
      ))}
      <div className="tabs" role="tablist">
        {(
          [
            ['log', '运行时间线', Clock3],
            ['diff', '文件改动', FileDiff],
            ['info', '目标与验收', CheckCheck],
          ] as const
        ).map(([id, label, G]) => (
          <button
            role="tab"
            aria-selected={tab === id}
            key={id}
            className={tab === id ? 'selected' : ''}
            onClick={() => setTab(id)}
          >
            <G size={16} />
            {label}
            {id === 'diff' && detail ? ' (' + detail.changes.length + ')' : ''}
          </button>
        ))}
      </div>
      {loadError && (
        <p className="error" role="alert">
          {loadError}
        </p>
      )}
      {!detail ? (
        <Empty title="正在读取任务记录…" />
      ) : tab === 'log' ? (
        <section className="timeline surface">
          {detail.events.length ? (
            detail.events.map((e) => {
              const run = detail.runs.find((x) => x.id === e.runId),
                acct = accounts.find((a) => a.id === run?.accountId);
              return (
                <article key={e.id} className={'event kind-' + e.kind}>
                  <i />
                  <div className="event-head">
                    <strong>{kinds[e.kind]}</strong>
                    {run && <small>{acct?.label || run.accountLabel}</small>}
                    <time>{time(e.at, true)}</time>
                  </div>
                  <MessageAttachments items={e.attachments} />
                  {e.text.length > 650 || e.kind === 'handoff' ? (
                    <details>
                      <summary>{e.text.split('\n')[0].slice(0, 100) || '展开记录'}</summary>
                      <pre>{e.text}</pre>
                    </details>
                  ) : (
                    <pre>{e.text}</pre>
                  )}
                </article>
              );
            })
          ) : (
            <Empty title="尚无运行记录" />
          )}
        </section>
      ) : tab === 'diff' ? (
        <section className="surface section">
          <h3>相对任务起点的改动</h3>
          {detail.changes.length ? (
            detail.changes.map((f) => (
              <details key={f.path} className="file-row">
                <summary>
                  <span className="tag">{f.type}</span>
                  {f.path}
                </summary>
                <pre className="diff">{f.patch}</pre>
              </details>
            ))
          ) : (
            <Empty title="当前没有文件改动" />
          )}
          {detail.baselineCount > 0 && (
            <details className="file-row">
              <summary>任务开始前已有 {detail.baselineCount} 项改动</summary>
              <pre>{detail.startChanges.join('\n')}</pre>
            </details>
          )}
        </section>
      ) : (
        <section className="surface section">
          <h3>开发目标</h3>
          <p className="preserve">{task.goal}</p>
          <h3>验收条件</h3>
          <p className="preserve">{task.acceptance}</p>
          <h3>执行记录</h3>
          {detail.runs.map((r) => (
            <p key={r.id}>
              {r.accountLabel} · {time(r.started, true)} · {r.outcome}
            </p>
          ))}
        </section>
      )}
      {ack && detail?.unresolved.length ? (
        <div className="warning">
          <strong>待核对的操作</strong>
          {detail.unresolved.map((e) => (
            <pre key={e.id}>{e.text}</pre>
          ))}
        </div>
      ) : null}
      <form
        className={'surface section composer' + (dz.dragging ? ' dragging' : '')}
        {...(allowAttach ? dz.dropProps : {})}
        onSubmit={(e) => {
          e.preventDefault();
          if (external) handback(true);
          else send(ack ? 'task.reconcile' : repoReview ? 'task.revise' : 'task.note');
        }}
      >
        {dz.dragging && <div className="drop-hint">松开以添加图片或文件</div>}
        <label>
          {external
            ? '桌面执行结果和测试记录'
            : ack
            ? '中断核对结果'
            : repoReview
            ? '验收反馈'
            : '补充任务说明'}
          {allowAttach && (
            <ComposerAttachmentStrip
              items={attachments}
              onRemove={(id) => setAttachments((prev) => prev.filter((x) => x.id !== id))}
            />
          )}
          <textarea
            rows={2}
            value={feedback}
            onPaste={allowAttach ? dz.onPaste : undefined}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder={
              ack
                ? '记录你在文件、进程或外部系统中核实的结果'
                : repoReview
                ? '填写需要返工的内容（可直接粘贴截图或文件）'
                : '记录决定、补充约束或下一步要求（支持粘贴图片与文件）'
            }
          />
        </label>
        {attachError && (
          <p role="alert" className="error">
            {attachError}
          </p>
        )}
        <div className="actions task-composer-foot">
          {allowAttach ? (
            <AttachmentPickerButton
              staging={dz.staging}
              openPicker={() => void dz.openPicker()}
              fileInputRef={dz.fileInputRef}
              onFilesSelected={(files) => void dz.ingestFiles(files)}
            />
          ) : (
            <span />
          )}
          <div className="actions end">
            {external && (
              <button type="button" disabled={!feedback.trim()} onClick={() => handback(false)}>
                已停止，交回工作台
              </button>
            )}
            <button
              disabled={
                dz.staging || (!feedback.trim() && (!allowAttach || attachments.length === 0))
              }
            >
              {repoReview ? <RotateCcw size={15} /> : <MessageSquarePlus size={15} />}{' '}
              {external
                ? '回传并验收'
                : ack
                ? '保存核对结果'
                : repoReview
                ? '打回并继续'
                : '保存补充'}
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
