import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowUp,
  ArrowDown,
  KeyRound,
  RefreshCw,
  LogIn,
  FolderOpen,
  History,
  Check,
} from 'lucide-react';
import type { Account, DesktopUsageOption, HistoryItem, Project, Provider } from '../shared/types';
import { providerLabels, providers } from '../shared/types';
import { call, Modal, Empty, time, AccountBadge, Mark, type Guard } from './ui';
function message(e: unknown) {
  return String(e instanceof Error ? e.message : e).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    '',
  );
}
function useForm() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const run: Guard = async (f) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await f();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
export function NewTask({
  project,
  close,
  created,
}: {
  project: Project;
  close: () => void;
  created: (id: string) => void;
}) {
  const [title, setTitle] = useState(''),
    [goal, setGoal] = useState(''),
    [accept, setAccept] = useState('');
  const f = useForm();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    f.run(async () => {
      const id = await call<string>({
        type: 'task.create',
        projectId: project.id,
        title,
        goal,
        acceptance: accept,
      });
      created(id);
    });
  };
  return (
    <Modal title="新建开发任务" close={close}>
      <form onSubmit={submit}>
        <p className="muted">{project.name}</p>
        <label>
          任务名称
          <input
            autoFocus
            required
            maxLength={160}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如，修复 CSV 空行导入"
          />
        </label>
        <label>
          开发目标
          <textarea
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            rows={3}
            placeholder="描述要完成的改动和约束"
          />
        </label>
        <label>
          验收条件
          <textarea
            required
            value={accept}
            onChange={(e) => setAccept(e.target.value)}
            rows={3}
            placeholder="哪些结果或测试能证明任务完成？"
          />
        </label>
        {f.error && (
          <p role="alert" className="error">
            {f.error}
          </p>
        )}
        <div className="actions end">
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={f.busy}>
            创建任务
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function HistoryForm({ p, close }: { p: Project; close: () => void }) {
  const [items, setItems] = useState<HistoryItem[] | null>(null),
    [chosen, setChosen] = useState<string[]>([]),
    [loadError, setLoadError] = useState(''),
    [iteration, setIteration] = useState(0);
  const f = useForm();
  useEffect(() => {
    let valid = true;
    setItems(null);
    setLoadError('');
    void call<HistoryItem[]>({ type: 'history.list', projectId: p.id }).then(
      (x) => {
        if (valid) setItems(x);
      },
      (e) => {
        if (valid) setLoadError(message(e));
      },
    );
    return () => {
      valid = false;
    };
  }, [p.id, iteration]);
  return (
    <Modal title="导入项目历史" close={close}>
      <p className="muted">匹配当前工作目录的本地会话，勾选后加入接手资料。</p>
      <div className="path">
        <FolderOpen size={15} />
        {p.path}
      </div>
      {loadError ? (
        <div className="error">
          {loadError} <button onClick={() => setIteration((n) => n + 1)}>重试</button>
        </div>
      ) : items === null ? (
        <div className="empty">正在匹配本地会话…</div>
      ) : items.length === 0 ? (
        <Empty title="当前目录没有匹配的会话">可以直接创建任务，从今天的进度开始。</Empty>
      ) : (
        <div className="history-list">
          {items.map((h) => (
            <label className="history-row" key={h.key}>
              <input
                type="checkbox"
                disabled={h.selected}
                checked={h.selected || chosen.includes(h.key)}
                onChange={() =>
                  setChosen((old) =>
                    old.includes(h.key) ? old.filter((x) => x !== h.key) : [...old, h.key],
                  )
                }
              />
              <span>
                <strong>{h.title}</strong>
                <small>
                  {providerLabels[h.source]} · {time(h.time, true)}
                  {h.selected ? ' · 已导入' : ''}
                </small>
              </span>
            </label>
          ))}
        </div>
      )}
      {f.error && <p className="error">{f.error}</p>}
      <div className="actions end">
        <button onClick={close}>返回项目</button>
        <button
          className="primary"
          disabled={!chosen.length || f.busy}
          onClick={() =>
            f.run(async () => {
              await call({ type: 'history.import', projectId: p.id, keys: chosen });
              close();
            })
          }
        >
          <History size={15} />
          导入所选{chosen.length ? ' (' + chosen.length + ')' : ''}
        </button>
      </div>
    </Modal>
  );
}
export function RouteForm({
  p,
  accounts,
  close,
}: {
  p: Project;
  accounts: Account[];
  close: () => void;
}) {
  const [selected, setRoute] = useState(p.route);
  const route = selected.filter((id) => accounts.some((a) => a.id === id));
  const paidId = route.find((id) => accounts.some((a) => a.id === id && a.connection === 'api'));
  const f = useForm();
  const change = (i: number, delta: number) => {
    const list = [...route];
    [list[i], list[i + delta]] = [list[i + delta], list[i]];
    setRoute(list);
  };
  const paid = Boolean(paidId);
  const provider = (id: string) => accounts.find((a) => a.id === id)!.provider;
  const add = (v: Provider) => {
    const id = accounts.find((a) => a.provider === v)!.id;
    setRoute(paidId ? [...route.filter((x) => x !== paidId), id, paidId] : [...route, id]);
  };
  return (
    <Modal title="项目接手顺序" close={close}>
      <p className="muted">
        从上到下选择可用服务。每家订阅选择一个账号。Claude 桌面接手时需要确认并发送。
        {paid
          ? '本项目启用 DeepSeek 开放平台后按量计费。'
          : 'DeepSeek Harness 使用本机配置的模型和计费方式。'}
      </p>
      <div className="route-list">
        {route.map((id, i) => (
          <div className="route-row" key={provider(id)}>
            <span className="number">{i + 1}</span>
            <Mark provider={provider(id)} />
            <select
              aria-label={'接手账号 ' + (i + 1)}
              value={id}
              onChange={(e) => {
                const id = e.target.value;
                const next = route.map((x, n) => (n === i ? id : x));
                setRoute(
                  accounts.find((a) => a.id === id)?.connection === 'api'
                    ? [...next.filter((x) => x !== id), id]
                    : next,
                );
              }}
            >
              {accounts
                .filter((a) => a.provider === provider(id))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
            </select>
            <button
              className="icon-button"
              aria-label="上移"
              disabled={!i || id === paidId}
              onClick={() => change(i, -1)}
            >
              <ArrowUp size={15} />
            </button>
            <button
              className="icon-button"
              aria-label="下移"
              disabled={i === route.length - 1 || (paid && route[i + 1] === paidId)}
              onClick={() => change(i, 1)}
            >
              <ArrowDown size={15} />
            </button>
            <button className="text" onClick={() => setRoute((old) => old.filter((x) => x !== id))}>
              移除
            </button>
          </div>
        ))}
      </div>
      <div className="actions">
        {providers
          .filter(
            (v) => accounts.some((a) => a.provider === v) && !route.some((x) => provider(x) === v),
          )
          .map((v) => (
            <button key={v} onClick={() => add(v)}>
              ＋ {providerLabels[v]}
              {v === 'deepseek'
                ? accounts.find((a) => a.provider === v)?.connection === 'api'
                  ? ' API'
                  : ' Harness'
                : ''}
            </button>
          ))}
      </div>
      {f.error && <p className="error">{f.error}</p>}
      <div className="actions end">
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={f.busy || !route.length}
          onClick={() =>
            f.run(async () => {
              await call({ type: 'project.route', projectId: p.id, route });
              close();
            })
          }
        >
          保存顺序
        </button>
      </div>
    </Modal>
  );
}
export function AddAccount({
  accounts,
  close,
  created,
}: {
  accounts: Account[];
  close: () => void;
  created: (id: string) => Promise<void>;
}) {
  const [provider, setProvider] = useState<Provider>('codex'),
    [label, setLabel] = useState(''),
    [connection, setConnection] = useState<Account['connection']>('native');
  const f = useForm();
  const existing = accounts.filter((a) => a.provider === provider);
  let suggestion = providerLabels[provider],
    n = 1;
  while (accounts.some((a) => a.label.toLowerCase() === suggestion.toLowerCase()))
    suggestion = providerLabels[provider] + ' ' + ++n;
  return (
    <Modal title="添加账号" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          f.run(async () => {
            const id = await call<string>({
              type: 'account.add',
              provider,
              label: label.trim() || suggestion,
              connection,
            });
            await created(id);
          });
        }}
      >
        <label>
          服务
          <select
            aria-label="服务"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as Provider);
              setConnection('native');
              setLabel('');
            }}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerLabels[p]}
              </option>
            ))}
          </select>
        </label>
        <label>
          账号名称
          <input
            autoFocus
            maxLength={64}
            placeholder={suggestion}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        {provider === 'deepseek' && (
          <label>
            连接方式
            <select
              value={connection}
              onChange={(e) => setConnection(e.target.value as Account['connection'])}
            >
              <option value="native">DeepSeek Harness</option>
              <option value="api">开放平台 API（按量计费）</option>
            </select>
          </label>
        )}
        <p className="muted">
          {connection === 'api'
            ? '密钥保存在本机的系统凭据库。'
            : existing.some((a) => a.localProfile && a.connection === 'native')
            ? '此账号使用独立登录目录。添加后，在它的官方登录页选择对应身份。'
            : '此账号将核对本机官方客户端的当前登录。'}
        </p>
        {f.error && (
          <p role="alert" className="error">
            {f.error}
          </p>
        )}
        <div className="actions end">
          <button type="button" onClick={close}>
            取消
          </button>
          <button disabled={f.busy} className="primary">
            添加并设置
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function AccountForm({
  account: a,
  close,
  onChange,
  projectCount,
}: {
  account: Account;
  close: () => void;
  onChange: () => void;
  projectCount: number;
}) {
  const [id, setId] = useState(a.identity),
    [key, setKey] = useState(''),
    [feedback, setFeedback] = useState(''),
    [name, setName] = useState(a.label),
    [removing, setRemoving] = useState(false),
    [sources, setSources] = useState<DesktopUsageOption[]>([]);
  const local = a.localProfile && !a.profile;
  const f = useForm();
  useEffect(() => {
    setId(a.identity);
  }, [a.identity]);
  useEffect(() => {
    void call({ type: 'account.refresh', accountId: a.id }).catch(() => {});
  }, [a.id, a.provider]);
  useEffect(() => {
    let present = true;
    if (a.provider === 'claude' && local)
      void call<DesktopUsageOption[]>({ type: 'account.desktopSources', accountId: a.id })
        .then((v) => {
          if (present) setSources(v);
        })
        .catch(() => {});
    return () => {
      present = false;
    };
  }, [a.id, a.provider, a.desktopOrg, a.observed, local]);
  const act = (
    type: 'account.refresh' | 'account.login' | 'account.profile' | 'account.executable',
  ) =>
    f.run(async () => {
      setFeedback('');
      if (type === 'account.refresh') {
        const result = await call<Account>({ type, accountId: a.id });
        setFeedback(
          result.state === 'ready'
            ? result.buckets.length
              ? '已核对账号，显示 ' + result.buckets.length + ' 个额度窗口。'
              : '已核对账号，官方额度暂未返回。'
            : result.detail,
        );
      } else {
        const res = await call<unknown>({ type, accountId: a.id });
        setFeedback(typeof res === 'string' ? res : '设置已保存');
      }
      onChange();
    });
  return (
    <Modal title={a.label + ' 账号设置'} close={close}>
      <div className="account-identity">
        <Mark provider={a.provider} />
        <span>
          <strong>{a.identity || a.label}</strong>
          <small>{a.detail || '首次使用前请核对连接'}</small>
        </span>
        <AccountBadge a={a} />
      </div>
      <p className="muted">
        {a.connection === 'api'
          ? '独立 API 密钥'
          : local
          ? '本机登录 · 跟随官方客户端当前身份'
          : '独立登录 · 此账号专用配置目录'}
      </p>
      {a.provider === 'deepseek' && (
        <label>
          连接方式
          <select
            aria-label="DeepSeek 连接方式"
            value={a.connection}
            disabled={f.busy}
            onChange={(e) => {
              const connection = e.target.value as 'native' | 'api';
              f.run(async () => {
                await call({ type: 'account.mode', accountId: a.id, connection });
                setFeedback('');
                onChange();
              });
            }}
          >
            <option value="native">使用本机 DeepSeek Harness</option>
            <option value="api">使用开放平台 API Key（按量计费）</option>
          </select>
        </label>
      )}
      {local &&
        ((a.provider === 'deepseek' && a.connection === 'native') || a.provider === 'claude') && (
          <div className="actions">
            <button
              onClick={() => f.run(() => call({ type: 'account.openDesktop', accountId: a.id }))}
            >
              <FolderOpen size={15} />
              打开 {a.provider === 'claude' ? 'Claude Desktop' : 'DeepSeek Harness'}
            </button>
          </div>
        )}
      {a.provider === 'deepseek' ? (
        a.connection === 'native' ? (
          !local && (
            <button disabled={f.busy} onClick={() => act('account.login')}>
              <LogIn size={15} />
              独立登录 Harness
            </button>
          )
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              f.run(async () => {
                await call({ type: 'account.key', accountId: a.id, key });
                setKey('');
                setFeedback('密钥已保存至系统凭据库');
                onChange();
              });
            }}
          >
            <label>
              DeepSeek API Key
              <input
                type="password"
                value={key}
                autoComplete="off"
                onChange={(e) => setKey(e.target.value)}
                placeholder="sk-…"
              />
            </label>
            <button disabled={!key || f.busy}>
              <KeyRound size={15} />
              保存至系统凭据库
            </button>
          </form>
        )
      ) : (
        <>
          {a.provider === 'gemini' && (
            <details className="email-binding">
              <summary>指定这张卡片使用的 Google 邮箱（可选）</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  f.run(async () => {
                    await call({ type: 'account.bind', accountId: a.id, identity: id });
                    setFeedback('邮箱已绑定');
                    onChange();
                  });
                }}
              >
                <label>
                  Google 邮箱
                  <input
                    type="email"
                    value={id}
                    onChange={(e) => setId(e.target.value)}
                    placeholder="you@example.com"
                  />
                </label>
                <button disabled={f.busy || !id || a.identity === id}>
                  <Check size={15} />
                  绑定邮箱
                </button>
              </form>
            </details>
          )}
          <div className="actions">
            <button disabled={f.busy} onClick={() => act('account.login')}>
              <LogIn size={15} />
              {a.provider === 'claude'
                ? '授权 Claude Code 后台运行'
                : local
                ? '官方登录'
                : '在独立目录登录'}
            </button>
            {a.provider === 'codex' || a.provider === 'gemini' || a.provider === 'claude' ? (
              <button disabled={f.busy} onClick={() => act('account.profile')}>
                <FolderOpen size={15} />
                选择已有登录目录
              </button>
            ) : null}
          </div>
        </>
      )}
      <div className="actions">
        <button disabled={f.busy} onClick={() => act('account.executable')}>
          选择执行器
        </button>
        <button disabled={f.busy} onClick={() => act('account.refresh')}>
          <RefreshCw size={15} />
          核对连接与额度
        </button>
      </div>
      {a.profile && <p className="path">{a.profile}</p>}
      {a.executable && <p className="path">{a.executable}</p>}
      {sources.length > 1 && (
        <label>
          Claude Desktop 用量所属组织
          <select
            value={a.desktopOrg}
            disabled={f.busy}
            onChange={(e) => {
              const key = e.target.value;
              if (key)
                f.run(async () => {
                  await call({ type: 'account.desktopSource', accountId: a.id, key });
                  onChange();
                });
            }}
          >
            <option value="">选择组织记录</option>
            {sources.map((s) => (
              <option key={s.key} value={s.key} disabled={!!s.owner && s.owner !== a.id}>
                组织 {s.key.slice(0, 8)} · {time(s.observed, true)}
              </option>
            ))}
          </select>
        </label>
      )}
      {a.buckets.length > 0 && (
        <p className="muted">
          来源 ·{' '}
          {a.quotaSource === 'claude-desktop'
            ? 'Claude Desktop 用量记录'
            : a.quotaSource === 'claude-code'
            ? 'Claude Code 官方用量'
            : a.quotaSource === 'harness'
            ? 'DeepSeek Harness 钱包'
            : a.provider === 'gemini'
            ? 'Antigravity CLI'
            : a.provider === 'codex'
            ? 'Codex 官方额度'
            : 'DeepSeek 开放平台'}{' '}
          · {time(a.observed, true)}
        </p>
      )}
      {a.buckets.length > 0 && (
        <div className="buckets">
          {a.buckets.map((b, i) => (
            <div key={i}>
              <strong>{b.label}</strong>
              <span>
                {b.remaining ?? '—'} {b.unit}
              </span>
              <small>
                {b.reset ? '重置 ' + time(b.reset, true) : '最近采集 ' + time(a.observed, true)}
              </small>
            </div>
          ))}
        </div>
      )}
      {f.busy && (
        <p role="status" className="muted">
          正在连接官方客户端…
        </p>
      )}
      {f.error && (
        <p className="error" role="alert">
          {f.error}
        </p>
      )}
      {feedback && !f.error && (
        <p role="status" className="muted">
          {feedback}
        </p>
      )}
      <details className="email-binding">
        <summary>管理账号</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            f.run(async () => {
              await call({ type: 'account.rename', accountId: a.id, label: name });
              onChange();
              setFeedback('账号名称已保存');
            });
          }}
        >
          <label>
            账号名称
            <input maxLength={64} required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button disabled={f.busy || !name.trim() || name.trim() === a.label}>保存名称</button>
        </form>
        {removing ? (
          <>
            <p>
              确定从工作台移除「{a.label}」？
              {projectCount > 0 ? '这会更新 ' + projectCount + ' 个项目的接手顺序。' : ''}
              历史任务和官方登录目录会保留。
            </p>
            <div className="actions">
              <button onClick={() => setRemoving(false)}>取消移除</button>
              <button
                className="danger"
                disabled={f.busy}
                onClick={() =>
                  f.run(async () => {
                    const warning = await call<string>({ type: 'account.remove', accountId: a.id });
                    onChange();
                    close();
                    if (warning) window.alert(warning);
                  })
                }
              >
                确认移除
              </button>
            </div>
          </>
        ) : (
          <button className="danger" disabled={f.busy} onClick={() => setRemoving(true)}>
            移除账号
          </button>
        )}
      </details>
      <div className="actions end">
        <button className="primary" onClick={close}>
          完成
        </button>
      </div>
    </Modal>
  );
}
