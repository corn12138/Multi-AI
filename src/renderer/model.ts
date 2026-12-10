import type { Account, Bucket, Conversation, Project, RouteSkip } from '../shared/types';
import { L, clock, money, when, windowName } from './i18n';

export function skipReason(s: RouteSkip) {
  if (s.code === 'metered') return L('本项目尚未开启计费 API', "metered API isn't opted in for this project");
  if (s.code === 'cooling')
    return s.until
      ? L('额度用尽，' + clock(s.until) + ' 恢复', 'out of quota until ' + clock(s.until))
      : L('额度用尽', 'out of quota');
  const state = s.code.replace(/^state:/, '');
  return (
    {
      unknown: L('尚未核验', "isn't verified"),
      login: L('需要登录', 'needs sign-in'),
      mismatch: L('登录身份不符', 'signed in as another identity'),
      missing: L('缺少执行器', 'executor missing'),
      offline: L('连接异常', "can't be reached"),
    }[state] ?? (s.detail || L('暂不可用', 'unavailable'))
  );
}

export interface Responder {
  accountId: string | null;
  name: string;
  /** Short reason, shown under "Next reply" and in the composer line. */
  why: string;
  /** One or two sentences for the Next reply disclosure. */
  short: string;
  working: boolean;
  /** The account is next but the task waits for the user (verify it, or choose another). */
  waiting: boolean;
  skipped: RouteSkip[];
}
/**
 * The one answer to "who answers next". The composer line and placeholder, the inspector's
 * Working now / Next reply, and the order list all read it, so they can't disagree.
 */
export function responder(project: Project, chat: Conversation | null, accounts: Account[], working?: string): Responder {
  const p = project.preview;
  const skipped = (p.mode !== 'empty' && p.skipped) || [];
  const named = p.mode === 'auto' || p.mode === 'verify' || p.mode === 'desktop' ? p : null;
  const acc = named ? accounts.find((a) => a.id === named.accountId) : undefined;
  const name = named?.account || L('暂无可用账号', 'No account available');
  const state = chat?.state;
  if (state === 'running') {
    const who = working || name;
    return {
      accountId: named?.accountId ?? null,
      name: who,
      why: L('继续当前任务，然后回复你', 'continues the task, then answers you'),
      short: L(who + ' 正在处理这个任务，也会回复你的下一条消息。', who + ' is working on this task and answers next.'),
      working: true,
      waiting: false,
      skipped,
    };
  }
  if (state === 'waiting')
    return {
      accountId: null,
      name: working || name,
      why: chat?.wake
        ? L(clock(chat.wake) + ' 复核额度后继续', 'resumes after quota is checked at ' + clock(chat.wake))
        : L('等待额度恢复', 'waiting for quota'),
      short: chat?.reason || L('任务正在等待额度恢复。', 'The task is waiting for quota.'),
      working: false,
      waiting: true,
      skipped,
    };
  if (state === 'paused')
    return {
      accountId: named?.accountId ?? null,
      name,
      why: L('在你恢复任务后', 'when you resume the task'),
      short: L('任务已暂停，恢复后由 ' + name + ' 继续。', 'The task is paused. ' + name + ' continues when you resume it.'),
      working: false,
      waiting: false,
      skipped,
    };
  if (!named) {
    const reason = skipped.map((s) => s.account + ' ' + skipReason(s)).join(' · ');
    return {
      accountId: null,
      name,
      why:
        p.mode === 'empty'
          ? L('本项目还没有接手顺序', "This project has no handoff order")
          : L('顺序中的账号暂时都不可用', "No account in this project's order is available"),
      short:
        p.mode === 'empty'
          ? L('在项目设置里添加账号后才能发送。', 'Add an account in Project settings to send.')
          : L('顺序中的账号暂时都不能回复。', "No account in this project's order can answer right now. ") +
            reason +
            (p.mode === 'waiting' && p.wake ? L('，' + clock(p.wake) + ' 复核。', '. Checks again at ' + clock(p.wake) + '.') : ''),
      working: false,
      waiting: false,
      skipped,
    };
  }
  const first = !named.position;
  const reading = acc ? primary(acc) : null;
  // Name the window when it is a plain duration, as the design does ("6% of its 5-hour window left").
  const span = reading && /^(\d+) (天|小时)$/.exec(reading.label);
  const left =
    reading && reading.unit === '%' && reading.remaining !== null
      ? span
        ? L(reading.label + '窗口剩余 ' + reading.remaining + '%', reading.remaining + '% of its ' + span[1] + '-' + (span[2] === '天' ? 'day' : 'hour') + ' window left')
        : L('剩余 ' + reading.remaining + '%', reading.remaining + '% left')
      : '';
  let why = first
    ? L('本项目顺序第一', "first in this project's order")
    : L('本项目顺序中的下一个', "next in this project's order");
  if (left) why += ' · ' + left;
  if (skipped.length) why = skipped.map((s) => s.account + ' ' + skipReason(s)).join(' · ');
  if (named.mode === 'verify')
    return {
      accountId: named.accountId,
      name,
      why: L('发送前先核验账号', 'after you verify it'),
      short: L(name + ' 排在下一个，但还没有核验。可以在账号里核验，或交给下一个账号。', name + " is next in this project's order but isn't verified yet."),
      working: false,
      waiting: true,
      skipped,
    };
  const short = skipped.length
    ? skipped.map((s) => s.account + ' ' + skipReason(s)).join(L('；', '. ')) +
      L('。' + name + ' 是顺序中下一个可用账号。', '. ' + name + ' is next in this project.')
    : named.mode === 'desktop'
    ? L(name + ' 需要你在桌面端手动发送。', name + ' answers through the desktop app; you send the brief yourself.')
    : first
    ? L(name + ' 排在本项目第一' + (left ? '，' + left : '') + '。', name + ' is first in this project' + (left ? ' and has ' + left : '') + '.')
    : L(name + ' 是本项目顺序中的下一个。', name + " is next in this project's order.");
  return { accountId: named.accountId, name, why, short, working: false, waiting: false, skipped };
}

/** The reading that decides handoffs: the lowest blocking percentage, else the first reading. */
export function primary(a: Account): Bucket | null {
  const pct = a.buckets.filter((b) => b.unit === '%' && b.remaining !== null);
  const blocking = pct.filter((b) => b.blocksAccount !== false);
  const pool = blocking.length ? blocking : pct;
  if (pool.length) return pool.reduce((m, b) => ((b.remaining ?? 100) < (m.remaining ?? 100) ? b : m));
  return a.buckets[0] ?? null;
}
/** Value, unit and label for one reading; percentages always say remaining, balances keep currency. */
export function reading(b: Bucket) {
  const name = windowName(b.label);
  if (b.remaining === null) return { value: '—', unit: '', label: name };
  if (b.unit === 'CNY' || b.unit === 'USD')
    return { value: money(b.remaining, b.unit), unit: '', label: L(name + ' · 余额', name + ' · balance') };
  if (b.unit === '次') return { value: String(b.remaining), unit: L('次', 'requests'), label: L(name + ' · 剩余', name + ' · remaining') };
  return { value: b.remaining + '%', unit: L('剩余', 'remaining'), label: name };
}
export const resetText = (b: Bucket) =>
  b.reset ? L(when(b.reset, true) + ' 重置', 'resets ' + when(b.reset, true)) : '';
export function checkLine(a: Account) {
  if (!a.checked) return '';
  const t = when(a.checked, true);
  return {
    new: L('核对 ' + t + ' · 有新读数', 'Checked ' + t + ' · new reading'),
    failed: L('核对 ' + t + ' · 失败，保留原读数', 'Checked ' + t + ' · failed, reading kept'),
    offline: L('核对 ' + t + ' · 离线，保留原读数', 'Checked ' + t + ' · offline, reading kept'),
    same: L('核对 ' + t + ' · 没有更新的样本', 'Checked ' + t + ' · no newer sample'),
    '': L('核对 ' + t, 'Checked ' + t),
  }[a.checkResult || ''];
}
export const draftKey = (chatId: string) => 'chat-draft-' + chatId;
export function hasDraft(chatId: string) {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(chatId)) || 'null');
    return !!(d && (d.text?.trim() || d.attachmentIds?.length));
  } catch {
    return false;
  }
}
