import { useEffect, useMemo, useState } from 'react';
import {
  Blocks,
  FolderPlus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  BookOpen,
} from 'lucide-react';
import type { PluginBundle, PluginEcosystem, PluginListResponse, Project } from '../shared/types';
import { L } from './i18n';
import { call, Empty, type Guard } from './ui';

const ecosystemLabels = (): Record<PluginEcosystem, string> => ({
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  agents: L('通用 .agents', 'Shared .agents'),
  workspace: L('项目本地', 'Project'),
  custom: L('手动导入', 'Imported'),
});

const filterTabs = (): Array<{ id: 'all' | PluginEcosystem; label: string }> => [
  { id: 'all', label: L('全部', 'All') },
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: 'Claude' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'agents', label: L('通用 .agents', 'Shared .agents') },
  { id: 'workspace', label: L('项目本地', 'Project') },
  { id: 'custom', label: L('手动导入', 'Imported') },
];

export function PluginsView({
  projects,
  activeProjectId,
  tick,
  guard,
}: {
  projects: Project[];
  activeProjectId?: string;
  tick: number;
  guard: Guard;
}) {
  const [selectedProject, setSelectedProject] = useState(activeProjectId || projects[0]?.id || ''),
    [bundles, setBundles] = useState<PluginBundle[] | null>(null),
    [ecoFilter, setEcoFilter] = useState<'all' | PluginEcosystem>('all'),
    [search, setSearch] = useState(''),
    [refreshing, setRefreshing] = useState(false);

  const load = async (pid: string) => {
    const res = await call<PluginListResponse>({
      type: 'plugin.list',
      projectId: pid || undefined,
    });
    setBundles(res.bundles || []);
  };

  useEffect(() => {
    let valid = true;
    void call<PluginListResponse>({
      type: 'plugin.list',
      projectId: selectedProject || undefined,
    })
      .then((res) => {
        if (valid) setBundles(res.bundles || []);
      })
      .catch(() => {
        if (valid) setBundles([]);
      });
    return () => {
      valid = false;
    };
  }, [selectedProject, tick]);

  const stats = useMemo(() => {
    const list = bundles || [];
    const enabled = list.filter((b) => b.enabled);
    return {
      total: list.length,
      skills: enabled.reduce((n, b) => n + (b.skills?.length || 0), 0),
      commands: enabled.reduce((n, b) => n + (b.commands?.length || 0), 0),
      mcps: enabled.reduce((n, b) => n + (b.mcpServers?.length || 0), 0),
    };
  }, [bundles]);

  const visible = useMemo(() => {
    const list = bundles || [];
    const q = search.trim().toLowerCase();
    return list.filter((b) => {
      if (ecoFilter !== 'all' && b.ecosystem !== ecoFilter) return false;
      if (!q) return true;
      const hay = [
        b.displayName,
        b.name,
        b.description,
        ecosystemLabels()[b.ecosystem],
        ...(b.skills || []).map((s) => s.name + ' ' + s.description),
        ...(b.commands || []).map((c) => '/' + c.slash + ' ' + c.description),
        ...(b.mcpServers || []).map((m) => m.name + ' ' + m.target),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [bundles, ecoFilter, search]);

  const toggle = (b: PluginBundle) => {
    const next = !b.enabled;
    setBundles((prev) =>
      prev ? prev.map((x) => (x.key === b.key ? { ...x, enabled: next } : x)) : prev,
    );
    guard(async () => {
      await call({ type: 'plugin.toggle', pluginKey: b.key, enabled: next });
    });
  };

  const importFolder = () =>
    guard(async () => {
      const picked = await call<string | null>({ type: 'plugin.import' });
      if (picked) {
        await load(selectedProject);
        setEcoFilter('custom');
      }
    });

  const rescan = () =>
    guard(async () => {
      setRefreshing(true);
      try {
        await load(selectedProject);
      } finally {
        setRefreshing(false);
      }
    });

  return (
    <>
      <header className="page-heading">
        <div>
          <div className="heading-symbol">
            <Blocks size={16} />
            {L('跨生态扩展桥接', 'Extensions across tools')}
          </div>
          <h1>{L('插件与技能', 'Plugins and skills')}</h1>
        </div>
        <div className="actions">
          <button className="primary" onClick={importFolder}>
            <FolderPlus size={15} />
            {L('导入插件目录', 'Import plugin folder')}
          </button>
          <button disabled={refreshing} onClick={rescan}>
            <RefreshCw size={15} />
            {refreshing ? L('正在扫描…', 'Scanning…') : L('重新扫描', 'Scan again')}
          </button>
        </div>
      </header>
      <p className="intro">
        {L(
          '自动识别本机 Codex、Claude Code、Gemini / Antigravity、通用 .agents 以及项目目录下的插件包、SKILL.md、斜杠命令与 MCP 服务。启用后，模型网关和独立登录的账号都能使用，并可在输入框中用 / 唤起。',
          'Finds plugin bundles, SKILL.md skills, slash commands and MCP servers from Codex, Claude Code, Gemini / Antigravity, shared .agents and the project folder. Once enabled, model gateways and separately signed-in accounts can all use them, and you can call them with / in the message box.',
        )}
      </p>

      <div className="metrics">
        {(
          [
            [Blocks, L('已发现扩展包', 'Bundles found'), stats.total],
            [Sparkles, L('启用中技能', 'Skills enabled'), stats.skills],
            [Terminal, L('可用 / 命令', 'Slash commands'), stats.commands],
            [Server, L('启用 MCP 服务', 'MCP servers enabled'), stats.mcps],
          ] as const
        ).map(([G, label, count]) => (
          <div className="metric" key={label}>
            <span>
              <G size={16} />
              {label}
            </span>
            <b>{count}</b>
          </div>
        ))}
      </div>

      <div className="plugin-toolbar">
        <div className="view-tabs" role="tablist" aria-label={L('按插件生态筛选', 'Filter by tool')}>
          {filterTabs().map((t) => {
            const count =
              t.id === 'all'
                ? bundles?.length || 0
                : (bundles || []).filter((b) => b.ecosystem === t.id).length;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={ecoFilter === t.id}
                className={ecoFilter === t.id ? 'chosen' : ''}
                onClick={() => setEcoFilter(t.id)}
              >
                {t.label} <small>{count}</small>
              </button>
            );
          })}
        </div>
        <div className="plugin-toolbar-right">
          {projects.length > 0 && (
            <select
              aria-label={L('扫描的项目目录', 'Project folder to scan')}
              value={selectedProject}
              onChange={(e) => setSelectedProject(e.target.value)}
            >
              <option value="">{L('仅全局插件目录', 'Global plugin folders only')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {L('项目 · ', 'Project · ')}{p.name}
                </option>
              ))}
            </select>
          )}
          <label className="chat-search">
            <Search size={15} />
            <input
              type="search"
              value={search}
              placeholder={L('搜索插件、技能、/命令或 MCP…', 'Search plugins, skills, /commands or MCP…')}
              aria-label={L('搜索插件与技能', 'Search plugins and skills')}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>
      </div>

      {!bundles ? (
        <div className="surface">
          <Empty title={L('正在扫描本机插件与技能…', 'Scanning plugins and skills on this computer…')} />
        </div>
      ) : visible.length === 0 ? (
        <div className="surface">
          <Empty
            title={
              search || ecoFilter !== 'all'
                ? L('没有符合筛选条件的插件或技能', 'No plugins or skills match the filter')
                : L('尚未在本机发现插件或技能', 'No plugins or skills found on this computer')
            }
          >
            {L('支持导入包含', 'You can import any folder containing')} <code>.codex-plugin</code>, <code>.claude-plugin</code>,{' '}
            <code>plugin.json</code>, <code>SKILL.md</code> {L('或', 'or')} <code>.mcp.json</code>.
          </Empty>
        </div>
      ) : (
        <div className="plugin-list">
          {visible.map((b) => {
            const skillCount = b.skills?.length || 0;
            const cmdCount = b.commands?.length || 0;
            const mcpCount = b.mcpServers?.length || 0;
            const ruleCount = b.rules?.length || 0;
            const hasDetails = skillCount + cmdCount + mcpCount + ruleCount > 0;
            return (
              <article
                key={b.key}
                className={'surface plugin-card' + (b.enabled ? '' : ' disabled')}
              >
                <div className="plugin-card-main">
                  <div className="plugin-card-info">
                    <div className="plugin-card-head">
                      <span className={'eco-badge eco-' + b.ecosystem}>
                        {ecosystemLabels()[b.ecosystem]}
                      </span>
                      <strong>{b.displayName}</strong>
                      {b.version && <small className="plugin-ver">v{b.version}</small>}
                      {b.defaultDisabled && !b.enabled && (
                        <span className="tag state-waiting">{L('项目本地 MCP · 需确认启用', 'Project MCP · confirm to enable')}</span>
                      )}
                    </div>
                    <p className="plugin-desc">{b.description}</p>
                    <div className="plugin-counts">
                      {skillCount > 0 && <span>{L(skillCount + ' 项技能', skillCount + ' skills')}</span>}
                      {cmdCount > 0 && <span>{L(cmdCount + ' 条 /命令', cmdCount + ' /commands')}</span>}
                      {mcpCount > 0 && <span>{L(mcpCount + ' 个 MCP 服务', mcpCount + ' MCP servers')}</span>}
                      {ruleCount > 0 && <span>{L(ruleCount + ' 条规范', ruleCount + ' rules')}</span>}
                    </div>
                  </div>
                  <div className="plugin-card-actions">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={b.enabled}
                      className={b.enabled ? 'plugin-toggle on' : 'plugin-toggle'}
                      onClick={() => toggle(b)}
                    >
                      <i />
                      {b.enabled ? L('已启用', 'On') : L('已停用', 'Off')}
                    </button>
                    {b.removable && (
                      <button
                        type="button"
                        className="icon-button danger-text"
                        title={L('从工作台移除此导入目录（不删除磁盘原文件）', 'Remove this imported folder from the workbench (files on disk stay)')}
                        aria-label={L('移除导入插件 ', 'Remove imported plugin ') + b.displayName}
                        onClick={() =>
                          guard(async () => {
                            await call({ type: 'plugin.removeRoot', path: b.rootPath });
                            await load(selectedProject);
                          })
                        }
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                </div>

                {hasDetails && (
                  <details className="plugin-details">
                    <summary>{L('查看包含的技能、命令与 MCP 明细', 'Skills, commands and MCP servers in this bundle')}</summary>
                    <div className="plugin-detail-body">
                      {b.skills && b.skills.length > 0 && (
                        <div className="plugin-subblock">
                          <h4>
                            <Sparkles size={13} /> {L('技能（可用 /<技能名> 调用，或由模型按需加载）', 'Skills (call with /<skill-name>, or the model loads them when needed)')}
                          </h4>
                          <ul>
                            {b.skills.map((s) => (
                              <li key={s.path}>
                                <code>/{s.name}</code>
                                <span>{s.description}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {b.commands && b.commands.length > 0 && (
                        <div className="plugin-subblock">
                          <h4>
                            <Terminal size={13} /> {L('斜杠命令', 'Slash commands')}
                          </h4>
                          <ul>
                            {b.commands.map((c) => (
                              <li key={c.path}>
                                <code>/{c.slash}</code>
                                <span>{c.description}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {b.mcpServers && b.mcpServers.length > 0 && (
                        <div className="plugin-subblock">
                          <h4>
                            <Server size={13} /> {L('MCP 服务（自动挂载到内置网关与 ACP / Claude 执行器）', 'MCP servers (attached to the built-in gateway and ACP / Claude executors)')}
                          </h4>
                          <ul>
                            {b.mcpServers.map((m) => (
                              <li key={m.name}>
                                <code>{m.name}</code>
                                <span>
                                  {m.transport.toUpperCase()} · {m.target}
                                  {m.envKeys?.length ? L(' · 环境变量：', ' · Environment: ') + m.envKeys.join(', ') : ''}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {b.rules && b.rules.length > 0 && (
                        <div className="plugin-subblock">
                          <h4>
                            <BookOpen size={13} /> {L('规范指令', 'Rules')}
                          </h4>
                          <ul>
                            {b.rules.map((r) => (
                              <li key={r.path}>
                                <code>{r.name}</code>
                                <span>{L('触发方式：', 'Trigger: ')}{r.trigger}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <p className="path">{b.rootPath}</p>
                    </div>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
