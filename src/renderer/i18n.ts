import { useSyncExternalStore } from 'react';

export type Lang = 'zh' | 'en';
const KEY = 'multi-ai.lang';
const listeners = new Set<() => void>();

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {}
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
let current: Lang = initial();
document.documentElement.lang = current === 'zh' ? 'zh-CN' : 'en';

export const lang = () => current;
export function setLang(next: Lang) {
  if (next === current) return;
  current = next;
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en';
  try {
    localStorage.setItem(KEY, next);
  } catch {}
  for (const l of listeners) l();
}
/** Re-renders the caller when the language changes. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
/** Picks the copy for the current language. Both strings live at the call site so they stay in step. */
export const L = (zh: string, en: string) => (current === 'zh' ? zh : en);

/** Quota window names arrive from the core in Chinese; English shows them translated. */
const windowWords: [RegExp, string][] = [
  [/(\d+) 天/g, '$1 days'],
  [/(\d+) 小时/g, '$1 hours'],
  [/(\d+) 分钟/g, '$1 min'],
  [/主窗口/g, 'Primary window'],
  [/次窗口/g, 'Secondary window'],
  [/OAuth 应用/g, 'OAuth apps'],
  [/ 模型/g, ' models'],
  [/Harness 总余额/g, 'Harness total'],
  [/开放平台余额/g, 'Platform'],
  [/其中赠金/g, 'Bonus credit'],
];
export const windowName = (label: string) =>
  current === 'zh' ? label : windowWords.reduce((s, [re, en]) => s.replace(re, en), label);

const locale = () => (current === 'zh' ? 'zh-CN' : 'en-US');
export const clock = (n: number) =>
  new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' }).format(n);
/** Today shows the time; earlier days show the date, as in the sidebar rows. */
export function when(n: number | null | undefined, withTime = false) {
  if (!n) return '—';
  const d = new Date(n),
    today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (sameDay) return clock(n);
  if (d.toDateString() === y.toDateString())
    return L('昨天', 'Yesterday') + (withTime ? ' ' + clock(n) : '');
  const date = new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' }).format(n);
  return withTime ? date + ' ' + clock(n) : date;
}
export const money = (value: number, currency: string) =>
  new Intl.NumberFormat(locale(), { style: 'currency', currency }).format(value);
export const plural = (n: number, zhUnit: string, one: string, many: string) =>
  current === 'zh' ? n + ' ' + zhUnit : n + ' ' + (n === 1 ? one : many);
