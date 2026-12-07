# 多账号登录和额度归属

## SubAPI 参考

公开的 Saksk-IT/SubAPI 安装说明指向 Wei-Shaw/sub2api。本次以该上游的提交 `874e1b337a0d3b2c9c476454909cec1df119e8a7` 为源码参照，同名商业服务的后端实现未知。[SubAPI 说明](https://github.com/Saksk-IT/SubAPI) · [上游版本](https://github.com/Wei-Shaw/sub2api/tree/874e1b337a0d3b2c9c476454909cec1df119e8a7)

| 场景 | Sub2API 的实现 | Multi-AI 的实现 |
| --- | --- | --- |
| 添加第二个身份 | 每个上游账号独立存储平台、认证方式、凭据、并发限制、可调度状态和重置时间。[账号模型](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/ent/schema/account.go#L69-L101) | 每张卡有永久 ID。登录、后台采集和任务子进程从这个 ID 解析同一套客户端配置。重命名保留 ID。 |
| 两个登录同时进行 | 每次 Google 授权生成自己的 session ID、state 和 PKCE verifier。回调按 session ID 找回请求并比较 state，成功后删除这次授权会话。[创建会话](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/gemini_oauth_service.go#L99-L149) · [回调核对](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/gemini_oauth_service.go#L449-L461) | 由各自的官方客户端完成 OAuth。新增的同服务身份在自己的登录目录启动。浏览器账号选择器中选定的身份由该卡片再次核对。 |
| 刷新额度 | 按账号 ID 查用量，同账号并发请求合并。Antigravity 的缓存还检查凭据摘要。[通用用量入口](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/account_usage_service.go#L550-L569) · [Antigravity 缓存](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/account_usage_service.go#L1163-L1228) | 每张卡合并进行中的刷新，记录采样来源和时间。身份变化时丢弃尚未归属的响应，旧余额按上次记录展示。 |
| 执行与继续任务 | 调度器核对候选账号的资格、申请该账号的并发名额，并将会话绑定到选定 ID。[调度器](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/openai_account_scheduler.go#L1264-L1314) | 项目接手顺序和每次运行记录都保存账号 ID。同账号可以继续原生会话，跨账号通过项目检查点交接。 |
| 多个项目遇到同一账号耗尽 | 账号本身保存限流重置时间，选中候选后会再核对可调度状态。[账号状态](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/account.go#L213-L234) | 明确耗尽后按账号 ID 保存冷却。提交运行记录时再次核对项目顺序、付费授权、身份和冷却。临时拥塞记录在当前任务，重试继续使用原账号。 |

Sub2API 在网关内管理上游账号。这款桌面工具调用本机官方客户端，因此隔离落在客户端的登录目录和启动环境。多个账号仍能访问用户为任务选定的项目目录。此处的隔离范围是账号配置和会话归属。

同一卡片改绑登录或更换独立目录后，接续会使用工作台检查点。升级前已有运行缺少可核对的登录标记，首次接续也使用检查点。可核对的新运行可以继续原生会话。

## 四家的实际数据

| 服务 | 身份及登录 | 卡片数值 |
| --- | --- | --- |
| Codex | 现有本机配置或每卡独立的 `CODEX_HOME`，由 App Server 的 `account/read` 确认身份。 | `account/rateLimits/read` 返回的窗口、剩余比例与官方重置时间。 |
| Gemini | Antigravity 的每个附加账号拥有独立的子进程主目录。该卡登录、身份核验、`agy usage --json` 与 ACP 任务共享此目录。额外的临时核验目录按卡片区分。 | 根据 CLI 返回的模型组和窗口计算剩余比例，核对采集前后的登录邮箱。官方用量命令自身没有账号字段。[Google 用量命令](https://antigravity.google/docs/cli/commands/usage) |
| Claude | 现有 Claude Desktop 用量归属于官方记录中的组织。新建 Claude Code 登录使用独立 `CLAUDE_CONFIG_DIR`。桌面交接打开本机 Claude Desktop。 | 已授权的 CLI 通过官方控制协议查询用量。桌面端读取当前安装版本的 `plan-usage-history.json`，保留其采样时间，将已用比例换算为剩余。多组织需要确认归属。桌面记录未提供的重置时间保持空白。[Claude 用量说明](https://support.claude.com/en/articles/9797557-usage-limit-best-practices) |
| DeepSeek Harness | 本机或独立的 `DSH_HOME` 同时用于执行和查钱包。工作台将只读插件临时挂到官方 ACP 进程。Harness 自行处理登录，插件只使用公开的账号资料和钱包读取方法。 | 来自 `getProfile`、`getBalance` 的已核验账号余额。各币种独立显示，总额含充值和赠金。另行选择的 API 连接查询开放平台余额。[Harness 账号服务](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/docs/subsystems/account.md) · [开放平台余额](https://api-docs.deepseek.com/api/get-user-balance) |

## 旧版工作台升级

旧版 Gemini 的两张卡共用一个登录。升级时，最近一次成功核验的卡继续绑定本机登录，其余卡保留绑定邮箱、上次额度和采样时间，并获得独立目录。第一次点该卡的「在独立目录登录」，在 Google 页面选择它绑定的邮箱。授权完成后，工作台自动核验；以后两张卡可以各自刷新。

工作台启动、及后台每五分钟核对账号，Claude Desktop 写入新的用量记录时也会更新。遇到离线或身份不一致时，保留属于原身份的上次记录。当前安装的客户端未提供读数时，显示待观测。项目任务仍按配置顺序执行，每个服务选择一个账号。

「账号与额度 → 添加账号」创建连接，卡片内的「管理账号」可改名或移除。移除会更新项目接手顺序，历史运行保留当时关联的账号。官方登录目录保留，工作台保管的对应 DeepSeek API 密钥从系统凭据库移除。
