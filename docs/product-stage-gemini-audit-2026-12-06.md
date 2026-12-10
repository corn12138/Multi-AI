# Multi-AI 新增功能与账号轮转盘点

2026-12-06 · 基于 `main` 的 `469d711` 和本机未提交改动。网关、附件和插件已接入桌面应用。多网关接手已跑通，付费账号的默认授权和冷却恢复各有一处可重复观察到的问题。工作区也包含上轮账号轮转改动，现有提交记录无法逐项区分作者。

## 用户现在能做什么

| 功能 | 实际操作与影响 | 验证结果 |
| --- | --- | --- |
| 模型 API 网关 | 在「账号与额度」选第三方提供商或自定义 API。提供 19 个连接预设，也可填内网地址、获取模型列表、测试对话和复制账号卡。聊天框切换模型会更新账号卡，其他共用这张卡的项目也会使用新模型。 | 在 macOS 桌面打开了两个新增入口。内置执行器的 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini 四种协议均通过本地模拟服务测试。[预设与协议](../core/gateways.go#L30) · [模型设置](../core/main.go#L304) |
| 多网关接手 | 一个项目可同时启用多个 API 账号，按用户排列的顺序使用，也能排在官方订阅前面。每家官方订阅仍选一个身份，例如同一项目只会调度选中的那张 Codex 卡。 | 在隔离项目里，首选网关 A 返回额度耗尽后，网关 B 接手并完成了同一条请求。[项目接手规则](../core/store.go#L384) · [网关错误分类](../core/gateway_agent.go#L446) |
| 图片与文件附件 | 对话、新任务、补充说明和修改要求可附文件。对话可以只发附件。支持的模型直接收图，接手模型能力不同时可保留文件上下文。 | 在 macOS 系统选取器选了一份文本，只发附件。网关收到了便签内容，窗口显示回复。SQLite 有一条请求、一条附件关联和一次成功运行。图片随接手保留的场景通过模拟测试。[附件关联](../core/attachments.go#L241) · [多模态接手测试](../core/gateway_test.go#L490) |
| 插件、技能与 MCP 工具 | 在「插件与技能」查看、导入和启停扩展。聊天框输入斜杠可选择项目命令或技能，网关执行器可调用已启用的 MCP 工具。 | 在原生窗口输入 `/review`，出现了测试项目的 `/review-summary` 命令和 `/review-note` 技能。回归测试还验证了斜杠展开及一次 HTTP MCP 工具调用。[插件发现与设置](../core/plugins.go#L681) · [工具调用测试](../core/gateway_test.go#L687) |

## 账号轮转实测

沿用项目记录的 SubAPI 上游 Sub2API 版本 `874e1b3`。该版本按账号检查过载、重置时间和额度，选中候选后还会从数据库复查。Multi-AI 已将额度冷却绑定到账号 ID，项目预览也会跳过冷却中的账号。本轮发现的缺口在于项目何时获得付费授权，以及账号恢复后调度何时重新选它。[Sub2API 账号可用性](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/account.go#L213-L234) · [Sub2API 选中后复查](https://github.com/Wei-Shaw/sub2api/blob/874e1b337a0d3b2c9c476454909cec1df119e8a7/backend/internal/service/openai_account_scheduler.go#L1264-L1314) · [本地接手预览](../core/routing.go#L138)

| 场景 | 观察结果 | 通过条件 |
| --- | --- | --- |
| 只有 API 账号，打开一个新项目 | 两张测试卡创建时都选了不加入现有项目。打开新项目后，首次发送前已出现 2 条路由和 2 条付费授权，运行记录为 0。项目在此时已能使用两张卡，实际请求从发送时开始。另一个容易忽略的默认值是，已有项目时，添加网关默认追加到全部可见项目。[新项目初始化](../core/main.go#L74) · [添加网关默认值](../src/renderer/forms.tsx#L831) | 按项目现有的显式选入约定，新项目等待用户选择账号。只选 A 后，路由预览与授权记录均只有 A。[项目约定](../README.md#L24) |
| A 耗尽交给 B，随后 A 恢复 | 对没有可用余额接口、也没有重置时间的 A，模拟服务先返回 HTTP 402，B 成功接手。恢复 A 后，同一张卡的「测试对话」成功，刷新仍得到 `ready` 和 `cooling=true`，无恢复时间，项目继续预告 B。[测试对话状态写入](../core/main.go#L350) · [冷却解除条件](../core/routing.go#L58) | 同一账号、地址、模型及凭据在耗尽之后获得有效恢复证据时，卡片状态、下一次接手预览和实际执行一致。另一个账号或更早发起的检测不得解除本卡冷却。 |

## 代码核对发现的其他问题

以下结论来自当前实现，实测范围见最后一节。

| 优先级 | 对用户的影响 | 验收重点 |
| --- | --- | --- |
| 高 · 网关密钥与目标地址 | 编辑地址后获取模型或测试对话，代码可以把原账号保存的密钥带到新地址。部分预设改用中转地址后，余额查询仍带凭据访问原厂地址。自定义请求头的值会进入 SQLite 和前端状态，其中可能包含认证信息。[模型查询](../core/main.go#L369) · [余额请求](../core/gateways.go#L277) · [账号存储](../core/main.go#L175) | 密钥与获准的服务地址绑定，认证头进入系统凭据库。改变目标后能看清将访问哪个服务。 |
| 高 · 工具能访问的范围 | 内置执行器默认可读整个共享附件目录和已启用插件目录。启用的 MCP 工具可以直接执行，命令执行器只对部分命令要求确认。从项目目录启动进程也不会限制该进程的文件访问范围。[免确认读取范围](../core/gateway_agent.go#L163) · [工具分发](../core/gateway_agent.go#L217) · [命令执行](../core/gateway_agent.go#L394) | 附件按本轮授权读取，涉及项目外文件、敏感写入或外部服务的操作遵循用户授予的权限。 |
| 中 · 拖入和粘贴附件 | 界面接受单文件 25 MiB，但会把文件编码后整条发给后台。后台单条消息上限为 4 MiB，原文件约 3 MiB 就可能超过限制并使后台停止读取。系统选取器走文件路径，传输方式不同。[前端暂存](../src/renderer/attachments.tsx#L67) · [后台读取](../core/main.go#L658) · [系统选取器](../src-tauri/src/main.rs#L147) | 三种入口对产品声明的大小范围给出一致结果。超限时只提示该文件，下一次发送仍可用。 |
| 中 · 接手和重试的边界 | 部分中转接口在读不到已用金额时仍按已用 0 计算余额。原生 Codex 和 ACP 发送图片遇到错误时会尝试只发文本，首次请求结果不明时可能重复。Gemini 协议可选本机 CLI，实际调度到了 Codex 执行分支。[中转余额](../core/gateways.go#L360) · [图片重试](../core/executor.go#L274) · [ACP 重试](../core/executor.go#L416) · [CLI 选择](../core/clients.go#L73) · [执行分支](../core/executor.go#L96) | 未知用量显示未知，仅在明确拒收图片时自动降级。界面可选的 CLI 模式能用对应客户端完成一轮。 |

## 验证范围与处理顺序

- 本次使用从当前源码重新构建的 macOS 桌面应用、独立数据库、临时项目和本地模拟网关。核对了界面反馈、服务收到的附件内容和 SQLite 运行记录。工作区里的独立 HTML 设计稿与桌面前端分别存放，桌面构建从 `src/renderer` 加载界面。[桌面构建入口](../scripts/build.mjs#L3)
- 前端类型检查和生产构建、Go 静态检查、40 个 Go 测试及 3 个子用例（开启竞态检测）均通过。Windows x64 的 Go 核心交叉编译成功。Windows 桌面交互、商业服务真实计费、19 个预设逐个连通和实际用户插件仍待验证。本次未调用真实付费账号。
- 若进入修复阶段，优先处理项目付费授权、恢复后仍冷却，以及凭据的目标地址。随后收窄工具权限，统一附件大小和失败重试行为。本次仅新增这份盘点文档。

**后续实现交接**

Read `AGENTS.md` and this audit first. Start with explicit per-project API authorization and recovery from a quota failure. Verify the account preview, the selected account for the next run, and the persisted authorization and run records using isolated local providers. Keep real credentials and billing out of the regression tests.
