import type { Entry, RoutePreview, Snapshot } from '../shared/types';
import { L } from './i18n';

/**
 * The core writes account states, task reasons and errors in Chinese, and stores many of them, so
 * English is produced here at display time: text saved before a language switch reads right too.
 * Core strings are often built by joining a label with a phrase ("Codex A 可用额度已耗尽，正在核对
 * 下一接手账号"), so phrases are replaced inside the text, longest first, not matched whole.
 */
const phrases: [string, string][] = [
  // Accounts and quota
  ['当前官方登录与卡片绑定身份不符，请切换账号后重新核对', 'The signed-in account differs from the one this card is for. Switch accounts and check again'],
  ['执行时登录验证失败，请重新核对', 'Sign-in failed during a run. Check the account again'],
  ['未能确认当前登录身份，请重新核对', "Couldn't confirm the signed-in identity. Check again"],
  ['已打开官方登录，工作台会自动核对连接。', 'Sign-in opened. The workbench checks the connection on its own.'],
  ['桌面端可接手任务，后台运行需 Claude Code 授权', 'The desktop app can take over tasks; background runs need Claude Code access'],
  ['Harness 执行器可用，本次未取得平台余额', 'Harness runner available; no balance this time'],
  ['所选 Claude Desktop 账号正在额度冷却中', 'The selected Claude Desktop account is cooling down'],
  ['本机未找到已核对的 Claude Desktop 账号', 'No verified Claude Desktop account on this computer'],
  ['请选择当前已核对的 Claude Desktop 账号', 'Choose a verified Claude Desktop account'],
  ['请在本机选择可用的桌面用量记录', 'Choose a desktop usage record on this computer'],
  ['请在 Claude Desktop 核对当前组织', 'Confirm the organization in Claude Desktop'],
  ['已核对 Harness 平台账号与钱包', 'Harness account and wallet verified'],
  ['账号配置已更改，等待重新核对', 'account settings changed; waiting for a new check'],
  ['此账号正在执行任务，请先暂停任务或回传桌面结果', 'This account is running a task. Pause it or hand back the desktop result first'],
  ['这个身份已绑定其他账号', 'This identity is already linked to another account'],
  ['此登录目录已绑定其他账号', 'This sign-in folder is linked to another account'],
  ['桌面记录已绑定其他账号', 'This desktop record is linked to another account'],
  ['请使用 ChatGPT 账号登录此配置目录', 'Sign in to this profile with a ChatGPT account'],
  ['请使用此账号的独立登录入口', "Use this account's own sign-in"],
  ['请登录此账号的 Antigravity CLI', "Sign in to this account's Antigravity CLI"],
  ['请登录官方 Claude Code 订阅', 'Sign in to a Claude Code subscription'],
  ['采集期间 Google 登录已切换', 'The Google sign-in changed during the reading'],
  ['采集期间登录已切换', 'The sign-in changed during the reading'],
  ['暂未取得当前 Google 邮箱', 'No Google email yet'],
  ['等待核对官方身份', 'Waiting to verify the identity'],
  ['需要核对账号连接', 'Check the account connection'],
  ['请核对账号连接与额度', 'Check the account connection and quota'],
  ['Claude 登录身份不符', 'Claude sign-in identity mismatch'],
  ['运行时登录身份不符', 'Signed-in identity changed during the run'],
  ['登录身份需要重新核对', 'sign-in needs checking again'],
  ['Antigravity · 已核对身份', 'Antigravity · identity verified'],
  ['Harness 平台账号待登录', 'Harness account needs sign-in'],
  ['Harness ACP 版本不兼容', 'Harness ACP version is not compatible'],
  ['可通过 Claude Desktop 接手任务', 'Can take over tasks through Claude Desktop'],
  ['已连接开放平台', 'Connected to the platform'],
  ['本次未取得新额度', 'no new reading this time'],
  ['项目尚未启用此付费 API', 'this project has not opted in to this metered API'],
  ['可用额度已耗尽', 'is out of quota'],
  ['额度冷却中', 'is cooling down'],
  ['正在执行', 'is working'],
  ['正在核对下一接手账号', 'checking the next account'],
  ['Claude 客户端未提供请求的数据', "The Claude client didn't return the requested data"],
  ['无法访问工作台钥匙串', "Can't reach the workbench keychain"],
  ['连接已移除，凭据清理将在下次启动时重试', 'Connection removed; credential cleanup will retry at next launch'],
  ['已有同名账号', 'An account with this name already exists'],
  ['账号不存在', 'Account not found'],
  ['账号名称需要 1 至 64 个字符', 'Account name must be 1 to 64 characters'],
  ['每家订阅服务请选择一个身份', 'Choose one identity per subscription service'],
  ['同一账号不能重复加入接手顺序', "An account can't be in the handoff order twice"],
  ['请至少启用一个接手账号', 'Turn on at least one handoff account'],
  ['已登录', 'Signed in'],
  // Tasks and runs
  ['等待手动接手，请在 Claude Desktop 确认项目并发送，完成后回传结果', 'is waiting for you in Claude Desktop: confirm the project, send, then hand back the result'],
  ['上一次运行中断，请核对旧进程与当前改动', 'The last run was interrupted. Check the old process and the current changes'],
  ['旧执行器仍在运行，请先核对并结束旧进程', 'An old runner is still running. Check and stop it first'],
  ['工具操作缺少结束结果，请核对后继续', 'A tool action has no result. Check it, then continue'],
  ['执行结束，等待核对改动与验收条件', 'Run finished; waiting for the changes and acceptance checks to be reviewed'],
  ['等待查看改动和验证结果', 'Waiting for you to review the changes and checks'],
  ['请先结束当前轮次，或在执行记录中核对中断状态', 'Finish the current turn first, or check the interrupted run in the log'],
  ['请先核对中断状态并记录结果', 'Check the interrupted run and record the result first'],
  ['任务正在运行，请在任务结束或暂停后安装更新', 'A task is running. Install the update after it finishes or is paused'],
  ['工作台正在安装更新，请在重启后继续', 'The workbench is installing an update. Continue after the restart'],
  ['本轮工具调用步数已达上限（32 步），请拆分子任务或继续指令', 'This turn reached the 32-step tool limit. Split the task or send a follow-up'],
  ['请填写任务名称、目标和验收条件', 'Fill in the task name, goal and acceptance checks'],
  ['打开 Claude Desktop 失败，请核对桌面状态', "Couldn't open Claude Desktop. Check the desktop app"],
  ['未找到所选本机 CLI 执行器，请安装或切换为内置执行器', "The selected local CLI runner wasn't found. Install it or switch to the built-in runner"],
  ['未找到官方执行器，请选择可执行文件', "The official runner wasn't found. Choose its executable"],
  ['官方执行器在确认结果前退出', 'The official runner exited before confirming the result'],
  ['请在验收页填写返工要求或添加附件', 'On the review page, describe the rework or add an attachment'],
  ['请在验收页填写返工要求', 'On the review page, describe the rework'],
  ['此数据目录已有工作台正在运行', 'Another workbench is already using this data folder'],
  ['该工作目录已有任务占用', 'Another task is using this folder'],
  ['请选择项目接手账号', "Choose this project's handoff accounts"],
  ['请先选择项目接手账号', "Choose this project's handoff accounts first"],
  ['请先处理项目中进行的任务', "Deal with this project's running tasks first"],
  ['请先处理桌面回传或验收', 'Hand back the desktop result or review it first'],
  ['请先安装或选择官方执行器', 'Install or choose the official runner first'],
  ['请先结束当前轮次', 'Finish the current turn first'],
  ['请通过返工重新打开', 'Reopen it by asking for rework'],
  ['请填写实际核对结果', 'Describe what you checked'],
  ['请填写桌面执行结果', 'Describe the desktop result'],
  ['请填写补充内容或添加附件', 'Add a note or an attachment'],
  ['任务开始前已有改动', 'There were changes before the task started'],
  ['暂停期间工作目录发生变更', 'The folder changed while paused'],
  ['任务尚未进入验收', 'The task is not ready for review yet'],
  ['任务进度已保存', 'Task progress saved'],
  ['任务不存在', 'Task not found'],
  ['已手动暂停', 'Paused by you'],
  ['已由用户验收', 'Accepted by you'],
  ['用户接受本次交付', 'You accepted this delivery'],
  ['已记录核对结果', 'Check recorded'],
  ['已记录返工要求', 'Rework recorded'],
  ['桌面结果已回传', 'Desktop result handed back'],
  ['桌面结果已处理', 'Desktop result handled'],
  ['权限请求已结束', 'Permission request ended'],
  ['已允许该操作', 'Allowed'],
  ['已拒绝该操作', 'Denied'],
  ['用户拒绝执行该命令', 'You denied this command'],
  ['用户拒绝执行', 'You denied it'],
  ['用户拒绝修改该文件', 'You denied changing this file'],
  ['用户拒绝写入该文件', 'You denied writing this file'],
  ['用户拒绝读取该文件', 'You denied reading this file'],
  ['用户拒绝访问该目录', 'You denied access to this folder'],
  ['用户拒绝访问该路径', 'You denied access to this path'],
  ['执行器请求运行命令', 'The runner asks to run a command'],
  ['执行器请求授权', 'The runner asks for permission'],
  ['Claude 请求授权', 'Claude asks for permission'],
  ['修改工作目录外的文件', 'Change a file outside the folder'],
  ['写入工作目录外的文件', 'Write a file outside the folder'],
  ['读取工作目录外的文件', 'Read a file outside the folder'],
  ['读取工作目录外的路径', 'Read a path outside the folder'],
  ['搜索工作目录外的路径', 'Search a path outside the folder'],
  ['扩展本轮权限', 'Extend this turn’s permissions'],
  ['服务暂时繁忙，稍后重试', 'The service is busy; retrying shortly'],
  ['正在准备交接上下文', 'Preparing the handoff'],
  ['正在准备调用工具', 'Preparing to call a tool'],
  ['正在接收流式回复…', 'Receiving the reply…'],
  ['正在整理本轮结果', 'Wrapping up this turn'],
  ['运行已中断', 'Run interrupted'],
  ['官方执行器不可用', 'The official runner is unavailable'],
  ['未找到官方执行器', "The official runner wasn't found"],
  ['未找到本机客户端', 'The local client was not found'],
  ['官方客户端未返回会话 ID', "The official client didn't return a session ID"],
  ['客户端输出过大', 'The client output was too large'],
  ['重新打开工作台，保留未确认操作', 'Reopened the workbench; unconfirmed actions kept'],
  ['工作台正在退出', 'The workbench is quitting'],
  ['上一条消息仍在处理中', 'The previous message is still being handled'],
  ['未知任务操作', 'Unknown task action'],
  ['未知操作', 'Unknown action'],
  ['同步未完成', 'Sync not finished'],
  ['请核对工作目录', 'Check the folder'],
  ['请核对运行状态', 'Check the run state'],
  ['返工要求', 'Rework'],
  ['用户核对', 'Your check'],
  ['内置执行器', 'Built-in runner'],
  ['本机 CLI', 'Local CLI'],
  // Chats and history
  ['原客户端的本机记录暂不可用', "The original app's local record isn't available"],
  ['原客户端的本机正文暂不可读', "The original app's local transcript can't be read"],
  ['本机记录中暂无可显示的消息', 'No messages to show in the local record'],
  ['所选会话没有可读取的公开消息', 'The selected chat has no readable messages'],
  ['所选历史归属已变化，请刷新', 'The selected history changed owner. Refresh'],
  ['历史文件不在当前登录目录', 'The history file is not in this sign-in folder'],
  ['会话记录尚未写入完整', 'The chat record is not fully written yet'],
  ['会话文件超过读取上限', 'The chat file is too large to read'],
  ['会话正文不是普通文件', 'The chat transcript is not a regular file'],
  ['会话身份已变化', 'The chat identity changed'],
  ['未找到本机对话正文', 'The local transcript was not found'],
  ['文件类型或权限已变化', 'The file type or permissions changed'],
  ['此消息标识已用于另一条消息', 'This message id is already used'],
  ['消息标识无效', 'Invalid message id'],
  ['对话标题需要 1 至 150 个字符', 'Chat title must be 1 to 150 characters'],
  ['项目名称需要 1 至 150 个字符', 'Project name must be 1 to 150 characters'],
  ['请先恢复此对话', 'Restore this chat first'],
  ['请先重新打开项目', 'Reopen the project first'],
  ['请选择项目目录', 'Choose a project folder'],
  ['对话不存在', 'Chat not found'],
  ['项目不存在', 'Project not found'],
  // Attachments
  ['请输入消息或添加附件（文本需小于 128 KB）', 'Type a message or add an attachment (text under 128 KB)'],
  ['当前模型不支持直接多模态输入，已自动切换为文件路径与文本内嵌模式', "This model can't take images or files directly, so they are sent as paths and text"],
  ['单个附件不能超过 25 MB', 'Each attachment must be under 25 MB'],
  ['所选附件已失效，请重新添加', 'The selected attachment is gone. Add it again'],
  ['附件不存在', 'Attachment not found'],
  ['附件编码无效', 'Attachment encoding is invalid'],
  ['未读取到文件数据', 'No file data was read'],
  ['无法读取所选文件', "Can't read the selected file"],
  // Gateways, models and plugins
  ['该网关疑似使用 Anthropic Messages 协议，请切换 API 协议', 'This gateway looks like it uses the Anthropic Messages protocol. Switch the API protocol'],
  ['该网关不支持 Responses 接口，请切换为 OpenAI Chat Completions', "This gateway doesn't support the Responses API. Switch to OpenAI Chat Completions"],
  ['请核对 API 地址与所选 API 协议是否匹配，或模型 ID 是否存在', 'Check that the API address matches the protocol and that the model ID exists'],
  ['网关返回了非 JSON 内容（请检查地址是否指向了网页前端而非 API 入口）', 'The gateway returned non-JSON content (check that the address points at the API, not a web page)'],
  ['接口未返回可用模型列表，请直接手动添加模型 ID', "The API didn't list models. Add a model ID by hand"],
  ['请保存 API 密钥（内网免密网关可开启免密钥连接）', 'Save an API key (internal gateways without keys can turn on keyless access)'],
  ['自定义请求头格式应为 Header-Name: Value', 'Custom headers must look like Header-Name: Value'],
  ['自定义请求头最多支持 20 项', 'Up to 20 custom headers'],
  ['Provider ID 需以小写字母开头，仅含小写字母、数字、连字符或下划线', 'Provider ID must start with a lowercase letter and use only lowercase letters, digits, hyphens or underscores'],
  ['所选目录未发现可识别的 plugin.json、SKILL.md、commands 或 .mcp.json', 'No plugin.json, SKILL.md, commands or .mcp.json found in this folder'],
  ['API 密钥鉴权未通过，请核对密钥', 'API key was rejected. Check the key'],
  ['模型目录响应不是有效的 JSON', 'The model list is not valid JSON'],
  ['账号没有公布可选的 Gemini 模型', 'This account lists no Gemini models'],
  ['订阅没有返回可用模型', 'The subscription returned no models'],
  ['仅 Gemini 支持绑定 Google 邮箱', 'Only Gemini accounts can be linked to a Google email'],
  ['仅模型 API 账号支持复制网关配置', 'Only model API accounts can copy gateway settings'],
  ['仅模型 API 账号支持直接切换模型', 'Only model API accounts can switch models directly'],
  ['请先选择或填写要测试的模型 ID', 'Choose or enter a model ID to test first'],
  ['请先选择或填写模型名称', 'Choose or enter a model name first'],
  ['请先选择要使用的模型', 'Choose a model first'],
  ['请选择或手动添加默认模型', 'Choose or add a default model'],
  ['请填写有效的 http 或 https API 地址', 'Enter a valid http or https API address'],
  ['请在凭据库中配置 API Key', 'Set the API key in the credential store'],
  ['请保存开放平台 API Key', 'Save the platform API key'],
  ['请输入有效的 API Key', 'Enter a valid API key'],
  ['请输入有效的 API 密钥', 'Enter a valid API key'],
  ['请输入有效的 Google 邮箱', 'Enter a valid Google email'],
  ['请先配置 API 地址', 'Set the API address first'],
  ['请填写 API 地址', 'Enter the API address'],
  ['请配置 API 地址', 'Set the API address'],
  ['请选择 API 连接', 'Choose an API connection'],
  ['请选择 Claude 账号', 'Choose a Claude account'],
  ['请选择 DeepSeek 连接方式', 'Choose how to connect DeepSeek'],
  ['请选择内置模型提供商', 'Choose a built-in model provider'],
  ['请选择官方可执行文件', 'Choose the official executable'],
  ['请选择官方登录目录', 'Choose the official sign-in folder'],
  ['请选择提供商类型', 'Choose a provider type'],
  ['请选择有效的 API 协议', 'Choose a valid API protocol'],
  ['请选择有效的执行器模式', 'Choose a valid runner mode'],
  ['请选择有效的插件或技能文件夹', 'Choose a valid plugin or skill folder'],
  ['请选择有效的服务和连接方式', 'Choose a valid service and connection'],
  ['请选择有效的模型', 'Choose a valid model'],
  ['请选择本机 Claude 卡片', 'Choose a local Claude card'],
  ['请选择模型 API 账号', 'Choose a model API account'],
  ['请选择要移除的导入目录', 'Choose an imported folder to remove'],
  ['无效的项目路由加入方式', 'Invalid way to add to the project route'],
  ['无效的插件标识', 'Invalid plugin id'],
  ['未知插件操作', 'Unknown plugin action'],
  ['未知附件操作', 'Unknown attachment action'],
  ['无法启动 MCP 进程', "Couldn't start the MCP process"],
  ['MCP 服务已关闭', 'The MCP server is closed'],
  ['MCP SSE 未返回有效结果', 'MCP SSE returned no valid result'],
  ['MCP JSON 解析失败', "Couldn't parse MCP JSON"],
  ['Claude Code 斜杠命令', 'Claude Code slash commands'],
  ['Gemini CLI 斜杠命令', 'Gemini CLI slash commands'],
  ['Codex 自定义命令', 'Codex custom commands'],
  ['项目本地斜杠命令', 'Project slash commands'],
  ['项目 .agents/rules 规范', 'Project .agents/rules'],
  ['技能指令', 'skill instructions'],
  ['网关连接异常', 'Gateway connection error'],
  ['自定义 API', 'Custom API'],
  ['DeepSeek 开放平台', 'DeepSeek platform'],
  ['本地 / 内网推理（Ollama · vLLM · SGLang）', 'Local / internal inference (Ollama · vLLM · SGLang)'],
  ['中转站令牌额度', 'Relay token quota'],
  ['令牌剩余额度', 'Token quota remaining'],
  ['账户余额', 'Account balance'],
  ['Moonshot 余额', 'Moonshot balance'],
  ['OpenRouter 余额', 'OpenRouter balance'],
  ['硅基流动余额', 'SiliconFlow balance'],
  ['保存修改失败', "Couldn't save changes"],
  ['读取文件失败', "Couldn't read the file"],
  ['写入失败', "Couldn't write"],
  ['读取失败', "Couldn't read"],
  ['创建目录失败', "Couldn't create the folder"],
  // Desktop shell
  ['本地调度器意外退出，请重新打开工作台', 'The local scheduler stopped unexpectedly. Reopen the workbench'],
  ['本地调度器连接已关闭', 'The connection to the local scheduler closed'],
  ['本地调度器已经关闭', 'The local scheduler is closed'],
  ['请通过软件更新入口安装', 'Install it from Check for updates'],
  ['未知窗口', 'Unknown window'],
  ['无效操作', 'Invalid action'],
];

const patterns: [RegExp, string][] = [
  [/交给 ([^\n，。]+)/g, 'Handed to $1'],
  [/服务暂时繁忙，稍后重试 (.+)/g, '$1 is busy; retrying shortly'],
  [/API 密钥鉴权失败 \(HTTP (\d+)\)，请核对密钥/g, 'API key was rejected (HTTP $1). Check the key'],
  [/API 密钥鉴权未通过 \(HTTP (\d+)\)/g, 'API key was rejected (HTTP $1)'],
  [/该网关未开放 \/models 模型列表接口 \(HTTP (\d+)\)，请直接手动添加模型 ID/g, "This gateway doesn't offer /models (HTTP $1). Add a model ID by hand"],
  [/接口已连通（发现 (\d+) 个模型），请选择默认模型/g, 'Connected ($1 models found). Choose a default model'],
  [/DeepSeek 余额查询 HTTP (\d+)/g, 'DeepSeek balance check returned HTTP $1'],
  [/网关请求失败 HTTP (\d+)/g, 'Gateway request failed with HTTP $1'],
  [/测试未通过 HTTP (\d+)/g, 'Test failed with HTTP $1'],
  [/网关返回了无法解析的响应/g, 'The gateway returned a response that could not be read'],
  [/获取可用模型失败/g, "Couldn't get the model list"],
  [/接口未返回 choices/g, 'The API returned no choices'],
  [/Gemini 接口未返回候选内容/g, 'Gemini returned no candidates'],
  [/实测连通 (\d+) ms/g, 'connected in $1 ms'],
  [/使用模型 (.+?)（(.+?) · 已挂载 (\d+) 个插件 MCP 工具）/g, 'Using model $1 ($2 · $3 plugin MCP tools)'],
  [/使用模型 (.+?)（(.+?)）/g, 'Using model $1 ($2)'],
  [/单条消息最多附加 (\d+) 个文件/g, 'Up to $1 files per message'],
  [/单次最多添加 (\d+) 个附件/g, 'Up to $1 attachments at a time'],
  [/文件「(.+?)」超过 25 MB 限制/g, '“$1” is over the 25 MB limit'],
  [/(Claude|Codex|Gemini) MCP 服务 \((.+?)\)/g, '$1 MCP server ($2)'],
  [/当前仓库 \.agents\/rules 下的 (\d+) 条规范/g, "$1 rules in this repo's .agents/rules"],
  [/当前仓库 \.claude\/commands 下的 (\d+) 条命令/g, "$1 commands in this repo's .claude/commands"],
  [/来自 (~\/\S+) 的 (\d+) 条斜杠提示词/g, '$2 slash prompts from $1'],
  [/来自 (~\/\S+) 的 (\d+) 条命令/g, '$2 commands from $1'],
  [/(\d+) 个 MCP 服务/g, '$1 MCP servers'],
  [/(\d+) 条命令/g, '$1 commands'],
  [/(\d+) 项技能/g, '$1 skills'],
  [/(\d+) 天/g, '$1 days'],
  [/(\d+) 小时/g, '$1 hours'],
  [/(\d+) 分钟/g, '$1 min'],
];

const byLength = [...phrases].sort((a, b) => b[0].length - a[0].length);
const hasChinese = /[㐀-鿿]/;

const chineseCount = (s: string) => s.match(/[\u3400-\u9fff]/g)?.length ?? 0;
/**
 * Chinese left over after a phrase matched is usually a name the user chose ("工作号 is out of
 * quota"), so the translation stands. If no phrase matched, the core's own sentence is shown whole.
 */
const fallback = (original: string, translated: string) =>
  chineseCount(translated) < chineseCount(original) ? translated : original;

export function coreText(s: string): string;
export function coreText(s: string | null | undefined): string | null | undefined;
export function coreText(s: string | null | undefined) {
  if (!s || L('zh', 'en') === 'zh' || !hasChinese.test(s)) return s;
  let out = patterns.reduce((t, [re, en]) => t.replace(re, en), s);
  for (const [zh, en] of byLength) if (out.includes(zh)) out = out.split(zh).join(en);
  out = out
    .replace(/：\s*/g, ': ')
    .replace(/，\s*/g, ', ')
    .replace(/；\s*/g, '; ')
    .replace(/。\s*/g, '. ')
    .replace(/（/g, ' (')
    .replace(/）/g, ')')
    .replace(/ {2,}/g, ' ')
    .replace(/ ([.,;:)])/g, '$1')
    .trim();
  return hasChinese.test(out) ? fallback(s, out) : out;
}

/**
 * A timeline entry, translating only what the core wrote. The lines after a handoff or permission
 * title hold the prompt or command, and notes and requests are the user's own words.
 */
export function eventText(e: Pick<Entry, 'kind' | 'text'>) {
  if (e.kind === 'system' || e.kind === 'review') return coreText(e.text);
  if (e.kind !== 'handoff' && e.kind !== 'approval') return e.text;
  const [title, ...rest] = e.text.split('\n');
  return [coreText(title), ...rest].join('\n');
}

function localizePreview(p: RoutePreview): RoutePreview {
  if (p.mode === 'empty') return p;
  return { ...p, reason: coreText(p.reason), skipped: p.skipped?.map((s) => ({ ...s, detail: coreText(s.detail) })) };
}

/** The snapshot with every core-written sentence passed through coreText. */
export function localize(s: Snapshot): Snapshot {
  if (L('zh', 'en') === 'zh') return s;
  return {
    ...s,
    accounts: s.accounts.map((a) => ({ ...a, detail: coreText(a.detail), checkDetail: coreText(a.checkDetail) })),
    conversations: s.conversations.map((c) => ({ ...c, issue: coreText(c.issue), reason: coreText(c.reason) ?? null })),
    projects: s.projects.map((p) => ({ ...p, preview: localizePreview(p.preview) })),
    approvals: s.approvals.map((a) => ({ ...a, title: coreText(a.title) })),
    tasks: s.tasks.map((t) => ({ ...t, reason: coreText(t.reason) ?? t.reason })),
  };
}
