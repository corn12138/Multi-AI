import { useEffect, useState } from 'react';
import type { Account, AttachmentItem, Change, Entry, Permission, Task, TaskDetail } from '../shared/types';
import { L, when } from './i18n';
import { eventText } from './coreText';
import { call, Chip, errorText, PM, stateLabel, type Guard, type Tone } from './ui';
import { AttachmentPickerButton, ComposerAttachmentStrip, MessageAttachments, useAttachmentDropZone } from './attachments';

const toneOf = (s: Task['state']): Tone =>
  ({ running: 'run', waiting: 'wait', attention: 'att', paused: 'wait', review: 'ok', done: 'done', desktop: 'wait', draft: 'info' } as const)[s];
const kindTitle = (k: Entry['kind']) =>
  ({
    request: L('开发目标', 'Goal set'),
    note: L('补充说明', 'Note'),
    message: L('回复', 'Reply'),
    tool_start: L('开始执行', 'Started a step'),
    tool_end: L('执行结果', 'Step result'),
    approval: L('权限申请', 'Permission request'),
    handoff: L('交接', 'Handoff'),
    system: L('运行记录', 'Run record'),
    review: L('验收', 'Review'),
  })[k];
const kindTone = (k: Entry['kind']): Tone =>
  ({ request: 'info', note: 'info', message: 'ok', tool_start: 'run', tool_end: 'done', approval: 'att', handoff: 'wait', system: 'info', review: 'ok' } as const)[k];

/** Splits a unified diff into display lines with old/new line numbers. */
function diffLines(patch: string) {
  const out: { cls: string; n: string; sign: string; sr: string; t: string }[] = [];
  let o = 0,
    n = 0;
  for (const line of patch.split('\n')) {
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (h) {
      o = +h[1];
      n = +h[2];
      out.push({ cls: 'hunk', n: '', sign: '', sr: '', t: line });
      continue;
    }
    if (/^(diff |index |--- |\+\+\+ )/.test(line)) continue;
    if (line.startsWith('+')) out.push({ cls: 'add', n: String(n++), sign: '+', sr: L('新增', 'added'), t: line.slice(1) });
    else if (line.startsWith('-')) out.push({ cls: 'del', n: String(o++), sign: '−', sr: L('删除', 'removed'), t: line.slice(1) });
    else if (line || out.length) {
      out.push({ cls: '', n: String(n), sign: '', sr: '', t: line.slice(1) });
      o++;
      n++;
    }
  }
  return out;
}
const count = (c: Change) => {
  let add = 0,
    del = 0;
  for (const l of c.patch.split('\n')) {
    if (l.startsWith('+') && !l.startsWith('+++')) add++;
    if (l.startsWith('-') && !l.startsWith('---')) del++;
  }
  return { add, del };
};

export function TaskView({
  task,
  accounts,
  permissions,
  tick,
  guard,
  back,
}: {
  task: Task;
  accounts: Account[];
  permissions: Permission[];
  tick: number;
  guard: Guard;
  back: () => void;
}) {
  const [detail, setDetail] = useState<TaskDetail | null>(null),
    [loadError, setLoadError] = useState(''),
    [feedback, setFeedback] = useState(''),
    [changesOpen, setChangesOpen] = useState(false),
    [attachments, setAttachments] = useState<AttachmentItem[]>([]),
    [attachError, setAttachError] = useState(''),
    [width, setWidth] = useState(innerWidth);
  useEffect(() => {
    const r = () => setWidth(innerWidth);
    addEventListener('resize', r);
    return () => removeEventListener('resize', r);
  }, []);
  useEffect(() => {
    let valid = true;
    const handle = setTimeout(
      () =>
        void call<TaskDetail>({ type: 'task.detail', taskId: task.id }).then(
          (d) => valid && (setDetail(d), setLoadError('')),
          (e) => valid && setLoadError(errorText(e)),
        ),
      task.state === 'running' ? 120 : 0,
    );
    return () => {
      valid = false;
      clearTimeout(handle);
    };
  }, [task.id, task.state, tick]);
  const desktop = accounts.find((a) => a.provider === 'claude' && a.localProfile && !a.profile && ['desktop', 'ready'].includes(a.state));
  const external = task.state === 'desktop';
  const review = task.state === 'review';
  const ack = task.state === 'attention' && !!detail?.unresolved.length;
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
      await call({ type, taskId: task.id, text: feedback, attachments: ids.length ? ids : undefined });
      setFeedback('');
      setAttachments([]);
      setChangesOpen(false);
    }, 'task:' + task.id);
  const handback = (complete: boolean) =>
    guard(async () => {
      await call({ type: 'task.desktopReturn', taskId: task.id, text: feedback, complete });
      setFeedback('');
    }, 'task:' + task.id);
  const lastRun = detail?.runs[detail.runs.length - 1];
  const worker = lastRun ? accounts.find((a) => a.id === lastRun.accountId) : undefined;
  const checks = task.acceptance
    .split(/\n+/)
    .map((s) => s.replace(/^\s*([-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
  const accepted = detail?.events.filter((e) => e.kind === 'review').at(-1);
  const cols = width - 272 >= 1000 ? 'minmax(0,1fr) 320px' : 'minmax(0,1fr)';

  return (
    <>
      <div className="vh">
        <h1>{task.title}</h1>
        <Chip tone={toneOf(task.state)}>{stateLabel(task.state)}</Chip>
        <span style={{ flex: 1 }} />
        <button className="btn btn-s md" onClick={back}>
          {L('返回对话', 'Back to chat')}
        </button>
        {(task.state === 'running' || task.state === 'waiting') && (
          <button className="btn btn-s sm" onClick={() => guard(() => call({ type: 'task.pause', taskId: task.id }), 'task:' + task.id)}>
            {L('暂停任务', 'Pause task')}
          </button>
        )}
        {(task.state === 'paused' || task.state === 'draft') && (
          <button className="btn btn-p sm" onClick={() => guard(() => call({ type: 'task.start', taskId: task.id }), 'task:' + task.id)}>
            {task.state === 'draft' ? L('开始任务', 'Start task') : L('恢复任务', 'Resume task')}
          </button>
        )}
        {['draft', 'paused', 'waiting'].includes(task.state) && desktop && (
          <button className="btn btn-g sm" onClick={() => guard(() => call({ type: 'task.desktop', taskId: task.id, accountId: desktop.id }), 'task:' + task.id)}>
            {L('交给 Claude Desktop', 'Hand to Claude Desktop')}
          </button>
        )}
      </div>
      <div className="scroll">
        <div className="panel" style={{ display: 'grid', gridTemplateColumns: cols, gap: 28, maxWidth: 1120 }}>
          <div style={{ minWidth: 0 }}>
            {task.reason && task.state !== 'done' && (
              <div className={'inl ' + (task.state === 'attention' ? 'att' : task.state === 'waiting' ? 'wait' : 'info')} style={{ margin: '0 0 12px' }} role="status">
                <span className="grow">
                  {task.reason}
                  {task.wake && L(' · ' + when(task.wake, true) + ' 复核', ' · checks again ' + when(task.wake, true))}
                </span>
              </div>
            )}
            {loadError && (
              <div className="inl fail" role="alert" style={{ margin: '0 0 12px' }}>
                <span className="grow">{loadError}</span>
              </div>
            )}
            {permissions.map((p) => (
              <div className="card perm" key={p.id} id={'perm-' + p.id} style={{ margin: '0 0 12px' }}>
                <div className="cardh">
                  <Chip tone="att" bare />
                  <span className="grow">{p.title}</span>
                </div>
                <div className="cardb">
                  <pre className="permq" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                    {p.description}
                  </pre>
                  <div className="actions">
                    <button className="btn btn-p sm" onClick={() => guard(() => call({ type: 'approval', id: p.id, allow: true }), 'approval:' + p.id)}>
                      {L('允许一次', 'Allow once')}
                    </button>
                    <button className="btn btn-s sm" onClick={() => guard(() => call({ type: 'approval', id: p.id, allow: false }), 'approval:' + p.id)}>
                      {L('拒绝', 'Deny')}
                    </button>
                  </div>
                </div>
              </div>
            ))}
            <h2 style={{ marginTop: 4 }}>{L('目标', 'Goal')}</h2>
            <p style={{ margin: 0, fontSize: 14, lineHeight: '21px', whiteSpace: 'pre-wrap' }}>{task.goal}</p>
            <h2>
              {L('验收条件', 'Acceptance checks')} · {review || task.state === 'done' ? L('待你确认', 'for you to confirm') : L(checks.length + ' 项', checks.length + (checks.length === 1 ? ' check' : ' checks'))}
            </h2>
            {checks.map((c, i) => (
              <div className="crit" key={i}>
                <Chip tone={task.state === 'done' ? 'ok' : review ? 'info' : 'wait'} bare />
                <span>{c}</span>
                <span className="hint">{task.state === 'done' ? L('已验收', 'Accepted') : review ? L('请检查', 'Check it') : L('尚未检查', 'Not checked yet')}</span>
              </div>
            ))}
            <h2>{L('任务开始以来的文件改动', 'File changes since the task started')}</h2>
            {!detail && <p className="hint">{L('正在读取…', 'Loading…')}</p>}
            {detail && !detail.changes.length && <p className="hint" style={{ margin: 0 }}>{L('还没有文件改动。', 'No file changes yet.')}</p>}
            {detail?.changes.map((d) => {
              const { add, del } = count(d);
              return (
                <div className="diff" key={d.path}>
                  <div className="diffh">
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.path}</span>
                    <span style={{ color: 'var(--ok)' }}>+{add}</span>
                    <span style={{ color: 'var(--fail)' }}>−{del}</span>
                    <span className="hint" style={{ fontFamily: 'inherit' }}>
                      {{ 新增: L('新增', 'Added'), 修改: L('修改', 'Modified'), 删除: L('删除', 'Deleted') }[d.type]}
                    </span>
                  </div>
                  <div className="diffb" tabIndex={0} role="region" aria-label={L(d.path + ' 的改动', 'Diff of ' + d.path)}>
                    {diffLines(d.patch).map((l, i) => (
                      <div className={'dl ' + l.cls} key={i}>
                        <span className="n">{l.n}</span>
                        <span className="s" aria-label={l.sr}>
                          {l.sign}
                        </span>
                        <span>{l.t}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            {detail && detail.baselineCount > 0 && (
              <details className="hint" style={{ marginTop: 8 }}>
                <summary>{L('任务开始前已有 ' + detail.baselineCount + ' 项改动', detail.baselineCount + ' changes existed before the task started')}</summary>
                <pre style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{detail.startChanges.join('\n')}</pre>
              </details>
            )}
            {ack && (
              <div className="card" style={{ marginTop: 16 }}>
                <div className="cardh">
                  <span className="grow">{L('核对中断时的操作', 'Check what happened when it stopped')}</span>
                </div>
                <div className="cardb">
                  {detail!.unresolved.map((e) => (
                    <pre key={e.id} style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'var(--mono)', fontSize: 12.5 }}>
                      {e.text}
                    </pre>
                  ))}
                  <div className="fld">
                    <label htmlFor="rec">{L('你核实到的结果', 'What you found')}</label>
                    <textarea id="rec" className="inp" rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                  </div>
                  <div className="actions">
                    <button className="btn btn-p" disabled={!feedback.trim()} onClick={() => send('task.reconcile')}>
                      {L('保存核对结果', 'Save what you found')}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {external && (
              <div className="card" style={{ marginTop: 16 }}>
                <div className="cardh">
                  <span className="grow">{L('Claude Desktop 的结果', "Claude Desktop's result")}</span>
                </div>
                <div className="cardb">
                  <div className="fld">
                    <label htmlFor="dr">{L('粘贴结果和测试记录', 'Paste the result and test output')}</label>
                    <textarea id="dr" className="inp" rows={4} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
                  </div>
                  <div className="actions">
                    <button className="btn btn-p" disabled={!feedback.trim()} onClick={() => handback(true)}>
                      {L('交回并验收', 'Return for review')}
                    </button>
                    <button className="btn btn-s" disabled={!feedback.trim()} onClick={() => handback(false)}>
                      {L('已停止，交回工作台', 'Stopped; return to the workbench')}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {review && (
              <div className="card" style={{ marginTop: 16 }}>
                <div className="cardh">
                  <span className="grow">{L('决定这次交付', 'Decide on this delivery')}</span>
                </div>
                <div className="cardb">
                  {changesOpen ? (
                    <>
                      {allowAttach && <ComposerAttachmentStrip items={attachments} onRemove={(id) => setAttachments((p) => p.filter((x) => x.id !== id))} />}
                      <div className="fld" {...dz.dropProps}>
                        <label htmlFor="rc">{L('需要改什么？', 'What should change?')}</label>
                        <textarea id="rc" className="inp" rows={3} autoFocus value={feedback} onPaste={dz.onPaste} onChange={(e) => setFeedback(e.target.value)} />
                      </div>
                      {attachError && (
                        <p role="alert" className="hint" style={{ color: 'var(--fail)', margin: 0 }}>
                          {attachError}
                        </p>
                      )}
                      <div className="actions">
                        <button className="btn btn-p" disabled={!feedback.trim() && !attachments.length} onClick={() => send('task.revise')}>
                          {L('发给 ' + (worker?.label || lastRun?.accountLabel || '下一个账号'), 'Send to ' + (worker?.label || lastRun?.accountLabel || 'the next account'))}
                        </button>
                        <AttachmentPickerButton
                          staging={dz.staging}
                          openPicker={() => void dz.openPicker()}
                          fileInputRef={dz.fileInputRef}
                          onFilesSelected={(files) => void dz.ingestFiles(files)}
                        />
                        <button className="btn btn-g" onClick={() => setChangesOpen(false)}>
                          {L('取消', 'Cancel')}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="actions">
                        <button className="btn btn-p" onClick={() => guard(() => call({ type: 'task.accept', taskId: task.id }), 'task:' + task.id)}>
                          {L('接受交付', 'Accept delivery')}
                        </button>
                        <button className="btn btn-s" onClick={() => setChangesOpen(true)}>
                          {L('要求修改', 'Request changes')}
                        </button>
                        {desktop && (
                          <button className="btn btn-g" onClick={() => guard(() => call({ type: 'task.desktop', taskId: task.id, accountId: desktop.id }), 'task:' + task.id)}>
                            {L('请 Claude Desktop 再审一遍', 'Ask Claude Desktop for a second review')}
                          </button>
                        )}
                      </div>
                      <span className="hint">
                        {L(
                          '接受后改动保留在工作区，工作区可用于下一个任务。Multi-AI 不会提交或推送。',
                          "Accepting keeps the changes in the working tree and frees it for the next task. Multi-AI doesn't commit or push.",
                        )}
                      </span>
                    </>
                  )}
                </div>
              </div>
            )}
            {task.state === 'done' && (
              <div className="inl info" style={{ margin: '16px 0 0' }}>
                <span className="grow">
                  <b>{L('交付已于 ' + when(accepted?.at || task.updated, true) + ' 接受。', 'Delivery accepted ' + when(accepted?.at || task.updated, true) + '.')}</b>{' '}
                  {L('改动保留在工作区，未提交。工作区可用于下一个任务。', 'The changes stay in the working tree, uncommitted. The working tree is free for the next task.')}
                </span>
              </div>
            )}
            {!review && !ack && !external && task.state !== 'done' && (
              <div className="card" style={{ marginTop: 16 }} {...(allowAttach ? dz.dropProps : {})}>
                <div className="cardb">
                  {dz.dragging && <span className="hint">{L('松开以添加图片或文件', 'Drop to add images or files')}</span>}
                  <ComposerAttachmentStrip items={attachments} onRemove={(id) => setAttachments((p) => p.filter((x) => x.id !== id))} />
                  <div className="fld">
                    <label htmlFor="tn">{L('补充任务说明', 'Add a note to the task')}</label>
                    <textarea
                      id="tn"
                      className="inp"
                      rows={2}
                      value={feedback}
                      onPaste={dz.onPaste}
                      onChange={(e) => setFeedback(e.target.value)}
                      placeholder={L('记录决定、补充约束或下一步要求', 'A decision, a constraint or what to do next')}
                    />
                  </div>
                  {attachError && (
                    <p role="alert" className="hint" style={{ color: 'var(--fail)', margin: 0 }}>
                      {attachError}
                    </p>
                  )}
                  <div className="actions">
                    <AttachmentPickerButton
                      staging={dz.staging}
                      openPicker={() => void dz.openPicker()}
                      fileInputRef={dz.fileInputRef}
                      onFilesSelected={(files) => void dz.ingestFiles(files)}
                    />
                    <span style={{ flex: 1 }} />
                    <button className="btn btn-s" disabled={dz.staging || (!feedback.trim() && !attachments.length)} onClick={() => send('task.note')}>
                      {L('保存说明', 'Save note')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ marginTop: 4 }}>{L('时间线', 'Timeline')}</h2>
            <div className="tl" role="list">
              {detail?.events.map((e) => {
                const run = detail.runs.find((x) => x.id === e.runId);
                const acct = accounts.find((a) => a.id === run?.accountId);
                const text = eventText(e);
                const long = text.length > 280;
                return (
                  <div className={'tle' + (e.kind === 'handoff' || e.kind === 'review' ? ' big' : '')} role="listitem" key={e.id}>
                    <span className="dot">
                      <Chip tone={kindTone(e.kind)} bare />
                    </span>
                    <div className="h">
                      {acct && <PM p={acct.provider} />}
                      <span>
                        {kindTitle(e.kind)}
                        {run && ' · ' + (acct?.label || run.accountLabel)}
                      </span>
                      <span className="tm">{when(e.at, true)}</span>
                    </div>
                    <MessageAttachments items={e.attachments} />
                    {long ? (
                      <details className="d">
                        <summary>{text.split('\n')[0].slice(0, 120)}</summary>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{text}</div>
                      </details>
                    ) : (
                      <div className="d" style={{ whiteSpace: 'pre-wrap' }}>
                        {text}
                      </div>
                    )}
                  </div>
                );
              })}
              {detail && !detail.events.length && <p className="hint">{L('还没有运行记录。', 'Nothing has run yet.')}</p>}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
