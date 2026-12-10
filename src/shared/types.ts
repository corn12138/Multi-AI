export const providers = ['codex', 'claude', 'gemini', 'deepseek', 'gateway'] as const;
export type Provider = (typeof providers)[number];
export type WireProtocol = 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini';
export type GatewayMode = '' | 'preset' | 'custom';
export type RuntimeMode = 'builtin' | 'cli';
export interface GatewayPreset {
  id: string;
  name: string;
  baseUrl: string;
  wireProtocol: WireProtocol;
  envHint?: string;
  allowEmptyKey?: boolean;
  defaultModels?: string[];
}
export type AccountState =
  | 'unknown'
  | 'ready'
  | 'login'
  | 'mismatch'
  | 'missing'
  | 'offline'
  | 'desktop'
  | 'local';
export type TaskState =
  | 'draft'
  | 'running'
  | 'waiting'
  | 'attention'
  | 'paused'
  | 'review'
  | 'done'
  | 'desktop';
export type EventKind =
  | 'request'
  | 'note'
  | 'message'
  | 'tool_start'
  | 'tool_end'
  | 'approval'
  | 'handoff'
  | 'system'
  | 'review';
export interface Bucket {
  label: string;
  remaining: number | null;
  reset: number | null;
  unit: '%' | 'CNY' | 'USD' | '次';
  blocksAccount?: boolean;
}
export interface Account {
  id: string;
  provider: Provider;
  label: string;
  state: AccountState;
  identity: string;
  connection: 'native' | 'api';
  profile: string;
  executable: string;
  detail: string;
  buckets: Bucket[];
  observed: number | null;
  localProfile: boolean;
  desktopOrg: string;
  nativeSubject: string;
  quotaSource: '' | 'claude-desktop' | 'claude-code' | 'harness' | string;
  quotaStale: boolean;
  cooling: boolean;
  cooldownUntil: number | null;
  gatewayMode: GatewayMode;
  presetId: string;
  baseUrl: string;
  wireProtocol: '' | WireProtocol;
  model: string;
  modelCatalog: string[];
  runtimeMode: RuntimeMode;
  allowEmptyKey: boolean;
  hasKey: boolean;
  customHeaders: string;
  /** When Multi-AI last asked the provider, apart from `observed`, the provider's own reading time. */
  checked: number | null;
  checkResult: '' | 'new' | 'failed' | 'offline' | 'same';
  checkDetail: string;
}
export interface GatewayTestResult {
  latencyMs: number;
  endpoint: string;
  model: string;
  reply: string;
}
export interface DesktopUsageOption {
  key: string;
  observed: number;
  owner: string | null;
}
export interface Project {
  id: string;
  name: string;
  path: string;
  root: string;
  route: string[];
  preview: RoutePreview;
  created: number;
  syncing: boolean;
  checked: number | null;
  syncIssue: string | null;
}
export interface RouteSkip {
  accountId: string;
  account: string;
  /** metered | cooling | state:<AccountState> */
  code: string;
  detail: string;
  until: number | null;
}
export type RoutePreview =
  | { mode: 'empty' }
  | { mode: 'waiting'; reason: string; wake?: number; skipped?: RouteSkip[] | null }
  | {
      mode: 'auto' | 'verify' | 'desktop';
      accountId: string;
      account: string;
      reason: string;
      skipped?: RouteSkip[] | null;
      position?: number;
    };
export interface SearchHit {
  chatId: string;
  pos: number;
  origin: number;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  account: string;
}
export interface Conversation {
  id: string;
  projectId: string;
  source: Provider | 'local';
  messageVersion: string;
  title: string;
  updated: number;
  pinned: boolean;
  archived: boolean;
  issue: string;
  taskId: string | null;
  state: TaskState | null;
  reason: string | null;
  wake: number | null;
}
export interface MessageCursor {
  at: number;
  origin: number;
  pos: number;
}
export interface PluginSkillItem {
  name: string;
  description: string;
  path: string;
}
export interface PluginCommandItem {
  slash: string;
  name: string;
  description: string;
  path: string;
  ecosystem: string;
  pluginName: string;
}
export interface PluginRuleItem {
  name: string;
  trigger: string;
  path: string;
}
export interface PluginMCPItem {
  name: string;
  transport: 'stdio' | 'http';
  target: string;
  envKeys?: string[];
}
export type PluginEcosystem = 'codex' | 'claude' | 'gemini' | 'agents' | 'workspace' | 'custom';
export interface PluginBundle {
  key: string;
  name: string;
  displayName: string;
  description: string;
  version?: string;
  ecosystem: PluginEcosystem;
  kind: 'plugin' | 'skill' | 'mcp' | 'commands';
  rootPath: string;
  removable: boolean;
  enabled: boolean;
  defaultDisabled?: boolean;
  skills?: PluginSkillItem[];
  commands?: PluginCommandItem[];
  rules?: PluginRuleItem[];
  mcpServers?: PluginMCPItem[];
}
export interface SlashSuggestion {
  slash: string;
  kind: 'command' | 'skill';
  ecosystem: string;
  description: string;
}
export interface PluginListResponse {
  bundles: PluginBundle[];
  slashes: SlashSuggestion[];
}
export interface AttachmentItem {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'pdf' | 'text' | 'binary';
  previewUrl?: string;
}
export interface ChatMessage extends MessageCursor {
  role: 'user' | 'assistant' | 'note' | 'handoff';
  text: string;
  account: string;
  attachments?: AttachmentItem[];
}
export interface MessagePage {
  messages: ChatMessage[];
  more: boolean;
}
export interface Task {
  id: string;
  projectId: string;
  title: string;
  goal: string;
  acceptance: string;
  state: TaskState;
  reason: string;
  wake: number | null;
  created: number;
  updated: number;
}
export interface Run {
  id: string;
  taskId: string;
  accountId: string;
  accountLabel: string;
  nativeId: string;
  pid: number | null;
  started: number;
  ended: number | null;
  outcome: string;
}
export interface Entry {
  id: number;
  taskId: string;
  runId: string | null;
  kind: EventKind;
  text: string;
  ref: string;
  at: number;
  attachments?: AttachmentItem[];
}
export interface HistoryItem {
  key: string;
  source: Provider;
  title: string;
  time: number;
  selected?: boolean;
}
export interface Change {
  path: string;
  type: '新增' | '修改' | '删除';
  patch: string;
}
export interface Permission {
  id: string;
  taskId: string;
  title: string;
  description: string;
}
export interface Snapshot {
  accounts: Account[];
  presets: GatewayPreset[];
  projects: Project[];
  conversations: Conversation[];
  tasks: Task[];
  approvals: Permission[];
}
export interface TaskDetail {
  task: Task;
  runs: Run[];
  events: Entry[];
  changes: Change[];
  baselineCount: number;
  unresolved: Entry[];
  startChanges: string[];
}
export type Action =
  | { type: 'state' }
  | { type: 'project.open' }
  | { type: 'project.sync' | 'project.hide' | 'chat.create'; projectId: string }
  | { type: 'project.rename'; projectId: string; title: string }
  | { type: 'chat.messages'; chatId: string; before?: MessageCursor }
  | { type: 'chat.send'; chatId: string; requestId: string; text: string; attachments?: string[] }
  | { type: 'chat.rename'; chatId: string; title: string }
  | { type: 'chat.search'; query: string }
  | { type: 'chat.pin' | 'chat.archive'; chatId: string; value: boolean }
  | { type: 'project.route'; projectId: string; route: string[] }
  | { type: 'history.list'; projectId: string }
  | { type: 'history.import'; projectId: string; keys: string[] }
  | {
      type: 'task.create';
      projectId: string;
      title: string;
      goal: string;
      acceptance: string;
      attachments?: string[];
    }
  | { type: 'task.detail' | 'task.start' | 'task.pause' | 'task.accept'; taskId: string }
  | {
      type: 'task.revise' | 'task.note' | 'task.reconcile';
      taskId: string;
      text: string;
      attachments?: string[];
    }
  | { type: 'attachment.stage'; name: string; mime: string; data: string }
  | { type: 'attachment.pick' }
  | { type: 'attachment.get'; attachmentId: string }
  | { type: 'plugin.list'; projectId?: string }
  | { type: 'plugin.toggle'; pluginKey: string; enabled: boolean }
  | { type: 'plugin.import' }
  | { type: 'plugin.removeRoot'; path: string }
  | { type: 'task.desktop'; taskId: string; accountId?: string }
  | { type: 'task.desktopReturn'; taskId: string; text: string; complete: boolean }
  | { type: 'account.openDesktop'; accountId: string }
  | {
      type: 'account.add';
      provider: Provider;
      label: string;
      connection: 'native' | 'api';
      gatewayMode?: 'preset' | 'custom';
      presetId?: string;
      baseUrl?: string;
      wireProtocol?: WireProtocol;
      model?: string;
      modelCatalog?: string[];
      runtimeMode?: RuntimeMode;
      allowEmptyKey?: boolean;
      customHeaders?: string;
      joinProjects?: '' | 'append' | 'prepend';
      key?: string;
    }
  | {
      type: 'account.gateway';
      accountId: string;
      gatewayMode: 'preset' | 'custom';
      presetId: string;
      baseUrl: string;
      wireProtocol: WireProtocol;
      model: string;
      modelCatalog: string[];
      runtimeMode: RuntimeMode;
      allowEmptyKey: boolean;
      customHeaders?: string;
      key?: string;
      clearKey?: boolean;
    }
  | {
      type: 'account.clone';
      accountId: string;
      copyKey?: boolean;
    }
  | {
      type: 'account.selectModel';
      accountId: string;
      model: string;
    }
  | {
      type: 'account.test';
      accountId?: string;
      presetId?: string;
      baseUrl: string;
      wireProtocol: WireProtocol;
      model: string;
      customHeaders?: string;
      key?: string;
    }
  | {
      type: 'account.models';
      accountId?: string;
      presetId?: string;
      baseUrl: string;
      wireProtocol: WireProtocol;
      customHeaders?: string;
      key?: string;
    }
  | { type: 'account.rename'; accountId: string; label: string }
  | { type: 'account.remove' | 'account.desktopSources'; accountId: string }
  | { type: 'account.desktopSource'; accountId: string; key: string }
  | { type: 'account.mode'; accountId: string; connection: 'native' | 'api' }
  | { type: 'approval'; id: string; allow: boolean }
  | {
      type: 'account.refresh' | 'account.login' | 'account.profile' | 'account.executable';
      accountId: string;
    }
  | { type: 'account.key'; accountId: string; key: string }
  | { type: 'account.bind'; accountId: string; identity: string };
export interface DesktopAPI {
  call<T>(action: Action): Promise<T>;
  subscribe(listener: () => void): () => void;
}
export const wireProtocolLabels: Record<WireProtocol, string> = {
  'openai-chat': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  anthropic: 'Anthropic Messages',
  gemini: 'Google Gemini',
};
