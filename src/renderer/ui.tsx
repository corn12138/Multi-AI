import { workbench } from './bridge';
import { useEffect, useRef, type ReactNode } from 'react';
import { X, Command, Sparkles, Feather, Orbit, Server } from 'lucide-react';
import type { Account, Provider, TaskState } from '../shared/types';
import { stateLabels } from '../shared/types';
export const call = workbench.call;
export type Guard = (work: () => Promise<unknown>) => void;
export const time = (n: number | null, full = false) =>
  n
    ? new Intl.DateTimeFormat(
        'zh-CN',
        full
          ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
          : { hour: '2-digit', minute: '2-digit' },
      ).format(n)
    : '待观测';
export const status: Record<Account['state'], string> = {
  ready: '已连接',
  unknown: '待核验',
  offline: '连接异常',
  login: '待登录',
  mismatch: '身份不符',
  missing: '缺少执行器',
  desktop: '桌面端可用',
  local: '执行器已连接',
};
export function Mark({ provider }: { provider: Provider }) {
  const Glyph = {
    codex: Command,
    claude: Feather,
    gemini: Sparkles,
    deepseek: Orbit,
    gateway: Server,
  }[provider];
  return (
    <span className={'mark ' + provider}>
      <Glyph size={21} strokeWidth={1.8} />
    </span>
  );
}
export function State({ state }: { state: TaskState }) {
  return (
    <span className={'tag state-' + state}>
      <i />
      {stateLabels[state]}
    </span>
  );
}
export function AccountBadge({ a }: { a: Account }) {
  return (
    <span className={'tag account-' + (a.cooling ? 'cooling' : a.state)}>
      <i />
      {accountStatus(a)}
    </span>
  );
}
export const accountStatus = (a: Account) => (a.cooling ? '额度冷却中' : status[a.state]);
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    return () => {
      d?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭对话框" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}
