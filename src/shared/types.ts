export const providers = ['codex', 'claude', 'gemini', 'deepseek'] as const;
export type Provider = (typeof providers)[number];
export type AccountState =
  | 'unknown'
  | 'ready'
  | 'login'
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
  quotaSource: '' | 'claude-desktop' | 'claude-code' | 'harness';
  quotaStale: boolean;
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
  created: number;
  syncing: boolean;
  checked: number | null;
  syncIssue: string | null;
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
}
export interface MessageCursor {
  at: number;
  origin: number;
  pos: number;
}
export interface ChatMessage extends MessageCursor {
  role: 'user' | 'assistant' | 'note';
  text: string;
  account: string;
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
  | { type: 'chat.send'; chatId: string; requestId: string; text: string }
  | { type: 'chat.rename'; chatId: string; title: string }
  | { type: 'chat.pin' | 'chat.archive'; chatId: string; value: boolean }
  | { type: 'project.route'; projectId: string; route: string[] }
  | { type: 'history.list'; projectId: string }
  | { type: 'history.import'; projectId: string; keys: string[] }
  | { type: 'task.create'; projectId: string; title: string; goal: string; acceptance: string }
  | { type: 'task.detail' | 'task.start' | 'task.pause' | 'task.accept'; taskId: string }
  | { type: 'task.revise' | 'task.note' | 'task.reconcile'; taskId: string; text: string }
  | { type: 'task.desktop'; taskId: string; accountId?: string }
  | { type: 'task.desktopReturn'; taskId: string; text: string; complete: boolean }
  | { type: 'account.openDesktop'; accountId: string }
  | { type: 'account.add'; provider: Provider; label: string; connection: 'native' | 'api' }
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
export const stateLabels: Record<TaskState, string> = {
  draft: '待开始',
  running: '开发中',
  waiting: '等待额度',
  attention: '待处理',
  paused: '已暂停',
  review: '待验收',
  done: '已完成',
  desktop: '桌面接手中',
};
export const providerLabels: Record<Provider, string> = {
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
};
