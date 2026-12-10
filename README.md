# Multi-AI

本机开发工作台，支持 Codex、Gemini、Claude、DeepSeek Harness，以及内置第三方提供商与自定义模型 API（三方中转、公司私有化部署网关）。账号、额度、项目、运行记录和交接检查点保存在本机 SQLite。每个项目选择开发账号和接手顺序。后续执行器从同一份项目改动、验证结果和用户补充继续工作。

## 打开工作台

- 从 [GitHub Releases](https://github.com/corn12138/Multi-AI/releases/latest) 下载对应版本。Apple 芯片 Mac 解压 `.app.tar.gz` 并将应用拖入「应用程序」，Windows x64 运行 `-setup.exe`。macOS 当前使用临时签名，尚未公证。Windows 安装包尚未做 Authenticode 签名。
- 从 0.3.1 起，工作台会在启动和每六小时检查稳定版。发现新版时，侧栏会显示可更新的版本号。点击「安装并重启」后会验证安装包签名和版本。正在执行的任务可先暂停或完成。0.3.0 用户需要手动安装一次。
- 工作台会在本机安装目录和 PATH 中查找官方客户端，也可以在账号卡片内指定可执行文件。也可按下方「开发与打包」的步骤从源码启动。
- 在「账号与额度」查看和管理连接。增加同一服务的第二个账号后，打开新卡片，在独立登录入口里完成官方授权。额度在启动、登录后和后台每五分钟刷新，也可以手动刷新。
- 点击侧栏「本地项目」旁的加号选择目录。项目下会自动列出与该目录匹配的 Codex、Claude Code / Claude Desktop Code、Gemini CLI / Antigravity 以及 DeepSeek Harness 会话。项目页可以按标题或来源搜索，进入已归档列表，或点「同步对话」立即刷新。
- 点项目旁的写作图标新建对话，或点已有标题查看历史并接续。Enter 发送，Shift+Enter 换行。使用对话设置可以重命名、置顶和归档。项目设置中可以修改显示名或从侧栏移除，再次选择同一目录可恢复记录。
- 导入的聊天在本机保存公开消息。首次从工作台续聊时，将当前对话的近期上下文交给项目接手账号，新回复保存在工作台会话中。打开项目、切回窗口和停留在项目页时会自动同步本机记录。
- 需要验收条件的工作可在项目页单独创建开发任务。任务页支持补充说明、处理授权、查看改动和验收。

| 服务 | 登录归属 | 额度 |
| --- | --- | --- |
| Codex | 本机登录或独立的 `CODEX_HOME` | 官方 App Server 返回的订阅窗口、剩余比例和重置时间 |
| Gemini | 每个附加账号使用独立的 Antigravity 主目录，采集前后核对邮箱 | 官方 CLI 返回的模型组、时间窗口和剩余量 |
| Claude | 本机 Claude Desktop，或单独授权的 Claude Code 配置目录 | Desktop 记录中该组织的最近用量样本。CLI 已获授权时也可查询官方用量 |
| DeepSeek | 本机 Harness，或独立的 `DSH_HOME` | 官方账号服务按币种返回的钱包余额和赠金。单独添加的 API 连接使用开放平台余额接口 |
| 模型 API（第三方 / 自部署） | 内置提供商目录或自定义 `base_url` + 协议（OpenAI Chat / Responses、Anthropic Messages、Gemini），支持免密钥内网网关及可选复用本机 CLI | 支持拉取 `/models` 模型列表；OpenRouter / 硅基流动 / Moonshot / DeepSeek 自动读取账户余额，其余网关核验连通并在耗尽时自动冷却换号 |

卡片会区分本次采集和上次读数。移除账号会更新项目路由，保留历史运行。DeepSeek 开放平台密钥通过 macOS 钥匙串或 Windows 凭据管理器保存，项目须明确选入对应的付费账号。[账号隔离与 Sub2API 源码对照](docs/account-isolation.md)

## 交接与验收

- 对话输入框会标出预计回复的账号。保存项目接手顺序后会更新提示并保留草稿。实际换号时，对话会显示接手账号和原因。等待时可查看已知的下次复核时间，也可以改选可用账号继续处理原消息。
- 调度器按项目保存的顺序交接，每家服务可选一个账号。一个账号确认耗尽后，各项目都会跳过它。同服务的其他账号有各自的冷却记录。所有候选都不可用时，工作台显示等待原因。有官方重置时间的按时复核，重置时间未知的等待有效额度读数。普通 429 在原账号退避重试。
- 检查点含任务目标、验收条件、已选历史、开始前的改动、本轮补丁、公开的工具结果和用户反馈。聊天中途接手时会带上本轮消息、已改动的文件路径和近期工具结果。登录身份和目录一致时可以恢复原生会话，换绑后通过工作台的对话记录继续。
- 同一工作树同时只允许一个任务写入。中断的工具调用保留目录占用，直到用户核对实际结果。Claude Desktop 接手时需要在桌面确认发送，再回到工作台回传结果。
- 验收页展示本次改动和运行记录。关闭窗口后任务继续在托盘运行。通过托盘退出会停止执行器并保存状态。

## 原生架构

| 位置 | 职责 |
| --- | --- |
| `src/renderer` | React 工作台，通过 Tauri 命令调用本地核心并接收更新 |
| `src-tauri` | Rust 桌面宿主、系统 WebView、目录选择、托盘和通知 |
| `core` | Go 子进程，通过标准输入输出交换带请求 ID 的 JSON，负责 SQLite、账号采集、官方执行器、任务和交接 |
| `platform/macos` | Swift 调用 Security.framework 访问本应用的钥匙串项目 |
| `core/platform_windows.go` | Windows 凭据管理器、独立登录控制台及子进程管理 |

macOS 默认数据目录为 `~/Library/Application Support/Multi-AI`，Windows 为 `%APPDATA%\Multi-AI`。升级会直接打开现有数据库。开发或验收时可通过 `MULTI_AI_DATA` 指向独立目录。

## 开发与打包

前端依赖使用 pnpm 10.18.0。开发需要 Node.js 24+、Go 1.26+、Rust 稳定版。macOS 需要 Xcode 命令行工具。Windows 原生构建需要 Microsoft C++ Build Tools 与 WebView2。[Tauri 环境准备](https://v2.tauri.app/start/prerequisites/)

```sh
pnpm install --frozen-lockfile
pnpm start
```

```sh
pnpm typecheck
pnpm test
pnpm package:mac
pnpm test:desktop
```

macOS 构建输出在 `src-tauri/target/release/bundle/macos/`。Windows 开发机执行 `pnpm package:windows`，在 `src-tauri/target/release/bundle/nsis/` 生成安装程序。Tauri 构建钩子按目标平台编译配套的 Go 核心。Mac 上的 `pnpm test:desktop` 在临时数据库上启动已打包应用，用辅助功能接口点击页面并核对持久化结果。

`pnpm build:core` 编译当前平台的核心。`pnpm verify:live` 用本机数据库的临时副本核验连接，可在命令后指定账号 ID。默认报告列出服务、连接状态和可读额度窗口数量。加上 `--run` 会在临时项目调用真实模型并消耗额度；`--handoff` 用两个指定账号、真实回归测试和临时库中的模拟冷却核验交接。开发包面向本机试用，分发签名和公证需要发行方证书。

## 发布稳定版

1. 将 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 更新为同一个版本，在 `CHANGELOG.md` 添加对应版本的说明。运行 `cargo check --manifest-path src-tauri/Cargo.toml` 同步锁文件，再运行 `node scripts/release.mjs check`。
2. 将改动提交并推送到主分支，在该提交创建并推送 `vX.Y.Z` 标签。也可从 Actions 的「Desktop release」手动选择已有的稳定版标签发布。GitHub Actions 会分别构建 macOS arm64 和 Windows x64 程序。Windows 的构建还会实际安装、启动窗口并检查本机数据库。
3. 发布作业使用 Actions Secrets 中的 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 为两个安装包签名，核对客户端内置公钥、版本和 GitHub 端的 SHA-256 后公开 Release。客户端从稳定版的 `latest.json` 获取对应平台的安装包。

同一更新通道需要持续使用同一把签名密钥。维护者应备份加密私钥和密码。分叉仓库发布自己的版本时，需要配置自己的更新地址、公钥及发布仓库。[Tauri 更新签名说明](https://v2.tauri.app/plugin/updater/)

## 许可证

本项目使用 MIT 许可证。[查看许可证](LICENSE)
