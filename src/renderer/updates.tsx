import { useCallback, useEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { Download } from 'lucide-react';
import { Modal } from './ui';

type Release = { current: string; version: string | null; notes: string | null };
type Progress = { phase: 'download'; percent: number | null } | { phase: 'install' };

export function SoftwareUpdate({ active }: { active: number }) {
  const [open, setOpen] = useState(false);
  const [release, setRelease] = useState<Release | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    setError('');
    try {
      setRelease(await invoke<Release>('check_update'));
    } catch (e) {
      setError(String(e));
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }, []);
  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), 6 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [check]);

  async function install() {
    if (!release?.version || active || busy.current) return;
    busy.current = true;
    setError('');
    setProgress({ phase: 'download', percent: null });
    const channel = new Channel<Progress>();
    channel.onmessage = setProgress;
    try {
      await invoke('install_update', { version: release.version, progress: channel });
    } catch (e) {
      setError(String(e));
      setProgress(null);
      busy.current = false;
    }
  }
  return (
    <>
      <button className="nav update-entry" onClick={() => {
        setOpen(true);
        if (!release?.version) void check();
      }}>
        <Download size={15} />
        {release?.version ? '更新至 ' + release.version : '检查更新'}
      </button>
      {open && (
        <Modal title="软件更新" close={() => setOpen(false)}>
          {release && <p>当前版本 {release.current}</p>}
          <div aria-live="polite">
            {checking ? <p>正在检查更新…</p> : error ? <p role="alert">{error}</p> :
              release?.version ? <h3>新版本 {release.version}</h3> :
              release && <p>已是最新版本</p>}
            {release?.version && release.notes && <p className="release-notes">{release.notes}</p>}
            {progress && <p>{progress.phase === 'install' ? '正在安装，即将重启…' :
              '正在下载更新' + (progress.percent === null ? '…' : ' ' + progress.percent + '%')}</p>}
            {!!active && release?.version && <p>有任务正在运行，可在暂停或完成后安装。</p>}
          </div>
          <div className="actions">
            <button disabled={checking || !!progress} onClick={() => void check()}>重新检查</button>
            {release?.version && <button className="primary" disabled={!!active || checking || !!progress}
              onClick={() => void install()}>安装并重启</button>}
          </div>
        </Modal>
      )}
    </>
  );
}
