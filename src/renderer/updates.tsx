import { useCallback, useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { L } from './i18n';
import { Chip } from './ui';

type Release = { current: string; version: string | null; notes: string | null; ready: boolean };
type Progress = { phase: 'download'; percent: number | null; received: number; total: number | null };
export type UpdState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'latest'; at: number }
  | { kind: 'avail' }
  | { kind: 'downloading'; percent: number | null; received: number }
  | { kind: 'ready' }
  | { kind: 'sigfail' }
  | { kind: 'error'; code: string };

/** Check, download and install are separate so a restart never interrupts a running task. */
export function useUpdates() {
  const [state, setState] = useState<UpdState>({ kind: 'idle' });
  const [release, setRelease] = useState<Release | null>(null);
  const busy = useRef(false);
  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: 'checking' });
    try {
      const r = await invoke<Release>('check_update');
      setRelease(r);
      setState(r.version ? (r.ready ? { kind: 'ready' } : { kind: 'avail' }) : { kind: 'latest', at: Date.now() });
    } catch (e) {
      setState({ kind: 'error', code: String(e) });
    } finally {
      busy.current = false;
    }
  }, []);
  const download = useCallback(async () => {
    if (busy.current || !release?.version) return;
    busy.current = true;
    setState({ kind: 'downloading', percent: null, received: 0 });
    const channel = new Channel<Progress>();
    channel.onmessage = (p) => setState({ kind: 'downloading', percent: p.percent, received: p.received });
    try {
      await invoke('download_update', { version: release.version, progress: channel });
      setState({ kind: 'ready' });
    } catch (e) {
      setState(String(e) === 'signature' ? { kind: 'sigfail' } : { kind: 'error', code: String(e) });
    } finally {
      busy.current = false;
    }
  }, [release]);
  const install = useCallback(async () => {
    if (busy.current || !release?.version) return;
    busy.current = true;
    try {
      await invoke('install_update', { version: release.version });
    } catch (e) {
      setState({ kind: 'error', code: String(e) });
    } finally {
      busy.current = false;
    }
  }, [release]);
  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), 6 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [check]);
  return { state, release, check, download, install };
}
export type Updates = ReturnType<typeof useUpdates>;

const errText = (code: string) =>
  ({
    network: L('连不上 GitHub。检查网络后再试。', "Couldn't reach GitHub. Check the connection and try again."),
    debug: L('开发版本不能自行安装更新。', "Development builds don't install updates."),
    changed: L('发布已经变化，请重新检查。', 'The release changed. Check again.'),
    busy: L('另一个更新操作正在进行。', 'Another update step is in progress.'),
    install: L('安装没有完成，当前版本保持不变。', "The install didn't finish. This version is unchanged."),
    config: L('更新设置不完整。', 'Update settings are incomplete.'),
  })[code] || code;

export function UpdatePopover({
  updates,
  open,
  setOpen,
  running,
  pause,
  viewTask,
}: {
  updates: Updates;
  open: boolean;
  setOpen: (v: boolean) => void;
  running: { title: string; account: string } | null;
  pause: () => void;
  viewTask: () => void;
}) {
  const { state: s, release } = updates;
  const v = release?.version || '';
  const badge = s.kind === 'avail' || s.kind === 'ready';
  const deferred = s.kind === 'ready' && !!running;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.parentElement?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener('mousedown', away);
    return () => removeEventListener('mousedown', away);
  }, [open]);
  return (
    <div style={{ position: 'relative' }}>
      <button className="frow" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {L('检查更新', 'Check for updates')}
        {badge ? (
          <span className="chip c-ok" style={{ marginLeft: 'auto', height: 18, fontSize: 11 }}>
            <span className="glyph" style={{ width: 10, height: 10, fontSize: 7 }}>
              ↑
            </span>
            {s.kind === 'ready' ? L('就绪', 'Ready') : v}
          </span>
        ) : (
          <span className="k">{release?.current || ''}</span>
        )}
      </button>
      {open && (
        <div
          ref={box}
          className="pop"
          role="dialog"
          aria-label={L('软件更新', 'Software update')}
          style={{ left: 0, bottom: 40 }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <b style={{ flex: 1 }}>{L('软件更新', 'Software update')}</b>
            <button className="ib" aria-label={L('关闭', 'Close')} onClick={() => setOpen(false)}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            </button>
          </div>
          <div className="hint" style={{ marginBottom: 10 }}>
            {L('已安装：' + (release?.current || '—') + ' · 启动时和每 6 小时检查 GitHub。', 'Installed: ' + (release?.current || '—') + ' · Checks GitHub at startup and every 6 hours.')}
          </div>
          {s.kind === 'idle' && (
            <button className="btn btn-s" onClick={() => void updates.check()}>
              {L('检查更新', 'Check for updates')}
            </button>
          )}
          {s.kind === 'checking' && (
            <div role="status" className="col8">
              <span>{L('正在检查更新…', 'Checking for updates…')}</span>
              <div className="prog">
                <i />
              </div>
            </div>
          )}
          {s.kind === 'latest' && (
            <div role="status" className="col8">
              <Chip tone="ok">{L('Multi-AI 已是最新版本', 'Multi-AI is up to date')}</Chip>
              <span className="hint">{L('刚刚检查过。', 'Checked just now.')}</span>
              <button className="btn btn-s sm" style={{ alignSelf: 'flex-start' }} onClick={() => void updates.check()}>
                {L('再次检查', 'Check again')}
              </button>
            </div>
          )}
          {s.kind === 'avail' && (
            <div className="col8">
              <b>{L('Multi-AI ' + v + ' 可用', 'Multi-AI ' + v + ' is available')}</b>
              <span className="hint" style={{ whiteSpace: 'pre-line' }}>
                {release?.notes || L('稳定版 · 已签名。', 'Stable release · signed.')}
              </span>
              <div className="actions">
                <button className="btn btn-p sm" onClick={() => void updates.download()}>
                  {L('下载', 'Download')}
                </button>
                <button className="btn btn-g sm" onClick={() => setOpen(false)}>
                  {L('稍后', 'Later')}
                </button>
              </div>
            </div>
          )}
          {s.kind === 'downloading' && (
            <div role="status" className="col8">
              <span>
                {L('正在下载 ' + v + '…', 'Downloading ' + v + '…')}{' '}
                {s.percent === null ? L('未报告大小', 'size not reported') : s.percent + '%'}
              </span>
              <div className="prog">
                <i style={s.percent === null ? undefined : { width: s.percent + '%', animation: 'none', marginLeft: 0 }} />
              </div>
              <span className="hint">{L('你可以继续工作。', 'You can keep working.')}</span>
            </div>
          )}
          {s.kind === 'ready' && !deferred && (
            <div className="col8">
              <b>{L(v + ' 已准备好安装', v + ' is ready to install')}</b>
              <span className="hint">
                {L('签名已验证。Multi-AI 会重启并重新打开这个项目和你的草稿。', 'Signature verified. Multi-AI restarts and reopens this project and your drafts.')}
              </span>
              <button className="btn btn-p sm" style={{ alignSelf: 'flex-start' }} onClick={() => void updates.install()}>
                {L('安装并重启', 'Install and restart')}
              </button>
            </div>
          )}
          {deferred && (
            <div className="col8">
              <Chip tone="wait" style={{ alignSelf: 'flex-start' }}>
                {L('等待进行中的任务', 'Waiting for a running task')}
              </Chip>
              <span style={{ lineHeight: '18px' }}>
                {L(
                  running!.account + ' 正在处理“' + running!.title + '”。暂停任务或等它完成后再安装。',
                  running!.account + ' is working on “' + running!.title + '”. Pause the task or let it finish, then install.',
                )}
              </span>
              <div className="actions">
                <button className="btn btn-s sm" onClick={pause}>
                  {L('暂停任务', 'Pause task')}
                </button>
                <button
                  className="btn btn-g sm"
                  onClick={() => {
                    setOpen(false);
                    viewTask();
                  }}
                >
                  {L('查看任务', 'View task')}
                </button>
              </div>
            </div>
          )}
          {s.kind === 'sigfail' && (
            <div role="alert" className="col8">
              <Chip tone="fail" style={{ alignSelf: 'flex-start' }}>
                {L('签名校验失败', 'Signature check failed')}
              </Chip>
              <span style={{ lineHeight: '18px' }}>
                {L(
                  '下载的安装包没有 Multi-AI 发布密钥的签名，所以没有安装。这台电脑上什么都没有改变。',
                  "The downloaded package isn't signed by the Multi-AI release key, so it wasn't installed. Nothing on this computer changed.",
                )}
              </span>
              <button className="btn btn-s sm" style={{ alignSelf: 'flex-start' }} onClick={() => void updates.download()}>
                {L('重新下载', 'Download again')}
              </button>
            </div>
          )}
          {s.kind === 'error' && (
            <div role="alert" className="col8">
              <Chip tone="fail" style={{ alignSelf: 'flex-start' }}>
                {L('没有完成', "Didn't finish")}
              </Chip>
              <span style={{ lineHeight: '18px' }}>{errText(s.code)}</span>
              <button className="btn btn-s sm" style={{ alignSelf: 'flex-start' }} onClick={() => void updates.check()}>
                {L('再次检查', 'Check again')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
