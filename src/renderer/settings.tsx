import { useRef, useState } from 'react';
import type { Account, Project } from '../shared/types';
import { L, lang, setLang, type Lang } from './i18n';
import { call, PM, PROV, status, type Guard } from './ui';
import { primary, reading } from './model';

export type Theme = 'light' | 'dark' | 'system';

/**
 * Moves one account in a handoff order. Metered API accounts always run after every
 * subscription account, so a move never puts one in front of a subscription account.
 */
export function moveInRoute(route: string[], from: number, to: number, metered: (id: string) => boolean): string[] {
  if (to < 0 || to >= route.length || from === to) return route;
  const next = [...route];
  const [id] = next.splice(from, 1);
  next.splice(to, 0, id);
  const firstPaid = next.findIndex(metered);
  if (firstPaid >= 0 && next.slice(firstPaid).some((x) => !metered(x))) return route;
  return next;
}

export function SettingsView({
  project,
  accounts,
  guard,
  theme,
  setTheme,
  reduce,
  setReduce,
  addAccount,
}: {
  project: Project;
  accounts: Account[];
  guard: Guard;
  theme: Theme;
  setTheme: (t: Theme) => void;
  reduce: boolean;
  setReduce: (v: boolean) => void;
  addAccount: () => void;
}) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const route = project.route.filter((id) => byId.has(id));
  const metered = (id: string) => byId.get(id)?.connection === 'api';
  const [announce, setAnnounce] = useState('');
  const [drag, setDrag] = useState<number | null>(null);
  const [opt, setOpt] = useState<{ id: string; ok: boolean } | null>(null);
  const [replace, setReplace] = useState<string | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);
  const save = (next: string[], say?: string) => {
    if (next === route) return;
    guard(() => call({ type: 'project.route', projectId: project.id, route: next }));
    if (say) setAnnounce(say);
  };
  const move = (from: number, to: number, focus = false) => {
    const next = moveInRoute(route, from, to, metered);
    if (next === route) {
      if (metered(route[from]) || metered(route[to] ?? ''))
        setAnnounce(L('计费 API 账号总是排在最后。', 'Metered API accounts always run last.'));
      return;
    }
    const a = byId.get(route[from])!;
    save(next, L(a.label + ' 移到第 ' + (to + 1) + ' 位，共 ' + next.length + ' 位。', a.label + ' moved to position ' + (to + 1) + ' of ' + next.length + '.'));
    // Keep the keyboard on the row that moved.
    if (focus) requestAnimationFrame(() => rows.current?.querySelectorAll<HTMLElement>('.dragrow > button')[to]?.focus());
  };
  const sub = (a: Account) => {
    const r = primary(a);
    return (
      PROV[a.provider].name() +
      ' · ' +
      (a.connection === 'api' ? L('计费 API', 'metered API') : a.state === 'ready' || a.state === 'local' ? status()[a.state] : status()[a.state].toLowerCase()) +
      (r && a.connection === 'native' && r.unit === '%' ? '' : '')
    );
  };
  const readingText = (a: Account) => {
    const r = primary(a);
    if (!r) return L('暂无读数', 'No reading yet');
    const x = reading(r);
    return x.value + (x.unit ? ' ' + x.unit : '') + ' · ' + x.label;
  };
  const inRoute = new Set(route);
  const others = accounts.filter((a) => !inRoute.has(a.id));
  const nativeOf = (a: Account) => route.find((id) => byId.get(id)?.provider === a.provider && byId.get(id)?.connection === 'native');

  return (
    <>
      <div className="vh">
        <h1>
          {L('项目设置 · ', 'Project settings · ')}
          {project.name}
        </h1>
      </div>
      <div className="scroll">
        <div className="panel" style={{ maxWidth: 760 }}>
          <h2 style={{ marginTop: 4 }}>{L('接手顺序', 'Handoff order')}</h2>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            {L(
              '当前账号的额度确认用尽后，任务会交给下一个账号。临时拥堵会等待并重试。每家服务一个账号。拖动一行，或聚焦后按 Alt+↑ / Alt+↓。',
              "When the working account's quota is confirmed exhausted, the task moves to the next account. Temporary congestion waits and retries instead. One account per provider. Drag a row, or focus it and press Alt+↑ / Alt+↓.",
            )}
          </p>
          <div role="list" aria-label={L('接手顺序', 'Handoff order')} ref={rows}>
            {route.map((id, i) => {
              const a = byId.get(id)!;
              return (
                <div
                  key={id}
                  className={'dragrow' + (drag === i ? ' grab' : '')}
                  role="listitem"
                  draggable
                  onDragStart={(e) => {
                    setDrag(i);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(e) => {
                    if (drag === null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag !== null) move(drag, i);
                    setDrag(null);
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <span className="grip" aria-hidden="true">
                    <svg width="10" height="14" viewBox="0 0 10 14">
                      {[3, 7, 11].map((y) => (
                        <g key={y}>
                          <circle cx="3" cy={y} r="1.2" fill="currentColor" />
                          <circle cx="7" cy={y} r="1.2" fill="currentColor" />
                        </g>
                      ))}
                    </svg>
                  </span>
                  <span className="num" style={{ fontWeight: 700, textAlign: 'center' }}>
                    {i + 1}
                  </span>
                  <PM p={a.provider} size="lg" />
                  <button
                    style={{ minWidth: 0 }}
                    onKeyDown={(e) => {
                      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                        e.preventDefault();
                        move(i, i + (e.key === 'ArrowUp' ? -1 : 1), true);
                      }
                    }}
                    aria-label={L(
                      a.label + '，第 ' + (i + 1) + ' 位，共 ' + route.length + ' 位。按 Alt 加方向键移动。',
                      a.label + ', position ' + (i + 1) + ' of ' + route.length + '. Alt plus arrow keys to move.',
                    )}
                  >
                    <b style={{ display: 'block' }}>{a.label}</b>
                    <span className="hint">{sub(a)}</span>
                  </button>
                  <span className="rd" style={{ textAlign: 'left', minWidth: 0 }} title={readingText(a)}>
                    <span style={{ fontSize: 13, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{readingText(a)}</span>
                  </span>
                  <span style={{ display: 'flex', gap: 2, justifyContent: 'flex-end' }}>
                    <button className="ib" aria-label={L('上移 ' + a.label, 'Move ' + a.label + ' up')} onClick={() => move(i, i - 1)} disabled={i === 0}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path d="M6 10V2M2.5 5.5L6 2l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    </button>
                    <button className="ib" aria-label={L('下移 ' + a.label, 'Move ' + a.label + ' down')} onClick={() => move(i, i + 1)} disabled={i === route.length - 1}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path d="M6 2v8M2.5 6.5L6 10l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    </button>
                    <button
                      className="ib"
                      aria-label={L('从顺序中移除 ' + a.label, 'Remove ' + a.label + ' from the order')}
                      onClick={() => save(route.filter((x) => x !== id), L(a.label + ' 已移出顺序。', a.label + ' removed from the order.'))}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    </button>
                  </span>
                </div>
              );
            })}
            {!route.length && (
              <div className="inl info" style={{ margin: 0 }}>
                <span className="grow">{L('这个项目还没有接手顺序。从下面添加账号。', 'This project has no handoff order yet. Add an account below.')}</span>
              </div>
            )}
          </div>
          <div className="sr" role="status">
            {announce}
          </div>

          <h2>{L('其他账号', 'Other accounts')}</h2>
          {!others.length && (
            <p className="hint" style={{ margin: '0 0 8px' }}>
              {L('所有账号都已在顺序中。', 'Every account is already in the order.')}{' '}
              <button className="btn btn-g sm" onClick={addAccount}>
                {L('添加账号', 'Add account')}
              </button>
            </p>
          )}
          {others.map((a) => {
            const paid = a.connection === 'api';
            const same = !paid ? nativeOf(a) : undefined;
            const desktop = a.state === 'desktop';
            const action = paid
              ? L('开启计费并加到最后…', 'Opt in…')
              : same
              ? L('替换 ' + byId.get(same)!.label, 'Replace ' + byId.get(same)!.label)
              : L('加入顺序', 'Add to order');
            return (
              <div className="card" style={{ margin: '0 0 8px' }} key={a.id}>
                <div className="cardh" style={{ borderBottom: 0 }}>
                  <PM p={a.provider} size="lg" />
                  <span className="grow">
                    {a.label}{' '}
                    <span className="hint" style={{ fontWeight: 400 }}>
                      · {sub(a)}
                    </span>
                  </span>
                  <button
                    className="btn btn-s sm"
                    aria-expanded={paid ? opt?.id === a.id : desktop && same ? replace === a.id : undefined}
                    onClick={() => {
                      if (paid) return setOpt(opt?.id === a.id ? null : { id: a.id, ok: false });
                      if (desktop && same) return setReplace(replace === a.id ? null : a.id);
                      // Subscription accounts go before any metered account.
                      const next = same ? route.map((x) => (x === same ? a.id : x)) : [...route.filter((x) => !metered(x)), a.id, ...route.filter(metered)];
                      save(next, L(a.label + ' 已加入顺序。', a.label + ' added to the order.'));
                    }}
                  >
                    {action}
                  </button>
                </div>
                {paid && opt?.id === a.id && (
                  <div className="cardb" style={{ borderTop: '1px solid var(--line)' }}>
                    <p style={{ margin: 0, lineHeight: '19px' }}>
                      <b>{L('计费：', 'Billing:')}</b>{' '}
                      {L(
                        '按 token 计费，费用记在“账号”中这把 API 密钥上。Multi-AI 会显示收到的用量，但不能限制花费。它总是排在最后。',
                        "pay per token, charged to the API key in Accounts. Multi-AI shows the usage it receives but can't cap spending. It always runs last.",
                      )}
                    </p>
                    <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input type="checkbox" checked={opt.ok} onChange={(e) => setOpt({ id: a.id, ok: e.target.checked })} />
                      {L('我知道这个项目可能产生 ' + a.label + ' 的 API 费用', 'I understand this project can incur ' + a.label + ' charges')}
                    </label>
                    <div className="actions">
                      <button
                        className={'btn btn-p sm' + (opt.ok ? '' : ' dis')}
                        aria-disabled={!opt.ok}
                        onClick={() => {
                          if (!opt.ok) return;
                          setOpt(null);
                          save([...route, a.id], L(a.label + ' 已开启并排在最后。', a.label + ' opted in and added last.'));
                        }}
                      >
                        {L('开启并加到最后', 'Opt in and add last')}
                      </button>
                    </div>
                  </div>
                )}
                {desktop && same && replace === a.id && (
                  <div className="cardb" style={{ borderTop: '1px solid var(--line)' }}>
                    <p style={{ margin: 0, fontWeight: 600 }}>{L('轮到 Claude Desktop 时', "When Claude Desktop's turn comes")}</p>
                    <ol style={{ margin: 0, paddingLeft: 20, lineHeight: '21px' }}>
                      <li>{L('Multi-AI 打开 Claude Desktop 并复制任务简报。', 'Multi-AI opens Claude Desktop and copies the task brief.')}</li>
                      <li>{L('你在 Claude Desktop 中粘贴、检查并发送。', 'You paste it, review it and send it in Claude Desktop.')}</li>
                      <li>{L('回到这里确认已发送。', 'You return here and confirm you sent it.')}</li>
                      <li>{L('粘贴 Claude 的结果，任务从这里继续。', "You paste Claude's result; the task continues from it.")}</li>
                    </ol>
                    <div className="actions">
                      <button
                        className="btn btn-p sm"
                        onClick={() => {
                          setReplace(null);
                          save(route.map((x) => (x === same ? a.id : x)), L('已用 ' + a.label + ' 替换。', 'Replaced with ' + a.label + '.'));
                        }}
                      >
                        {L('用 Claude Desktop 替换 ' + byId.get(same)!.label, 'Replace ' + byId.get(same)!.label + ' with Claude Desktop')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          <h2>{L('外观', 'Appearance')}</h2>
          <div className="tabs" role="group" aria-label={L('外观', 'Appearance')}>
            {(['light', 'dark', 'system'] as Theme[]).map((t) => (
              <button key={t} className={'tab' + (theme === t ? ' on' : '')} aria-pressed={theme === t} onClick={() => setTheme(t)}>
                {{ light: L('浅色', 'Light'), dark: L('深色', 'Dark'), system: L('跟随系统', 'System') }[t]}
              </button>
            ))}
            <button className={'tab' + (reduce ? ' on' : '')} aria-pressed={reduce} onClick={() => setReduce(!reduce)}>
              {L('减少动效', 'Reduce motion')}
            </button>
          </div>
          <h2>{L('语言', 'Language')}</h2>
          <div className="tabs" role="group" aria-label={L('语言', 'Language')}>
            {(['zh', 'en'] as Lang[]).map((l) => (
              <button
                key={l}
                className={'tab' + (lang() === l ? ' on' : '')}
                aria-pressed={lang() === l}
                onClick={() => {
                  setLang(l);
                  force((n) => n + 1);
                }}
              >
                {l === 'zh' ? '中文' : 'English'}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
