import { useState } from 'react';
import type { Account, DesktopUsageOption, Project } from '../shared/types';
import { L, when, windowName } from './i18n';
import { coreText } from './coreText';
import { call, Chip, Dialog, errorText, PM, PROV, status, type Guard, type Say, type Tone } from './ui';
import { checkLine, reading, resetText } from './model';

const LOW = 15;
function stateChip(a: Account, failed: boolean): { tone: Tone; text: string } {
  // A sign-in problem explains a failed refresh, so it names the state instead.
  if (a.connection === 'native' && ['login', 'mismatch', 'unknown'].includes(a.state))
    return { tone: a.state === 'mismatch' ? 'fail' : 'wait', text: status()[a.state] };
  if (failed || a.checkResult === 'failed') return { tone: 'fail', text: L('刷新失败', 'Refresh failed') };
  if (a.checkResult === 'offline') return { tone: 'wait', text: L('离线 · 未刷新', 'Offline · not refreshed') };
  if (a.cooling) return { tone: 'wait', text: L('额度冷却中', 'Out of quota') };
  if (a.provider === 'claude' && a.quotaSource === 'claude-desktop' && !a.desktopOrg)
    return { tone: 'att', text: L('确认所属组织', 'Confirm organization') };
  const tone: Record<Account['state'], Tone> = {
    ready: 'ok',
    local: 'ok',
    desktop: 'ok',
    unknown: 'wait',
    login: 'wait',
    mismatch: 'fail',
    missing: 'fail',
    offline: 'fail',
  };
  return { tone: tone[a.state], text: status()[a.state] };
}

export function AccountsView({
  accounts,
  projects,
  guard,
  say,
  contentWidth,
  advanced,
  add,
}: {
  accounts: Account[];
  projects: Project[];
  guard: Guard;
  say: Say;
  contentWidth: number;
  advanced: (id: string) => void;
  add: () => void;
}) {
  const wide = contentWidth >= 960;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [orgAsk, setOrgAsk] = useState<{ id: string; options: DesktopUsageOption[] } | null>(null);

  const refresh = (a: Account) => {
    // Repeated clicks join the attempt already running.
    if (busy[a.id]) return;
    setBusy((b) => ({ ...b, [a.id]: true }));
    setFailed((f) => ({ ...f, [a.id]: '' }));
    void call({ type: 'account.refresh', accountId: a.id })
      .catch((e) => setFailed((f) => ({ ...f, [a.id]: errorText(e) })))
      .finally(() => setBusy((b) => ({ ...b, [a.id]: false })));
  };
  const usedBy = (a: Account) => {
    const list = projects
      .filter((p) => p.route.includes(a.id))
      .map((p) => p.name + L('（第 ' + (p.route.indexOf(a.id) + 1) + ' 位）', ' (' + ordinal(p.route.indexOf(a.id) + 1) + ')'));
    return list.length ? list.join(', ') : L('不在任何接手顺序中', 'Not in any handoff order');
  };
  const askOrg = (a: Account) =>
    guard(async () => {
      if (orgAsk?.id === a.id) return setOrgAsk(null);
      setOrgAsk({ id: a.id, options: await call<DesktopUsageOption[]>({ type: 'account.desktopSources', accountId: a.id }) });
    });

  return (
    <>
      <div className="vh">
        <h1>{L('账号', 'Accounts')}</h1>
        <span className="hint">
          {L(accounts.length + ' 个账号 · 读数是各服务最近一次报告的', accounts.length + ' accounts · readings are what each provider last reported')}
        </span>
        <span style={{ flex: 1 }} />
        <button className="btn btn-s sm" disabled={!accounts.length} onClick={() => accounts.forEach(refresh)}>
          {L('全部刷新', 'Refresh all')}
        </button>
        <button className="btn btn-p sm" onClick={add}>
          {L('添加账号', 'Add account')}
        </button>
      </div>
      <div className="scroll">
        <div className="panel" style={{ maxWidth: 1080 }}>
          {!accounts.length && (
            <div className="inl info" style={{ margin: 0 }}>
              <span className="grow">
                {L('还没有账号。添加一个 Codex、Claude、Gemini、DeepSeek 或模型 API 账号后就能开始。', 'No accounts yet. Add a Codex, Claude, Gemini, DeepSeek or model API account to start.')}
              </span>
              <button className="btn btn-p sm" onClick={add}>
                {L('添加账号', 'Add account')}
              </button>
            </div>
          )}
          {wide && accounts.length > 0 && (
            <div
              className="accr"
              style={{ minHeight: 28, fontSize: 11, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--text-3)' }}
              aria-hidden="true"
            >
              <span />
              <span>{L('账号 · 身份', 'Account · identity')}</span>
              <span style={{ textAlign: 'right' }}>{L('读数', 'Reading')}</span>
              <span>{L('状态', 'State')}</span>
              <span>{L('观测时间', 'Observed')}</span>
              <span />
            </div>
          )}
          {accounts.map((a) => {
            const isOpen = !!open[a.id];
            const b0 = a.buckets.find((b) => b.remaining !== null) || null;
            const r0 = b0 ? reading(b0) : null;
            const low = !!(b0 && b0.unit === '%' && b0.remaining !== null && b0.remaining <= LOW);
            const fail = failed[a.id];
            const st = stateChip(a, !!fail);
            const ck = busy[a.id] ? L('正在核对…', 'Checking now…') : checkLine(a);
            const needsSignIn = ['unknown', 'login', 'mismatch'].includes(a.state) && a.connection === 'native';
            const sampled = a.quotaSource === 'claude-desktop';
            const orgBtn = a.provider === 'claude' && sampled && !a.desktopOrg;
            const expLabel = (isOpen ? L('隐藏详情：', 'Hide details for ') : L('显示详情：', 'Show details for ')) + a.label;
            const toggle = () => setOpen((o) => ({ ...o, [a.id]: !isOpen }));
            return (
              <section
                key={a.id}
                className={['acc', isOpen ? 'open' : '', fail || a.state === 'mismatch' ? 'fail' : a.checkResult === 'offline' ? 'waitrow' : '', wide ? '' : 'cmp'].join(' ')}
                aria-label={a.label}
              >
                <div className="accr">
                  <span className="pm lg a-mk" style={{ background: PROV[a.provider].color, ...(a.provider === 'gateway' ? { fontSize: 8.5 } : {}) }} aria-hidden="true">
                    {PROV[a.provider].mark}
                  </span>
                  {renaming?.id === a.id ? (
                    <span className="a-nm" style={{ display: 'flex', gap: 4 }}>
                      <label className="sr" htmlFor="arn">
                        {L('账号名称', 'Account name')}
                      </label>
                      <input
                        id="arn"
                        className="inp sm"
                        autoFocus
                        value={renaming.value}
                        onChange={(e) => setRenaming({ id: a.id, value: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing && renaming.value.trim()) {
                            guard(() => call({ type: 'account.rename', accountId: a.id, label: renaming.value.trim() }));
                            setRenaming(null);
                          }
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setRenaming(null);
                          }
                        }}
                      />
                      <button
                        className="btn btn-p sm"
                        disabled={!renaming.value.trim()}
                        onClick={() => {
                          guard(() => call({ type: 'account.rename', accountId: a.id, label: renaming.value.trim() }));
                          setRenaming(null);
                        }}
                      >
                        {L('保存', 'Save')}
                      </button>
                    </span>
                  ) : (
                    <span className="a-nm" style={{ minWidth: 0 }}>
                      <button className="namebtn" aria-expanded={isOpen} aria-label={expLabel} onClick={toggle}>
                        <span className="nm" style={{ display: 'block' }}>
                          {a.label}
                        </span>
                      </button>
                      <span className="hint">{PROV[a.provider].name()}</span>
                    </span>
                  )}
                  <span className="id a-id" title={a.identity}>
                    {a.provider === 'claude' && sampled
                      ? a.desktopOrg
                        ? L('组织：' + orgName(a.desktopOrg), 'Organization: ' + orgName(a.desktopOrg))
                        : L('组织未确认', 'Organization not confirmed')
                      : a.identity
                      ? a.identity + (a.state === 'unknown' ? L(' · 尚未核验', ' · not verified yet') : '')
                      : a.connection === 'api'
                      ? a.baseUrl || L('API 密钥', 'API key')
                      : L('尚未核验', 'Not verified yet')}
                  </span>
                  <span className={'rd a-rd' + (low ? ' low' : '')}>
                    {r0 ? (
                      <>
                        <b>{r0.value}</b> <span style={{ fontSize: 12 }}>{r0.unit}</span>
                        <small>{r0.label}</small>
                      </>
                    ) : (
                      <span style={{ color: 'var(--text-3)' }}>{L('暂无读数', 'No reading yet')}</span>
                    )}
                  </span>
                  <span className="a-mt">
                    <span>
                      {orgBtn ? (
                        <button className={'chip chipbtn c-' + st.tone} aria-expanded={orgAsk?.id === a.id} onClick={() => askOrg(a)}>
                          <span className="glyph">!</span>
                          {st.text}
                        </button>
                      ) : (
                        <Chip tone={st.tone}>{st.text}</Chip>
                      )}
                    </span>
                    <span className="obs" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: 32 }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                        {busy[a.id] && <Chip tone="run" bare style={{ height: 14 }} />}
                        {sampled ? L('采样于', 'Sampled') : r0 ? L('观测于', 'Observed') : L('暂无读数', 'No reading')}{' '}
                        <span style={{ color: 'var(--text-2)', fontWeight: 500 }} className="num">
                          {a.observed ? when(a.observed, true) : ''}
                        </span>
                      </span>
                      <span aria-live="polite" style={{ display: 'contents' }}>
                        {ck && <span className="num ckl">{ck}</span>}
                      </span>
                    </span>
                    <span className="a-acts" style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                      <button className="btn btn-g sm" style={{ height: 30 }} aria-label={L('刷新 ', 'Refresh ') + a.label} onClick={() => refresh(a)}>
                        {L('刷新', 'Refresh')}
                      </button>
                      <button className="btn btn-g sm" style={{ height: 30 }} aria-label={expLabel} aria-expanded={isOpen} onClick={toggle}>
                        {L('详情', 'Details')}
                      </button>
                    </span>
                  </span>
                </div>
                {needsSignIn && (
                  <div className={'inl ' + (a.state === 'mismatch' ? 'fail' : 'wait')} role={a.state === 'mismatch' ? 'alert' : undefined}>
                    <span className="grow">
                      {a.state === 'mismatch' ? (
                        <>
                          <b>{L('这次登录返回了另一个身份。', 'This sign-in returned another identity.')}</b>{' '}
                          {a.detail ||
                            L(
                              a.label + ' 没有被修改，其他账号不受影响。请重新登录并选择这个账号要用的身份。',
                              a.label + " wasn't changed and other accounts are unaffected. Sign in again and choose the identity for " + a.label + '.',
                            )}
                        </>
                      ) : (
                        <>
                          <b>{L(a.label + ' 尚未核验。', a.label + " isn't verified yet.")}</b>{' '}
                          {L(
                            '登录 ' + a.label + ' 要使用的账号。Multi-AI 使用独立的配置目录（' + (a.profile || a.id) + '），其他账号保持登录。',
                            'Sign in with the account you want ' + a.label + ' to use. Multi-AI uses a separate profile (' + (a.profile || a.id) + ') so other accounts stay signed in.',
                          )}
                        </>
                      )}
                    </span>
                    <button className="btn btn-p sm" onClick={() => guard(() => call({ type: 'account.login', accountId: a.id }))}>
                      {a.state === 'mismatch' ? L('重新登录 ' + a.label, 'Sign in to ' + a.label + ' again') : L('登录 ' + a.label, 'Sign in to ' + a.label)}
                    </button>
                  </div>
                )}
                {orgAsk?.id === a.id && (
                  <div className="inl info">
                    <span className="grow">{L('这份样本属于哪个组织？', 'Which organization owns this sample?')}</span>
                    {orgAsk.options.map((o) => (
                      <button
                        key={o.key}
                        className="btn btn-s sm"
                        onClick={() => {
                          setOrgAsk(null);
                          guard(() => call({ type: 'account.desktopSource', accountId: a.id, key: o.key }));
                        }}
                      >
                        {o.owner || L('个人', 'Personal')} · {when(o.observed)}
                      </button>
                    ))}
                    {!orgAsk.options.length && <span className="hint">{L('没有找到 Claude Desktop 的样本。', 'No Claude Desktop samples found.')}</span>}
                  </div>
                )}
                {a.checkResult === 'offline' && !fail && (
                  <div className="inl wait" role="status">
                    <span className="grow">
                      <b>{navigator.onLine ? L('已恢复联网。', 'Back online.') : L('离线时无法刷新。', 'Refresh unavailable while offline.')}</b>{' '}
                      {L('上次尝试 · ' + (a.checked ? when(a.checked, true) : ''), 'Last attempt · ' + (a.checked ? when(a.checked, true) : '') + '.')}
                      {r0 && a.observed && L(' ' + r0.value + ' 是上次成功的读数，来自 ' + when(a.observed, true) + '。', ' The ' + r0.value + ' reading is the last successful one, from ' + when(a.observed, true) + '.')}
                    </span>
                    {navigator.onLine && (
                      <button className="btn btn-s sm" onClick={() => refresh(a)}>
                        {L('重试', 'Retry')}
                      </button>
                    )}
                  </div>
                )}
                {!needsSignIn && (fail || (a.checkResult === 'failed' && !busy[a.id])) && (
                  <div className="inl fail" role="alert">
                    <span className="grow">
                      <b>{L('没能刷新。', "Couldn't refresh.")}</b> {fail || a.checkDetail || L('服务没有及时回应。', "The provider didn't answer in time.")}{' '}
                      {a.observed && L('仍显示 ' + when(a.observed, true) + ' 的读数。', 'The last reading from ' + when(a.observed, true) + ' is still shown.')}
                    </span>
                    <button className="btn btn-s sm" onClick={() => refresh(a)}>
                      {L('重试', 'Retry')}
                    </button>
                  </div>
                )}
                {isOpen && (
                  <div className="accx">
                    <div className="qw">
                      <b style={{ fontSize: 12, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '.04em' }}>{L('额度窗口', 'Quota windows')}</b>
                      {a.buckets.map((b, i) => {
                        const r = reading(b);
                        const pct = b.unit === '%' && b.remaining !== null ? b.remaining : null;
                        return (
                          <div className="qrow" key={i}>
                            <span>{windowName(b.label)}</span>
                            <span className="num" style={{ textAlign: 'right', fontWeight: 600 }}>
                              {r.value} {r.unit}
                            </span>
                            <span className="hint num" style={{ textAlign: 'right' }}>
                              {resetText(b)}
                            </span>
                            {pct !== null && (
                              <div className={'qbar' + (pct <= LOW ? ' low' : '')} role="img" aria-label={r.value + ' ' + r.unit}>
                                <i style={{ width: pct + '%' }} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {!a.buckets.length && (
                        <span className="hint">{L('暂无读数。首次登录核验后 Multi-AI 会读取额度。', 'No reading yet. Multi-AI reads quota after the first verified sign-in.')}</span>
                      )}
                      {a.provider === 'claude' && a.desktopOrg && (
                        <button className="btn btn-s sm" style={{ alignSelf: 'flex-start' }} onClick={() => guard(() => call({ type: 'account.openDesktop', accountId: a.id }))}>
                          {L('在 Claude Desktop 中查看来源', 'View source in Claude Desktop')}
                        </button>
                      )}
                    </div>
                    <dl className="kv" style={{ gridTemplateColumns: '110px minmax(0,1fr)' }}>
                      <dt>{L('来源', 'Source')}</dt>
                      <dd>{sourceText(a)}</dd>
                      <dt>{L('登录', 'Sign-in')}</dt>
                      <dd>
                        {a.connection === 'api'
                          ? a.hasKey
                            ? L('API 密钥已保存在系统钥匙串', 'API key stored in the system keychain')
                            : L('没有 API 密钥', 'No API key')
                          : a.provider === 'claude' && a.state === 'desktop'
                          ? L('Claude Desktop 应用', 'Claude Desktop app')
                          : L('独立配置目录：', 'Separate profile: ') + (a.profile || a.id)}
                      </dd>
                      <dt>{L('执行器', 'Executor')}</dt>
                      <dd>
                        {a.state === 'desktop'
                          ? L('手动：你在 Claude Desktop 中发送', 'Manual: you send in Claude Desktop')
                          : a.connection === 'api'
                          ? (a.model || L('模型 API', 'Model API')) + (a.wireProtocol ? ' · ' + a.wireProtocol : '')
                          : a.executable || PROV[a.provider].name()}
                      </dd>
                      <dt>{L('使用于', 'Used by')}</dt>
                      <dd>{usedBy(a)}</dd>
                    </dl>
                    {a.connection === 'api' && (
                      <div style={{ gridColumn: '1/-1', borderTop: '1px solid var(--line)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <b>{L(a.label + '（计费）', a.label + ' (metered)')}</b>
                        <span className="hint">
                          {L(
                            '按 token 计费，费用记在这把密钥上。项目必须主动开启，并且它总是排在接手顺序最后。',
                            'Billed per token to this key. Projects must opt in, and it always runs last in a handoff order.',
                          )}
                        </span>
                      </div>
                    )}
                    <div style={{ gridColumn: '1/-1', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button className="btn btn-s sm" onClick={() => setRenaming({ id: a.id, value: a.label })}>
                        {L('重命名', 'Rename')}
                      </button>
                      <button className="btn btn-s sm" onClick={() => advanced(a.id)}>
                        {a.connection === 'api' ? L('密钥与模型…', 'Key and model…') : L('高级设置…', 'Advanced settings…')}
                      </button>
                      <button className="btn btn-g sm" onClick={() => setRemoving(a)}>
                        {L('移除账号…', 'Remove account…')}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
          <p className="hint" style={{ marginTop: 14, maxWidth: 640 }}>
            {L(
              '每行显示决定接手的读数。百分比总是写明剩余或已用；余额保留币种。刷新时保留上一个有效读数，直到新读数到达。',
              'Rows show the reading that decides handoffs. Percentages always say remaining or used; balances keep their currency. A refresh keeps the last valid reading until a new one arrives.',
            )}
          </p>
        </div>
      </div>
      {removing && (
        <Dialog
          alert
          title={L('移除 ' + removing.label + '？', 'Remove ' + removing.label + '?')}
          close={() => setRemoving(null)}
          actions={
            <>
              <button className="btn btn-s" data-default onClick={() => setRemoving(null)}>
                {L('取消', 'Cancel')}
              </button>
              <button
                className="btn btn-d"
                onClick={() => {
                  const id = removing.id;
                  setRemoving(null);
                  guard(async () => {
                    const warning = await call<string>({ type: 'account.remove', accountId: id });
                    if (warning) say(coreText(warning), { error: true });
                  });
                }}
              >
                {L('移除账号', 'Remove account')}
              </button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            {L(
              '它会离开所有项目的接手顺序。服务那边的登录和历史不受影响；之后可以再添加回来。',
              'It leaves every project’s handoff order. The sign-in and history on the provider’s side are not changed, and you can add it again later.',
            )}
          </p>
          <p className="hint" style={{ margin: 0 }}>
            {L('当前使用于：', 'Currently used by: ')}
            {usedBy(removing)}
          </p>
        </Dialog>
      )}
    </>
  );
}
/** Claude Desktop names an organization by a long id; its first 8 characters tell them apart. */
const orgName = (org: string) => (/^[0-9a-f-]{20,}$/i.test(org) ? org.slice(0, 8) : org);
const ordinal = (n: number) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
function sourceText(a: Account) {
  if (a.quotaSource === 'claude-desktop') return L('Claude Desktop 用量样本（过去）', 'Claude Desktop usage sample (past)');
  if (a.quotaSource === 'claude-code') return L('Claude Code 用量', 'Claude Code usage');
  if (a.quotaSource === 'harness') return L('本地 Harness', 'Local Harness');
  if (a.connection === 'api') return L('服务返回的用量', 'Usage the provider returns');
  return { codex: L('Codex 用量报告', 'Codex usage report'), gemini: L('Gemini CLI 额度', 'Gemini CLI quota') }[a.provider as 'codex' | 'gemini'] || PROV[a.provider].name();
}
