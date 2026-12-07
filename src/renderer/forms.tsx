import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowUp,
  ArrowDown,
  KeyRound,
  RefreshCw,
  LogIn,
  FolderOpen,
  History,
  Check,
  Plus,
  Search,
  Zap,
  Copy,
  ClipboardPaste,
  X,
} from 'lucide-react';
import type {
  Account,
  AttachmentItem,
  DesktopUsageOption,
  GatewayPreset,
  GatewayTestResult,
  HistoryItem,
  Project,
  Provider,
  RuntimeMode,
  WireProtocol,
} from '../shared/types';
import { providerLabels, wireProtocolLabels } from '../shared/types';
import { call, Modal, Empty, time, accountStatus, AccountBadge, Mark, type Guard } from './ui';
import {
  AttachmentPickerButton,
  ComposerAttachmentStrip,
  useAttachmentDropZone,
} from './attachments';

const officialProviders: Provider[] = ['codex', 'claude', 'gemini', 'deepseek'];
const wireProtocols: WireProtocol[] = ['openai-chat', 'openai-responses', 'anthropic', 'gemini'];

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
  return { busy, error, setError, run };
}

function previewEndpoint(rawBase: string, wireProtocol: WireProtocol, model: string): string {
  const trimmed = rawBase.trim();
  if (!trimmed) return '';
  const forceExact = trimmed.endsWith('#');
  let base = trimmed.replace(/#$/, '').replace(/\/+$/, '');
  try {
    const u = new URL(base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!forceExact) {
      for (const suffix of ['/chat/completions', '/responses', '/messages', '/models']) {
        if (u.pathname.endsWith(suffix)) {
          u.pathname = u.pathname.slice(0, -suffix.length);
          break;
        }
      }
    }
    u.search = '';
    u.hash = '';
    base = u.toString().replace(/\/+$/, '');
    const path = u.pathname.replace(/\/+$/, '');
    if (wireProtocol === 'anthropic') {
      return forceExact || path.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
    }
    if (wireProtocol === 'gemini') {
      const m = encodeURIComponent(model.trim() || '{model}');
      return forceExact || path.endsWith('/v1beta') || path.endsWith('/v1')
        ? `${base}/models/${m}:generateContent`
        : `${base}/v1beta/models/${m}:generateContent`;
    }
    const leaf = wireProtocol === 'openai-responses' ? '/responses' : '/chat/completions';
    return forceExact || (path !== '' && path !== '/') ? `${base}${leaf}` : `${base}/v1${leaf}`;
  } catch {
    return '';
  }
}

function inferProtocolFromURL(raw: string): WireProtocol | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('/v1/messages') || lower.includes('anthropic') || lower.includes('kimi.com/coding'))
    return 'anthropic';
  if (lower.includes('generativelanguage.googleapis.com') || lower.includes(':generatecontent'))
    return 'gemini';
  if (lower.endsWith('/responses') || lower.endsWith('/v1/responses')) return 'openai-responses';
  return null;
}

function parseConnectionSnippet(raw: string): {
  baseUrl?: string;
  wireProtocol?: WireProtocol;
  key?: string;
  model?: string;
  customHeaders?: string;
} | null {
  const text = raw.trim();
  if (!text) return null;
  let baseUrl = '';
  let wireProtocol: WireProtocol | undefined;
  let key = '';
  let model = '';
  const extraHeaders: string[] = [];

  // 1. Check .env / export KEY=VAL lines or JSON key-values
  const envVal = (names: string[]) => {
    for (const n of names) {
      const m = text.match(
        new RegExp(`(?:^|[\\s"'\\{,])${n}\\s*(?:=|:)\\s*["']?([^"'\\s,\\}\\r\\n]+)["']?`, 'im'),
      );
      if (m?.[1]) return m[1].trim();
    }
    return '';
  };

  const anthropicURL = envVal(['ANTHROPIC_BASE_URL']);
  const openaiURL = envVal(['OPENAI_BASE_URL', 'OPENAI_API_BASE']);
  const geminiURL = envVal(['GEMINI_BASE_URL', 'GOOGLE_GEMINI_BASE_URL']);
  const genericURL = envVal(['BASE_URL', 'baseUrl', 'base_url', 'apiUrl']);
  baseUrl = anthropicURL || openaiURL || geminiURL || genericURL;
  if (anthropicURL) wireProtocol = 'anthropic';
  else if (geminiURL) wireProtocol = 'gemini';

  key =
    envVal([
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'DEEPSEEK_API_KEY',
      'API_KEY',
      'apiKey',
      'api_key',
    ]) || '';
  if (!wireProtocol && /ANTHROPIC_(AUTH_TOKEN|API_KEY)/i.test(text)) wireProtocol = 'anthropic';
  if (!wireProtocol && /GEMINI_API_KEY/i.test(text)) wireProtocol = 'gemini';

  model = envVal(['ANTHROPIC_MODEL', 'OPENAI_MODEL', 'MODEL', 'model']);

  // 2. Check curl URL, -H headers, and JSON body model
  if (!baseUrl) {
    const urlMatch = text.match(/https?:\/\/[^\s'"\\]+/i);
    if (urlMatch) {
      let rawU = urlMatch[0];
      const geminiModel = rawU.match(/\/models\/([^/:?]+):generateContent/i);
      if (geminiModel?.[1]) {
        if (!model) model = decodeURIComponent(geminiModel[1]);
        rawU = rawU.replace(/\/models\/[^/?]+:generateContent.*$/i, '');
        wireProtocol = 'gemini';
      }
      baseUrl = rawU;
    }
  }

  const headerRe = /(?:-H|--header)\s+(['"])(.*?)\1/gi;
  let hm: RegExpExecArray | null;
  while ((hm = headerRe.exec(text)) !== null) {
    const line = hm[2].trim();
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const hName = line.slice(0, idx).trim();
    const hVal = line.slice(idx + 1).trim();
    const lower = hName.toLowerCase();
    if (lower === 'authorization') {
      const bearer = hVal.replace(/^bearer\s+/i, '').trim();
      if (bearer && !key) key = bearer;
    } else if (lower === 'x-api-key') {
      if (hVal && !key) key = hVal;
      if (!wireProtocol) wireProtocol = 'anthropic';
    } else if (lower === 'x-goog-api-key') {
      if (hVal && !key) key = hVal;
      if (!wireProtocol) wireProtocol = 'gemini';
    } else if (lower === 'anthropic-version') {
      if (!wireProtocol) wireProtocol = 'anthropic';
    } else if (!['content-type', 'accept', 'user-agent'].includes(lower)) {
      extraHeaders.push(`${hName}: ${hVal}`);
    }
  }

  if (!model) {
    const bodyModel = text.match(/"model"\s*:\s*"([^"]+)"/);
    if (bodyModel?.[1]) model = bodyModel[1].trim();
  }
  if (!wireProtocol && baseUrl) {
    wireProtocol = inferProtocolFromURL(baseUrl) || 'openai-chat';
  }

  if (!baseUrl && !key && !model && !extraHeaders.length) return null;
  return {
    baseUrl: baseUrl || undefined,
    wireProtocol,
    key: key || undefined,
    model: model || undefined,
    customHeaders: extraHeaders.length ? extraHeaders.join('\n') : undefined,
  };
}

interface GatewayDraft {
  mode: 'preset' | 'custom';
  presetId: string;
  label: string;
  baseUrl: string;
  wireProtocol: WireProtocol;
  key: string;
  allowEmptyKey: boolean;
  customHeaders: string;
  runtimeMode: RuntimeMode;
  model: string;
  modelCatalog: string[];
  joinProjects: '' | 'append' | 'prepend';
}

function ModelCatalogSection({
  accountId,
  presetId,
  baseUrl,
  wireProtocol,
  apiKey,
  customHeaders,
  model,
  catalog,
  disabled,
  onChange,
  onError,
  onFeedback,
}: {
  accountId?: string;
  presetId?: string;
  baseUrl: string;
  wireProtocol: WireProtocol;
  apiKey: string;
  customHeaders: string;
  model: string;
  catalog: string[];
  disabled: boolean;
  onChange: (nextModel: string, nextCatalog: string[]) => void;
  onError: (msg: string) => void;
  onFeedback?: (msg: string) => void;
}) {
  const [fetching, setFetching] = useState(false),
    [testing, setTesting] = useState(false),
    [adding, setAdding] = useState(false),
    [draftModel, setDraftModel] = useState(''),
    [filter, setFilter] = useState('');
  const seq = useRef(0);

  const addModel = () => {
    const items = draftModel
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!items.length) return;
    const merged = Array.from(new Set([...items, ...catalog]));
    onChange(items[0], merged);
    setDraftModel('');
    setAdding(false);
  };

  const removeModel = (target: string) => {
    const next = catalog.filter((x) => x !== target);
    const nextSelected = model === target ? next[0] || '' : model;
    onChange(nextSelected, next);
  };

  const fetchModels = async () => {
    if (fetching || disabled) return;
    onError('');
    const currentSeq = ++seq.current;
    setFetching(true);
    try {
      const list = await call<string[]>({
        type: 'account.models',
        accountId,
        presetId,
        baseUrl,
        wireProtocol,
        customHeaders,
        key: apiKey,
      });
      if (currentSeq !== seq.current) return;
      const merged = Array.from(new Set([...list, ...catalog]));
      const nextModel = model && merged.includes(model) ? model : list[0] || model;
      onChange(nextModel, merged);
      onFeedback?.(`已获取 ${list.length} 个可用模型`);
    } catch (e) {
      if (currentSeq === seq.current) onError(message(e));
    } finally {
      if (currentSeq === seq.current) setFetching(false);
    }
  };

  const testInference = async () => {
    if (testing || disabled) return;
    onError('');
    setTesting(true);
    try {
      const res = await call<GatewayTestResult>({
        type: 'account.test',
        accountId,
        presetId,
        baseUrl,
        wireProtocol,
        model,
        customHeaders,
        key: apiKey,
      });
      onFeedback?.(
        `✓ 实测连通 · ${res.latencyMs} ms · 模型 ${res.model}${res.reply ? ` 回复「${res.reply}」` : ''}`,
      );
    } catch (e) {
      onError(message(e));
    } finally {
      setTesting(false);
    }
  };

  const visibleCatalog = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const filtered = q ? catalog.filter((m) => m.toLowerCase().includes(q)) : catalog;
    if (model && filtered.includes(model)) {
      return [model, ...filtered.filter((x) => x !== model)];
    }
    return filtered;
  }, [catalog, filter, model]);

  return (
    <div className="gateway-models">
      <div className="gateway-models-head">
        <span>
          模型目录 {catalog.length > 0 && <small className="muted">({catalog.length})</small>}
        </span>
        <div className="gateway-head-actions">
          <button
            type="button"
            className="text"
            disabled={disabled || testing || !model.trim() || !baseUrl.trim()}
            onClick={() => void testInference()}
            title="发送最小推理请求验证地址、协议、密钥与模型是否全链路畅通"
          >
            <Zap size={13} />
            {testing ? '测试中…' : '测试对话'}
          </button>
          <button
            type="button"
            className="text"
            disabled={disabled || fetching || !baseUrl.trim()}
            onClick={() => void fetchModels()}
          >
            <RefreshCw size={13} />
            {fetching ? '正在获取…' : '获取可用模型'}
          </button>
        </div>
      </div>
      <small className="muted">
        {model ? `当前默认模型：${model}` : '请从列表选择默认模型，或手动添加目录外模型 ID'}
      </small>
      {catalog.length > 6 && (
        <div className="gateway-model-filter">
          <Search size={13} />
          <input
            type="search"
            value={filter}
            placeholder={`筛选已获取的 ${catalog.length} 个模型…`}
            aria-label="筛选模型目录"
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      )}
      {catalog.length === 0 ? (
        <div className="gateway-models-empty">
          尚未添加模型；点击右上角「获取可用模型」拉取，或点击下方「+ 添加模型」直接填写模型 ID。
        </div>
      ) : visibleCatalog.length === 0 ? (
        <div className="gateway-models-empty">没有匹配「{filter}」的模型</div>
      ) : (
        <div className="gateway-model-chips" role="listbox" aria-label="模型目录">
          {visibleCatalog.map((item) => {
            const active = item === model;
            return (
              <div key={item} className={'gateway-model-chip' + (active ? ' active' : '')}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className="chip-select"
                  onClick={() => onChange(item, catalog)}
                >
                  {active && <Check size={13} />}
                  <span>{item}</span>
                </button>
                <button
                  type="button"
                  className="chip-remove"
                  aria-label={'移除模型 ' + item}
                  onClick={() => removeModel(item)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {adding ? (
        <div className="gateway-model-add">
          <input
            type="text"
            value={draftModel}
            placeholder="输入模型 ID（多个可用逗号分隔），如 glm-4.5, qwen3-coder-plus"
            onChange={(e) => setDraftModel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addModel();
              }
            }}
          />
          <button type="button" disabled={!draftModel.trim()} onClick={addModel}>
            添加模型
          </button>
          <button
            type="button"
            className="text"
            onClick={() => {
              setAdding(false);
              setDraftModel('');
            }}
          >
            取消
          </button>
        </div>
      ) : (
        <button type="button" className="gateway-add-btn" onClick={() => setAdding(true)}>
          <Plus size={14} /> 添加模型
        </button>
      )}
    </div>
  );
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
    [accept, setAccept] = useState(''),
    [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const f = useForm();
  const dz = useAttachmentDropZone(
    attachments,
    (added) => {
      f.setError('');
      setAttachments((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...added.filter((x) => !seen.has(x.id))];
      });
    },
    f.setError,
    f.busy,
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    f.run(async () => {
      const ids = attachments.map((a) => a.id);
      const id = await call<string>({
        type: 'task.create',
        projectId: project.id,
        title,
        goal,
        acceptance: accept,
        attachments: ids.length ? ids : undefined,
      });
      created(id);
    });
  };
  return (
    <Modal title="新建开发任务" close={close}>
      <form onSubmit={submit} {...dz.dropProps}>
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
          <span className="label-row">
            <span>开发目标</span>
            <AttachmentPickerButton
              disabled={f.busy}
              staging={dz.staging}
              openPicker={() => void dz.openPicker()}
              fileInputRef={dz.fileInputRef}
              onFilesSelected={(files) => void dz.ingestFiles(files)}
            />
          </span>
          <ComposerAttachmentStrip
            items={attachments}
            onRemove={(id) => setAttachments((prev) => prev.filter((x) => x.id !== id))}
          />
          <textarea
            required={!attachments.length}
            value={goal}
            onPaste={dz.onPaste}
            onChange={(e) => setGoal(e.target.value)}
            rows={3}
            placeholder="描述要完成的改动和约束（支持直接粘贴截图或文件）"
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
  saved,
}: {
  p: Project;
  accounts: Account[];
  close: () => void;
  saved: () => Promise<void>;
}) {
  const [selected, setRoute] = useState(p.route);
  const route = selected.filter((id) => accounts.some((a) => a.id === id));
  const f = useForm();
  const findAccount = (id: string) => accounts.find((a) => a.id === id)!;
  const change = (i: number, delta: number) => {
    const list = [...route];
    [list[i], list[i + delta]] = [list[i + delta], list[i]];
    setRoute(list);
  };
  const nativeAccounts = accounts.filter((a) => a.connection === 'native');
  const apiAccounts = accounts.filter((a) => a.connection === 'api');
  const addNativeProvider = (v: Provider) => {
    const target = nativeAccounts.find((a) => a.provider === v);
    if (target) setRoute([...route, target.id]);
  };
  const addAccountById = (id: string) => {
    if (!route.includes(id)) setRoute([...route, id]);
  };
  return (
    <Modal title="项目接手顺序" close={close}>
      <p className="muted">
        从上到下按顺序自动接手。每家官方订阅选择一个身份；第三方模型提供商与公司自部署 API
        可添加多个，并可自由排在任意顺位（如内网模型优先或按量 API 兜底）。
      </p>
      <div className="route-list">
        {route.map((id, i) => {
          const current = findAccount(id);
          const options =
            current.connection === 'native'
              ? nativeAccounts.filter((a) => a.provider === current.provider)
              : apiAccounts.filter((a) => a.id === id || !route.includes(a.id));
          return (
            <div className="route-row" key={id}>
              <span className="number">{i + 1}</span>
              <Mark provider={current.provider} />
              <select
                aria-label={'接手账号 ' + (i + 1)}
                value={id}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setRoute(route.map((x, n) => (n === i ? nextId : x)));
                }}
              >
                {options.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                    {a.model ? ` (${a.model})` : ''} · {accountStatus(a)}
                  </option>
                ))}
              </select>
              <button
                className="icon-button"
                aria-label="上移"
                disabled={i === 0}
                onClick={() => change(i, -1)}
              >
                <ArrowUp size={15} />
              </button>
              <button
                className="icon-button"
                aria-label="下移"
                disabled={i === route.length - 1}
                onClick={() => change(i, 1)}
              >
                <ArrowDown size={15} />
              </button>
              <button
                className="text"
                onClick={() => setRoute((old) => old.filter((x) => x !== id))}
              >
                移除
              </button>
            </div>
          );
        })}
      </div>
      <div className="actions">
        {officialProviders
          .filter(
            (v) =>
              nativeAccounts.some((a) => a.provider === v) &&
              !route.some((id) => {
                const a = findAccount(id);
                return a.connection === 'native' && a.provider === v;
              }),
          )
          .map((v) => (
            <button key={v} onClick={() => addNativeProvider(v)}>
              ＋ {providerLabels[v]}
              {v === 'deepseek' ? ' Harness' : ''}
            </button>
          ))}
        {apiAccounts
          .filter((a) => !route.includes(a.id))
          .map((a) => (
            <button key={a.id} onClick={() => addAccountById(a.id)}>
              ＋ {a.label}
              {a.provider === 'deepseek' ? ' API' : ''}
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
              await saved();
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

function uniqueLabel(accounts: Account[], base: string) {
  let suggestion = base || '自定义 API',
    n = 1;
  while (accounts.some((a) => a.label.toLowerCase() === suggestion.toLowerCase())) {
    suggestion = base + ' ' + ++n;
  }
  return suggestion;
}

export function AddAccount({
  accounts,
  presets,
  projectCount,
  close,
  created,
}: {
  accounts: Account[];
  presets: GatewayPreset[];
  projectCount: number;
  close: () => void;
  created: (id: string, openSettings: boolean) => Promise<void>;
}) {
  const [tab, setTab] = useState<'official' | 'preset' | 'custom'>('official'),
    [provider, setProvider] = useState<Provider>('codex'),
    [label, setLabel] = useState(''),
    [connection, setConnection] = useState<Account['connection']>('native'),
    [protocolTouched, setProtocolTouched] = useState(false),
    [pasteOpen, setPasteOpen] = useState(false),
    [snippet, setSnippet] = useState('');

  const firstPreset = presets[0];
  const [gw, setGw] = useState<GatewayDraft>(() => ({
    mode: 'preset',
    presetId: firstPreset?.id || 'openrouter',
    label: '',
    baseUrl: firstPreset?.baseUrl || '',
    wireProtocol: firstPreset?.wireProtocol || 'openai-chat',
    key: '',
    allowEmptyKey: Boolean(firstPreset?.allowEmptyKey),
    customHeaders: '',
    runtimeMode: 'builtin',
    model: firstPreset?.defaultModels?.[0] || '',
    modelCatalog: firstPreset?.defaultModels ? [...firstPreset.defaultModels] : [],
    joinProjects: projectCount > 0 ? 'append' : '',
  }));
  const [feedback, setFeedback] = useState('');
  const f = useForm();

  const selectPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    setProtocolTouched(false);
    setGw((old) => ({
      ...old,
      mode: 'preset',
      presetId: p.id,
      baseUrl: p.baseUrl,
      wireProtocol: p.wireProtocol,
      allowEmptyKey: Boolean(p.allowEmptyKey),
      model: p.defaultModels?.[0] || '',
      modelCatalog: p.defaultModels ? [...p.defaultModels] : [],
    }));
    setFeedback('');
    f.setError('');
  };

  const switchTab = (next: 'official' | 'preset' | 'custom') => {
    setTab(next);
    f.setError('');
    setFeedback('');
    if (next === 'preset') {
      const p = presets.find((x) => x.id === gw.presetId) || presets[0];
      if (p) selectPreset(p.id);
    } else if (next === 'custom') {
      setProtocolTouched(false);
      setGw((old) => ({
        ...old,
        mode: 'custom',
        presetId: old.mode === 'custom' ? old.presetId : '',
        baseUrl: old.mode === 'custom' ? old.baseUrl : '',
        wireProtocol: old.mode === 'custom' ? old.wireProtocol : 'openai-chat',
        model: old.mode === 'custom' ? old.model : '',
        modelCatalog: old.mode === 'custom' ? old.modelCatalog : [],
      }));
    }
  };

  const existing = accounts.filter((a) => a.provider === provider);
  const officialSuggestion = uniqueLabel(accounts, providerLabels[provider]);
  const activePreset = presets.find((x) => x.id === gw.presetId);
  const gatewaySuggestion = uniqueLabel(
    accounts,
    tab === 'preset' ? activePreset?.name.split('（')[0] || gw.presetId : gw.presetId || '自定义 API',
  );
  const resolvedEndpoint = previewEndpoint(gw.baseUrl, gw.wireProtocol, gw.model);

  return (
    <Modal title="添加账号" close={close}>
      <div className="mode-seg" role="tablist" aria-label="账号连接类型">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'official'}
          className={tab === 'official' ? 'active' : ''}
          onClick={() => switchTab('official')}
        >
          官方客户端
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'preset'}
          className={tab === 'preset' ? 'active' : ''}
          onClick={() => switchTab('preset')}
        >
          第三方模型提供商
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'custom'}
          className={tab === 'custom' ? 'active' : ''}
          onClick={() => switchTab('custom')}
        >
          自定义模型 API
        </button>
      </div>

      {tab === 'official' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            f.run(async () => {
              const id = await call<string>({
                type: 'account.add',
                provider,
                label: label.trim() || officialSuggestion,
                connection,
              });
              await created(id, true);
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
              {officialProviders.map((p) => (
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
              placeholder={officialSuggestion}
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
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            f.run(async () => {
              const id = await call<string>({
                type: 'account.add',
                provider: 'gateway',
                connection: 'api',
                label: gw.label.trim() || gatewaySuggestion,
                gatewayMode: tab,
                presetId: gw.presetId,
                baseUrl: gw.baseUrl,
                wireProtocol: gw.wireProtocol,
                model: gw.model,
                modelCatalog: gw.modelCatalog,
                runtimeMode: gw.runtimeMode,
                allowEmptyKey: gw.allowEmptyKey,
                customHeaders: gw.customHeaders,
                joinProjects: gw.joinProjects,
                key: gw.key,
              });
              await created(id, !gw.key && !gw.allowEmptyKey);
            });
          }}
        >
          <p className="muted">
            {tab === 'preset'
              ? '从内置目录中选择 OpenAI、Anthropic、智谱 GLM、Kimi、硅基流动等提供商，填入 API 密钥即可使用。'
              : '连接三方中转站、公司自部署服务（vLLM / Ollama / OneAPI）或其他兼容 OpenAI / Anthropic / Gemini 协议的接口。'}
          </p>

          {tab === 'custom' && (
            <div className="smart-paste-bar">
              {pasteOpen ? (
                <div className="smart-paste-box">
                  <textarea
                    rows={3}
                    value={snippet}
                    placeholder={
                      '粘贴 curl 命令、.env 环境变量（如 ANTHROPIC_BASE_URL=...）或 JSON 配置，自动填充下方字段'
                    }
                    onChange={(e) => setSnippet(e.target.value)}
                  />
                  <div className="actions">
                    <button
                      type="button"
                      disabled={!snippet.trim()}
                      onClick={() => {
                        const parsed = parseConnectionSnippet(snippet);
                        if (!parsed) {
                          f.setError('未能从粘贴内容中识别出 API 地址、密钥或模型字段');
                          return;
                        }
                        f.setError('');
                        if (parsed.wireProtocol) setProtocolTouched(true);
                        setGw((old) => {
                          const nextModel = parsed.model || old.model;
                          const nextCatalog =
                            parsed.model && !old.modelCatalog.includes(parsed.model)
                              ? [parsed.model, ...old.modelCatalog]
                              : old.modelCatalog;
                          return {
                            ...old,
                            baseUrl: parsed.baseUrl || old.baseUrl,
                            wireProtocol: parsed.wireProtocol || old.wireProtocol,
                            key: parsed.key || old.key,
                            model: nextModel,
                            modelCatalog: nextCatalog,
                            customHeaders: parsed.customHeaders || old.customHeaders,
                          };
                        });
                        setPasteOpen(false);
                        setSnippet('');
                        setFeedback('已自动识别并填入配置字段');
                      }}
                    >
                      <Check size={14} />
                      解析并填入
                    </button>
                    <button
                      type="button"
                      className="text"
                      onClick={() => {
                        setPasteOpen(false);
                        setSnippet('');
                      }}
                    >
                      收起
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="text smart-paste-trigger"
                  onClick={() => setPasteOpen(true)}
                >
                  <ClipboardPaste size={14} />
                  粘贴 curl / 环境变量一键填表
                </button>
              )}
            </div>
          )}

          {tab === 'preset' ? (
            <>
              <label>
                提供商
                <select
                  aria-label="提供商"
                  value={gw.presetId}
                  onChange={(e) => selectPreset(e.target.value)}
                >
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} · {p.name}
                    </option>
                  ))}
                </select>
                {activePreset && (
                  <small className="field-hint">
                    默认协议：{wireProtocolLabels[activePreset.wireProtocol]} ·{' '}
                    {activePreset.baseUrl}
                  </small>
                )}
              </label>
              <label>
                显示名称
                <input
                  maxLength={64}
                  placeholder={gatewaySuggestion}
                  value={gw.label}
                  onChange={(e) => setGw({ ...gw, label: e.target.value })}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                Provider ID（可选）
                <input
                  maxLength={48}
                  placeholder="acme-gateway"
                  value={gw.presetId}
                  onChange={(e) => setGw({ ...gw, presetId: e.target.value })}
                />
                <small className="field-hint">
                  以小写字母开头的标识，用于标识中转站或公司内部网关。
                </small>
              </label>
              <label>
                显示名称
                <input
                  required={!gatewaySuggestion}
                  maxLength={64}
                  placeholder={gatewaySuggestion}
                  value={gw.label}
                  onChange={(e) => setGw({ ...gw, label: e.target.value })}
                />
              </label>
              <label>
                API 地址
                <input
                  required
                  type="text"
                  placeholder="https://gateway.example/v1"
                  value={gw.baseUrl}
                  onChange={(e) => {
                    const url = e.target.value;
                    const inferred = !protocolTouched ? inferProtocolFromURL(url) : null;
                    setGw((old) => ({
                      ...old,
                      baseUrl: url,
                      wireProtocol: inferred || old.wireProtocol,
                    }));
                  }}
                />
                {resolvedEndpoint && (
                  <small className="endpoint-preview">
                    实际请求：POST {resolvedEndpoint}
                    {gw.baseUrl.trim().endsWith('#') ? '（已锁定精确路径）' : ''}
                  </small>
                )}
              </label>
              <label>
                API 协议
                <select
                  aria-label="API 协议"
                  value={gw.wireProtocol}
                  onChange={(e) => {
                    setProtocolTouched(true);
                    setGw({ ...gw, wireProtocol: e.target.value as WireProtocol });
                  }}
                >
                  {wireProtocols.map((w) => (
                    <option key={w} value={w}>
                      {wireProtocolLabels[w]}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          <label>
            API 密钥
            <input
              type="password"
              autoComplete="off"
              placeholder={
                gw.allowEmptyKey
                  ? '免密钥连接已启用（如有密钥仍可填写）'
                  : activePreset?.envHint
                  ? `输入 API 密钥（如 ${activePreset.envHint}）`
                  : '输入 API 密钥'
              }
              value={gw.key}
              onChange={(e) => setGw({ ...gw, key: e.target.value })}
            />
          </label>

          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={gw.allowEmptyKey}
              onChange={(e) => setGw({ ...gw, allowEmptyKey: e.target.checked })}
            />
            <span>内网 / 本地免密钥网关（允许不填 API 密钥直接连接）</span>
          </label>

          <details className="email-binding">
            <summary>自定义设置（接口地址覆盖、请求头与执行器）</summary>
            {tab === 'preset' && (
              <>
                <label>
                  API 地址
                  <input
                    type="text"
                    placeholder={activePreset?.baseUrl || 'https://...'}
                    value={gw.baseUrl}
                    onChange={(e) => setGw({ ...gw, baseUrl: e.target.value })}
                  />
                  {resolvedEndpoint && (
                    <small className="endpoint-preview">实际请求：POST {resolvedEndpoint}</small>
                  )}
                </label>
                <label>
                  API 协议
                  <select
                    value={gw.wireProtocol}
                    onChange={(e) =>
                      setGw({ ...gw, wireProtocol: e.target.value as WireProtocol })
                    }
                  >
                    {wireProtocols.map((w) => (
                      <option key={w} value={w}>
                        {wireProtocolLabels[w]}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label>
              自定义请求头（可选，每行一项 Header: Value）
              <textarea
                rows={2}
                placeholder={'X-Company-Gateway: dev\nCF-Access-Client-Id: ...'}
                value={gw.customHeaders}
                onChange={(e) => setGw({ ...gw, customHeaders: e.target.value })}
              />
            </label>
            <label>
              任务执行器
              <select
                value={gw.runtimeMode}
                onChange={(e) => setGw({ ...gw, runtimeMode: e.target.value as RuntimeMode })}
              >
                <option value="builtin">内置原生执行器（推荐 · 零外部 CLI 依赖）</option>
                <option value="cli">复用本机 CLI（Anthropic 走 Claude Code / OpenAI 走 Codex）</option>
              </select>
            </label>
          </details>

          <ModelCatalogSection
            presetId={tab === 'preset' ? gw.presetId : undefined}
            baseUrl={gw.baseUrl}
            wireProtocol={gw.wireProtocol}
            apiKey={gw.key}
            customHeaders={gw.customHeaders}
            model={gw.model}
            catalog={gw.modelCatalog}
            disabled={f.busy}
            onChange={(nextModel, nextCatalog) =>
              setGw((old) => ({ ...old, model: nextModel, modelCatalog: nextCatalog }))
            }
            onError={f.setError}
            onFeedback={setFeedback}
          />

          {projectCount > 0 && (
            <label>
              加入现有 {projectCount} 个本地项目的接手顺序
              <select
                value={gw.joinProjects}
                onChange={(e) =>
                  setGw({ ...gw, joinProjects: e.target.value as GatewayDraft['joinProjects'] })
                }
              >
                <option value="append">排在队尾作为兜底接手（推荐）</option>
                <option value="prepend">排在首位作为主力执行</option>
                <option value="">暂不自动加入项目路由</option>
              </select>
            </label>
          )}

          {feedback && !f.error && (
            <p role="status" className="test-feedback">
              {feedback}
            </p>
          )}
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
              保存连接
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function AccountForm({
  account: a,
  presets,
  close,
  onChange,
  onSelectAccount,
  projectCount,
}: {
  account: Account;
  presets: GatewayPreset[];
  close: () => void;
  onChange: () => void;
  onSelectAccount?: (id: string) => Promise<void>;
  projectCount: number;
}) {
  const [id, setId] = useState(a.identity),
    [key, setKey] = useState(''),
    [feedback, setFeedback] = useState(''),
    [name, setName] = useState(a.label),
    [removing, setRemoving] = useState(false),
    [clearingKey, setClearingKey] = useState(false),
    [sources, setSources] = useState<DesktopUsageOption[]>([]);

  const [gw, setGw] = useState<GatewayDraft>(() => ({
    mode: a.gatewayMode === 'preset' ? 'preset' : 'custom',
    presetId: a.presetId || (presets[0]?.id ?? ''),
    label: a.label,
    baseUrl: a.baseUrl,
    wireProtocol: (a.wireProtocol || 'openai-chat') as WireProtocol,
    key: '',
    allowEmptyKey: a.allowEmptyKey,
    customHeaders: a.customHeaders || '',
    runtimeMode: a.runtimeMode || 'builtin',
    model: a.model,
    modelCatalog: a.modelCatalog || [],
    joinProjects: '',
  }));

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
              : '已核对连接，网关状态正常。'
            : result.detail,
        );
      } else {
        const res = await call<unknown>({ type, accountId: a.id });
        setFeedback(typeof res === 'string' ? res : '设置已保存');
      }
      onChange();
    });

  const activePreset = presets.find((p) => p.id === gw.presetId);
  const resolvedEndpoint = previewEndpoint(gw.baseUrl, gw.wireProtocol, gw.model);

  return (
    <Modal title={a.label + ' 账号设置'} close={close}>
      <div className="account-identity">
        <Mark provider={a.provider} />
        <span>
          <strong>
            {a.provider === 'gateway' ? a.label : a.identity || a.label}{' '}
            {a.provider === 'gateway' && (
              <span className="tag">
                {a.gatewayMode === 'preset' ? activePreset?.name || a.presetId : '自定义'}
              </span>
            )}
          </strong>
          <small>{a.detail || '首次使用前请核对连接'}</small>
        </span>
        <AccountBadge a={a} />
      </div>

      {a.provider === 'gateway' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            f.run(async () => {
              await call({
                type: 'account.gateway',
                accountId: a.id,
                gatewayMode: gw.mode,
                presetId: gw.presetId,
                baseUrl: gw.baseUrl,
                wireProtocol: gw.wireProtocol,
                model: gw.model,
                modelCatalog: gw.modelCatalog,
                runtimeMode: gw.runtimeMode,
                allowEmptyKey: gw.allowEmptyKey,
                customHeaders: gw.customHeaders,
                key: gw.key || undefined,
              });
              setGw((old) => ({ ...old, key: '' }));
              setClearingKey(false);
              setFeedback('接口配置已保存并完成核对');
              onChange();
            });
          }}
        >
          <div className="mode-seg" role="tablist" aria-label="模型提供商模式">
            <button
              type="button"
              role="tab"
              aria-selected={gw.mode === 'preset'}
              className={gw.mode === 'preset' ? 'active' : ''}
              onClick={() => {
                const p = presets.find((x) => x.id === gw.presetId) || presets[0];
                setGw((old) => ({
                  ...old,
                  mode: 'preset',
                  presetId: p?.id || 'openrouter',
                  baseUrl: old.baseUrl || p?.baseUrl || '',
                  wireProtocol: p?.wireProtocol || old.wireProtocol,
                }));
              }}
            >
              第三方模型提供商
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={gw.mode === 'custom'}
              className={gw.mode === 'custom' ? 'active' : ''}
              onClick={() => setGw((old) => ({ ...old, mode: 'custom' }))}
            >
              自定义模型 API
            </button>
          </div>

          {gw.mode === 'preset' ? (
            <label>
              提供商
              <select
                value={gw.presetId}
                onChange={(e) => {
                  const p = presets.find((x) => x.id === e.target.value);
                  if (p) {
                    setGw((old) => ({
                      ...old,
                      presetId: p.id,
                      baseUrl: p.baseUrl,
                      wireProtocol: p.wireProtocol,
                      allowEmptyKey: Boolean(p.allowEmptyKey),
                      modelCatalog: old.modelCatalog.length
                        ? old.modelCatalog
                        : [...(p.defaultModels || [])],
                      model: old.model || p.defaultModels?.[0] || '',
                    }));
                  }
                }}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} · {p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Provider ID（可选）
              <input
                maxLength={48}
                placeholder="acme-gateway"
                value={gw.presetId}
                onChange={(e) => setGw({ ...gw, presetId: e.target.value })}
              />
            </label>
          )}

          <label>
            API 地址
            <input
              required
              type="text"
              placeholder="https://gateway.example/v1"
              value={gw.baseUrl}
              onChange={(e) => setGw({ ...gw, baseUrl: e.target.value })}
            />
            {resolvedEndpoint && (
              <small className="endpoint-preview">
                实际请求：POST {resolvedEndpoint}
                {gw.baseUrl.trim().endsWith('#') ? '（已锁定精确路径）' : ''}
              </small>
            )}
          </label>

          <label>
            API 协议
            <select
              value={gw.wireProtocol}
              onChange={(e) => setGw({ ...gw, wireProtocol: e.target.value as WireProtocol })}
            >
              {wireProtocols.map((w) => (
                <option key={w} value={w}>
                  {wireProtocolLabels[w]}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span className="label-row">
              <span>
                API 密钥{' '}
                {a.hasKey && <small className="muted">（已存入系统凭据库，留空保持不变）</small>}
              </span>
              {a.hasKey && !clearingKey && (
                <button
                  type="button"
                  className="text danger-text"
                  onClick={() => setClearingKey(true)}
                >
                  清除已存密钥
                </button>
              )}
            </span>
            <input
              type="password"
              autoComplete="off"
              placeholder={a.hasKey ? '输入新密钥以替换现有密钥' : '输入 API 密钥'}
              value={gw.key}
              onChange={(e) => setGw({ ...gw, key: e.target.value })}
            />
          </label>

          {clearingKey && (
            <div className="actions">
              <small className="muted">确定从系统凭据库删除该账号的 API 密钥？</small>
              <button
                type="button"
                className="danger"
                disabled={f.busy}
                onClick={() =>
                  f.run(async () => {
                    await call({
                      type: 'account.gateway',
                      accountId: a.id,
                      gatewayMode: gw.mode,
                      presetId: gw.presetId,
                      baseUrl: gw.baseUrl,
                      wireProtocol: gw.wireProtocol,
                      model: gw.model,
                      modelCatalog: gw.modelCatalog,
                      runtimeMode: gw.runtimeMode,
                      allowEmptyKey: gw.allowEmptyKey,
                      customHeaders: gw.customHeaders,
                      clearKey: true,
                    });
                    setClearingKey(false);
                    setFeedback('已从系统凭据库清除 API 密钥');
                    onChange();
                  })
                }
              >
                确认清除密钥
              </button>
              <button type="button" className="text" onClick={() => setClearingKey(false)}>
                取消
              </button>
            </div>
          )}

          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={gw.allowEmptyKey}
              onChange={(e) => setGw({ ...gw, allowEmptyKey: e.target.checked })}
            />
            <span>内网 / 本地免密钥网关（允许不配置 API 密钥）</span>
          </label>

          <details className="email-binding">
            <summary>高级设置（自定义请求头与执行器模式）</summary>
            <label>
              自定义请求头（可选，每行一项 Header: Value）
              <textarea
                rows={2}
                placeholder={'X-Company-Gateway: dev\nCF-Access-Client-Id: ...'}
                value={gw.customHeaders}
                onChange={(e) => setGw({ ...gw, customHeaders: e.target.value })}
              />
            </label>
            <label>
              任务执行器
              <select
                value={gw.runtimeMode}
                onChange={(e) => setGw({ ...gw, runtimeMode: e.target.value as RuntimeMode })}
              >
                <option value="builtin">内置原生执行器（推荐 · 零外部依赖）</option>
                <option value="cli">复用本机 CLI（Anthropic 走 Claude Code / OpenAI 走 Codex）</option>
              </select>
            </label>
          </details>

          <ModelCatalogSection
            accountId={a.id}
            presetId={gw.mode === 'preset' ? gw.presetId : undefined}
            baseUrl={gw.baseUrl}
            wireProtocol={gw.wireProtocol}
            apiKey={gw.key}
            customHeaders={gw.customHeaders}
            model={gw.model}
            catalog={gw.modelCatalog}
            disabled={f.busy}
            onChange={(nextModel, nextCatalog) =>
              setGw((old) => ({ ...old, model: nextModel, modelCatalog: nextCatalog }))
            }
            onError={f.setError}
            onFeedback={setFeedback}
          />

          <div className="actions">
            <button className="primary" disabled={f.busy}>
              <Check size={15} />
              保存网关配置
            </button>
            {gw.runtimeMode === 'cli' && (
              <button type="button" disabled={f.busy} onClick={() => act('account.executable')}>
                选择本机 CLI 执行器
              </button>
            )}
            <button type="button" disabled={f.busy} onClick={() => act('account.refresh')}>
              <RefreshCw size={15} />
              核对连接与余额
            </button>
          </div>
          {a.executable && gw.runtimeMode === 'cli' && <p className="path">{a.executable}</p>}
        </form>
      ) : (
        <>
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
            ((a.provider === 'deepseek' && a.connection === 'native') ||
              a.provider === 'claude') && (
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
        </>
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
            : a.quotaSource
            ? a.quotaSource
            : a.provider === 'gemini'
            ? 'Antigravity CLI'
            : a.provider === 'codex'
            ? 'Codex 官方额度'
            : '开放平台余额'}{' '}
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
          正在核对连接…
        </p>
      )}
      {f.error && (
        <p className="error" role="alert">
          {f.error}
        </p>
      )}
      {feedback && !f.error && (
        <p role="status" className="test-feedback">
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
        {a.provider === 'gateway' && (
          <div className="clone-actions">
            <small className="muted">快速派生同网关卡片（用于多 Key 轮换或备用模型接手）：</small>
            <div className="actions">
              <button
                type="button"
                disabled={f.busy}
                onClick={() =>
                  f.run(async () => {
                    const newId = await call<string>({
                      type: 'account.clone',
                      accountId: a.id,
                      copyKey: false,
                    });
                    if (onSelectAccount) await onSelectAccount(newId);
                    else onChange();
                  })
                }
              >
                <Copy size={14} />
                复制配置（填新密钥）
              </button>
              {a.hasKey && (
                <button
                  type="button"
                  disabled={f.busy}
                  onClick={() =>
                    f.run(async () => {
                      const newId = await call<string>({
                        type: 'account.clone',
                        accountId: a.id,
                        copyKey: true,
                      });
                      if (onSelectAccount) await onSelectAccount(newId);
                      else onChange();
                    })
                  }
                >
                  <Copy size={14} />
                  复制配置与密钥（切备用模型）
                </button>
              )}
            </div>
          </div>
        )}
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
