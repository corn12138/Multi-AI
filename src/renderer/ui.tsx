import { workbench } from './bridge';
import { useEffect, useRef, type ReactNode } from 'react';
import { X, Command, Sparkles, Feather, Orbit, Server } from 'lucide-react';
import type { Account, Conversation, Project, Provider, TaskState } from '../shared/types';
import { L, when } from './i18n';
import { coreText } from './coreText';
export const call = workbench.call;
/** `key` names the action: while one with the same key is running, repeated clicks are ignored. */
export type Guard = (work: () => Promise<unknown>, key?: string) => void;
export type Say = (text: string, options?: { action?: () => void; label?: string; error?: boolean }) => void;
export const time = (n: number | null, full = false) => (n ? when(n, full) : L('待观测', 'Not observed'));

export const status = (): Record<Account['state'], string> => ({
  ready: L('已连接', 'Connected'),
  unknown: L('待核验', 'Awaiting verification'),
  offline: L('连接异常', 'Connection problem'),
  login: L('待登录', 'Sign-in needed'),
  mismatch: L('身份不符', 'Identity mismatch'),
  missing: L('缺少执行器', 'Executor missing'),
  desktop: L('桌面端可用', 'Desktop app available'),
  local: L('执行器已连接', 'Executor connected'),
});
export const stateLabel = (s: TaskState) =>
  ({
    draft: L('待开始', 'Not started'),
    running: L('进行中', 'Working'),
    waiting: L('等待额度', 'Waiting for quota'),
    attention: L('需要你核对', 'Needs your check'),
    paused: L('已暂停', 'Paused'),
    review: L('待验收', 'Ready for review'),
    done: L('已完成', 'Done'),
    desktop: L('等待桌面端', 'Waiting for desktop'),
  })[s];

/* Provider marks are two-letter tiles, not provider logos (Engineering handoff §8). */
export const PROV: Record<Provider | 'local', { mark: string; color: string; name: () => string }> = {
  codex: { mark: 'CX', color: '#41505f', name: () => 'Codex' },
  claude: { mark: 'CL', color: '#9a4f32', name: () => 'Claude Code' },
  gemini: { mark: 'GM', color: '#2c5ba8', name: () => 'Gemini CLI' },
  deepseek: { mark: 'DS', color: '#4a4fa8', name: () => 'DeepSeek Harness' },
  gateway: { mark: 'API', color: '#5b6b45', name: () => L('模型 API', 'Model API') },
  local: { mark: 'MA', color: '#245d47', name: () => 'Multi-AI' },
};
export const sourceName = (c: Conversation) => PROV[c.source].name();
export function PM({
  p,
  size,
  label,
}: {
  p: Provider | 'local';
  size?: 'lg' | 'sm';
  label?: string;
}) {
  const v = PROV[p];
  return (
    <span
      className={'pm' + (size === 'lg' ? ' lg' : '')}
      style={{ background: v.color, ...(v.mark.length > 2 ? { fontSize: size === 'lg' ? 8.5 : 7 } : {}) }}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {v.mark}
    </span>
  );
}
export type Tone = 'ok' | 'done' | 'wait' | 'att' | 'fail' | 'run' | 'info';
const GLYPH: Record<Tone, string> = { ok: '✓', done: '✓', wait: '', att: '!', fail: '✕', run: '', info: 'i' };
/** Status always carries a shape and text, never colour alone. */
export function Chip({
  tone,
  children,
  bare,
  glyph,
  label,
  style,
}: {
  tone: Tone;
  children?: ReactNode;
  bare?: boolean;
  glyph?: string;
  label?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span
      className={'chip c-' + tone}
      style={bare ? { padding: 0, background: 'transparent', ...style } : style}
      aria-label={label}
      title={label}
    >
      <span className="glyph">{glyph ?? GLYPH[tone]}</span>
      {children}
    </span>
  );
}
const TILES = ['#245d47', '#7a5a2c', '#6b7a70', '#4a4fa8', '#9a4f32', '#41505f', '#2c5ba8'];
export function projectTile(p: Project) {
  let h = 0;
  for (const ch of p.path) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const words = p.name.replace(/[-_]/g, ' ').split(/\s+/).filter(Boolean);
  const initials =
    words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2);
  return { color: TILES[h % TILES.length], initials: initials.toUpperCase() };
}
/** Last two path segments, used to tell same-name projects apart ("Archive/atlas-notes"). */
export const pathHint = (path: string) => path.split(/[\\/]+/).filter(Boolean).slice(-2).join('/');

export function Mark({ provider }: { provider: Provider }) {
  const Glyph = { codex: Command, claude: Feather, gemini: Sparkles, deepseek: Orbit, gateway: Server }[
    provider
  ];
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
      {stateLabel(state)}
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
export const accountStatus = (a: Account) => (a.cooling ? L('额度冷却中', 'Out of quota') : status()[a.state]);
export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    const opener = document.activeElement as HTMLElement | null;
    if (d && !d.open) d.showModal();
    return () => {
      d?.close();
      // Focus returns to the control that opened the dialog.
      if (opener?.isConnected) opener.focus();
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
        <button type="button" className="icon-button" aria-label={L('关闭对话框', 'Close dialog')} onClick={close}>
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
/** The design's dialog: title, body, Cancel then primary at right; Esc cancels; focus returns to the opener. */
export function Dialog({
  title,
  children,
  actions,
  close,
  alert,
  wide,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  close: () => void;
  alert?: boolean;
  wide?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('.dlgf button[data-default], .dlgf button');
    first?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <div
      className="scrim"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
        if (e.key === 'Tab' && box.current) trapTab(e, box.current);
      }}
    >
      <div
        ref={box}
        className={'dlg' + (wide ? ' wide' : '')}
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby="dlg-title"
      >
        <div className="dlgh">
          <h2 id="dlg-title">{title}</h2>
        </div>
        <div className="dlgb">{children}</div>
        <div className="dlgf">{actions}</div>
      </div>
    </div>
  );
}
/** Keeps Tab and Shift+Tab inside a modal surface. */
export function trapTab(e: React.KeyboardEvent, box: HTMLElement) {
  const items = [
    ...box.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])'),
  ].filter((x) => !(x as HTMLButtonElement).disabled && x.offsetParent !== null);
  if (!items.length) return;
  const first = items[0],
    last = items[items.length - 1],
    act = document.activeElement;
  if (e.shiftKey && (act === first || !box.contains(act))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (act === last || !box.contains(act))) {
    e.preventDefault();
    first.focus();
  }
}
/** The error as the core wrote it. Classify errors on this; errorText changes with the language. */
export const rawError = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
export const errorText = (e: unknown) => coreText(rawError(e));
