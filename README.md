<p align="center"><img src="docs/images/icon.png" width="88" alt="AgentHub 应用图标"></p>
<h1 align="center">AgentHub</h1>
<p align="center">把 Codex、Claude Code、Cursor 和 Antigravity 请进同一个项目群。</p>
<p align="center">
  <a href="https://github.com/Bniya-cn/AgentHub/releases/latest">下载桌面版</a> ·
  <a href="#先跑一次协作">先跑一次协作</a> ·
  <a href="#项目分工">项目分工</a> ·
  <a href="#自主开发">自主开发</a> ·
  <a href="#工程改动">工程改动</a> ·
  <a href="#开发者与-vibe-模式">开发者与 Vibe 模式</a> ·
  <a href="#自动插件与能力边界">自动插件</a> ·
  <a href="#从源码运行">从源码运行</a> ·
  <a href="LICENSE">MIT</a>
</p>

你可以让一位成员直接回答，也可以把同一个问题交给几位成员，等他们分别交付，再让主持人汇总。AgentHub 在本机启动你已经安装并登录的 CLI，按项目保存对话、文件版本和执行记录。

![活动报名项目里，Codex 主持，Antigravity、Claude Code 和 Cursor 分别从开发、测试、页面验收角度回答](docs/images/team.png)

*真实运行截图：四位成员一起核对报名截止时间。上方显示分工路线，右侧可以打开每一步的执行记录。本文截图来自 macOS 上的实际工作台，部分取自此前版本。*

**[查看 0.8.0 图文更新](docs/releases/v0.8.0.md)** · [历次更新](CHANGELOG.md)

## 安装

| 平台 | 下载和启动 |
| --- | --- |
| macOS 14+ · Apple Silicon | 从 [Releases](https://github.com/Bniya-cn/AgentHub/releases/latest) 下载 macOS 压缩包，解压后打开 `AgentHub.app`。需要 Node.js 26，桌面版从 `/opt/homebrew/bin/node` 启动它。提供本地签名包，未经 Apple 公证。 |
| Windows x64 · 预览版 | 下载 [Windows 压缩包](https://github.com/Bniya-cn/AgentHub/releases/latest/download/AgentHub-Windows-x64.zip)，完整解压后双击 `AgentHub.exe`。已包含 Node.js；需要 .NET Framework 4.8 和 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。遇到问题可运行 `Check.cmd`。 |

Windows 包已交叉编译并检查文件，服务层在 macOS 上做过自检。Windows 原生窗口、账号和 CLI 尚未在 Windows 真机验证。两个平台都只需先配好一个成员即可开始。

| 工作台成员 | 本机需要的命令 | 当前适配 |
| --- | --- | --- |
| Codex | `codex` | 工作群使用 `gpt-6.3-astra`，推理强度 high。生图要求当前 CLI 和账号支持内置图片工具。 |
| Claude Code | `claude` | 此版针对 DeepSeek 适配，检查 `ANTHROPIC_BASE_URL` 或用户设置中的地址是否为 `https://api.deepseek.com`，调用 `deepseek-flash[1m]`。 |
| Cursor | `cursor-agent` | 按 Grok Build 统一 CLI 的流式事件接入，不会直接操控编辑器窗口。 |
| Antigravity | `agy` | 工作群使用 `gemini-4-neon-high`；工程改动与自主开发使用 `gemini-4-neon-xhigh`。 |

先在终端确认对应命令可以登录和回答。macOS 优先检查 `~/.local/bin`，再查 PATH；Windows 支持用户目录和 PATH 中的原生命令、npm 命令入口。模型名和参数见 [agents.mjs](agents.mjs)。安装 CLI 不代表账号有对应模型或额度。

## 先跑一次协作

1. 打开内置「活动报名」项目。左侧点击一位成员开始私聊，先发一句“你好”。能收到回复后，回到「项目协作」。
2. 打开「项目分工」，选择已登录的成员和主持人。初次试用建议选两位，选择「全员参与」，点击「仅本次使用」。
3. 在输入框里发送下面的任务。等两人返回后，点右侧「执行记录」查看每一步的来源和耗时。

> 目前的报名规则里，20:00:00 当秒能报名吗？请对比 19:59:59、20:00:00 和 20:00:01，写出各自的判断依据。

样例初始值是 `inclusive: false`，三个时点应该得到「允许、拒绝、拒绝」。想让截止当秒也有效？选「修改文件」，或在「项目分工」里勾选「提交文件草稿」，再发送：

> 保持截止时间不变，让 20:00:00 当秒也能报名。请提交完整修改后的规则文件。

打开「审阅草稿」，核对三个时点变为「允许、允许、拒绝」后再确认。确认会在工作台里产生 v2。打开「项目文件」→ v1 →「恢复为新版本」可以找回原内容，同时保留 v2。

![草稿审核显示 inclusive 从 false 改为 true，以及三个边界检查和拒绝、退回修改、确认写入按钮](docs/images/approval.png)

## 项目分工

主持人可以换，擅长方向也可以改。比如让 Claude Code 主持产品文案，邀请 Codex 负责视觉设计；下一次再让 Antigravity 主持开发讨论。方向是偏好，消息中的本轮要求优先。

![项目分工：选 Claude Code 主持，可以按需分工或全员参与，支持提交草稿、仅本次使用和保存为项目默认](docs/images/roles.png)

- **按需分工**：主持人可以直接回答，也可以只找需要的成员。**全员参与**：勾选的成员都会参与。未勾选的成员不会收到本轮请求。
- **仅本次使用**：只覆盖下一次工作群任务。**保存为项目默认**：在这个项目下保留主持人、成员、擅长方向和交付偏好。
- **接着做**：引用指定任务继续，减少“开始工作”时丢失上文的问题。群任务还会带上最近最多 8 条已完成群任务的讨论片段，总计至多 14,000 字符，不自动带入私聊。
- **提交文件草稿**：由主持人整理成完整文件，等你确认后写入工作台副本。你也可以只安排一个成员交付。原始仓库文件不会被覆盖。

| 其他工作方式 | 适用场景 |
| --- | --- |
| 单独对话 | 在群里点名一位成员，或在私聊里接续原生会话。 |
| 接力协作 | 负责人先起草，指定队友复核，负责人回到原会话修订。 |
| 并行评审 | 两人独立审阅同一文件版本，再对照结论。 |
| 修改文件 | 双人复核并提交草稿。同一项目的后续修改会等待当前审批。 |
| 工程改动 | 关联本机 Git 根目录后，在隔离副本修改单个源文件，经检查与队友复核，由你明确批准后写回并支持撤回。 |
| 自主开发 | 关联本机 Git 根目录并确认测试路径后，自主探索并改多文件或新建源文件，在隔离副本真实执行 `node --test` 或受信任 pnpm 工作区 Vitest/typecheck/build 并由队友复核，批准后整批写回并支持整批撤回。 |
| Codex 生图 | 直接请求一张图片，收到实际 PNG 后才能下载。 |

## 自主开发

面对需要跨多个源文件修改或新建模块的需求，可以在已关联 Git 工程的项目群里切换为「自主开发」。当前支持两条真实测试执行路径：Node 内置 `node --test` 路径，以及面向已安装依赖的受信任 pnpm TypeScript Monorepo（例如 Visual Code Tuner）的 Vitest / typecheck / build / 本地开发预览路径。

1. **绑定工程并识别执行路径**：先通过左侧「关联工程」绑定本机 Git 根目录。切到「自主开发」后，工作台自动扫描工程结构：
   - **Node 内置测试路径**：扫描基准测试文件（`test/*.[cm]js` 或 `*.test.[cm]js`），勾选后需每次显式确认隔离运行。
   - **受信任 pnpm 工作区路径**：当工程包含 `pnpm-workspace.yaml`、`package.json`（匹配 `vitest run`、工作区 `typecheck`/`build` 及 React/Vue playground 开发脚本）和已安装的 `node_modules` 时自动识别，支持执行完整 Vitest 套件，以及可选的 `pnpm -r typecheck`、`pnpm -r --filter './packages/*' build`。每次发起任务前需显式确认受信任项目本地执行权限；若本机缺少 `pnpm`、未安装 `node_modules` 或缺少 `vitest`，界面会明确提示具体原因，不会自动安装依赖。
2. **自主探索、大文件局部修改与多文件实现**：自由选择主开发成员与另一位复核成员，无需手动逐个 `@` 源文件（仍支持可选附带 `@` 文件或 Skill 资料）。主开发成员在有限轮次和上下文预算内（最多 2 轮探索、最多读取 16 个文件或行段，Node 路径合计 128 KiB、pnpm 路径合计 192 KiB）定位代码；文件超过 400 个时，会在本机按需求与引用中的路径和标识符做受限相关性检索（不联网、不额外上传正文，单文件限 256 KiB、最多扫描 2000 个文件合计 8 MiB），把高相关路径优先排入探索列表。对于较大的现有 TypeScript/源文件（单文件上限 256 KiB、单批总计上限 512 KiB），支持模型提交精确小范围文本替换（`edits`）而无需重写整文件，也兼容完整文件内容输出（1 至 12 个文件）。
3. **隔离副本真实测试与自动修订**：
   - **Node 测试路径**：基于初始快照写入隔离副本，执行固定 `node --test --permission --test-isolation=none`（不经 shell、带超时与取消、限制日志大小、剥离环境变量，借助 Node 26 `--permission` 限制仅读取副本与写入独立临时目录，未授予子进程与网络权限）。
   - **pnpm 工作区路径**：仅在临时副本写入候选代码，通过重建副本内 `node_modules` 目录并把工作区包软链重指向副本目录来复用已安装依赖（跳过 `.pnpm-task-run-state*` 等状态与缓存目录，由 pnpm 在副本内安全自建），避免覆盖源仓库或误导入源目录旧代码。macOS 下自动优先选用已安装的原生平台 pnpm 可执行文件；勾选工作区构建时按 `Build → Typecheck → Vitest` 顺序执行，适配尚未预构建的工作区；Vitest 文件级加载或执行失败时优先向界面和返工反馈具体失败原因，零用例空跑、全部跳过、失败或取消均不得标为通过。
4. **独立检查、本地开发预览、差异复核与整批撤回**：左侧「检查与预览」支持在已关联 pnpm 工作区独立执行 `typecheck`、`build`，以及按需启动/停止仅监听 `127.0.0.1` 的 React/Vue 本地开发预览（启动前先在临时副本完成工作区 `build`，构建通过后才启动预览，不会覆盖原工程；带本地地址回执、超时自动回收和退出清理，也可在自主开发审阅时预览候选副本）。测试与复核全部通过后才可打开「审阅并整批写回」，逐文件核对差异并确认落盘；写回前会重查工程绑定、基准测试哈希与所有目标文件冲突，写回途中异常会尝试逆序回滚，并支持二次确认后整批撤回（恢复修改文件、删除新建文件并仅清理本批新建的空目录，保留原有空目录）。

**当前实际限制**：

- **权限模型差异**：Node 测试路径依托本机 Node.js 26 的 `--permission` 权限模型（未授予 `--allow-child-process`、`--allow-worker` 与 `--allow-net`），属于受限运行环境；受信任 pnpm 工作区路径需要运行 Vite/Vitest/TypeScript 等真实构建与开发工具，**与 Node `--permission` 受限模式不同**，进程拥有当前用户对本机依赖与本地端口的常规执行权限，因此只应用于你明确信任的本机工程，且绝不会自动安装依赖或执行模型生成的任意命令。
- 两条路径均拒绝修改或新建符号链接、硬链接、目录外路径、受保护说明文档（`AGENTS.md`/`CLAUDE.md`/`GEMINI.md`/`PROJECT-HANDOFF.md`）以及基准测试文件；pnpm 工作区路径还额外保护 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig*.json`、`vitest.config.*` 与 `*.test.*`/`*.spec.*`。
- 审批前、停止任务、重启工作台均不会改写原工程，也不会自动提交或推送 Git。本地预览仅绑定 `127.0.0.1` 随机空闲端口，停止任务或关闭 AgentHub 时会自动结束预览进程。

## 工程改动

需要直接修改本机代码仓库中的单个源文件时，可以在当前项目里使用「工程改动」（在内置「活动报名」或任意自建项目中均可使用）：

1. **关联工程**：在左侧「项目工具」点击「关联工程」，填入包含 `.git` 的本机工程根目录绝对路径并保存。留空保存或点击「解除关联」可随时解绑；有排队、运行中或待审批的工程改动时，需先处理完再切换目录。
2. **选中目标文件并派发**：在项目群将工作方式切换为「工程改动」，自由选择开发成员和另一位复核成员，用 `@` 选择恰好 1 个已关联工程中的普通源文件（本机上传文件不可作为写入目标），再发送修改需求。左侧导航、顶部路线栏、消息正文和右侧详情都会展示实际目标文件。
3. **隔离生成与复核**：开发成员在隔离副本产出完整候选文件，不会提前改动原文件。`.js`、`.mjs`、`.cjs` 会用本机 Node 做语法检查，`.json` 会做格式检查，其他文本文件由复核成员检查。语法检查或复核未通过时最多自动返工一次，再次失败会终止任务，不生成可写回草稿。
4. **审阅、写回与撤回**：复核通过后打开「审阅并写回」，查看完整路径、行级差异（自动折叠未改动行）、检查结果与复核意见，再选择「拒绝」「返工」或「确认写回工程」。写回后卡片显示「已写回」，可随时再次查看差异，并在二次确认后点击「撤回写回」恢复原文。

**使用边界与防误写约束**：

- 单次工程改动仅针对 1 个 64 KiB 以内的非空 UTF-8 普通源文件，拒绝符号链接、硬链接、目录外路径以及 `AGENTS.md`、`CLAUDE.md`、`GEMINI.md`、`PROJECT-HANDOFF.md` 等受保护文件。
- 写回和撤回前都会重新核对工程目录与目标文件内容，若磁盘文件已被外部修改、删除或切换了关联工程，服务端会拒绝覆盖并提示冲突。
- 停止任务、重复提交同一请求或重启工作台都不会自动写入原文件。工程改动只负责受控文本写回，不会自动运行项目测试、执行 shell 命令、提交或推送 Git。

## 开发者与 Vibe 模式

工作台顶部支持按项目切换「开发者」与「Vibe 爱好者」模式，设置持久化保存在当前项目数据库中：

- **开发者模式**：完整保留原有技术视图、路线步骤、执行记录、终端日志和行级差异展示。
- **Vibe 爱好者模式**：底部提供「先聊方案」与「直接做并验证」两个清晰入口，任意模式切换均保留用户已输入内容；围绕产品与板块变化、用户体验、验证结果和下一步建议组织展示，技术过程、终端输出与完整代码差异按需展开，文件写回审批、本地预览和真实失败/重试信息始终明确可见。
- **真实模型提示词联动**：切换到 Vibe 模式后，工作台会在群聊、分工、评审、工程改动和自主开发的真实模型请求中注入表达规范，要求所有面向用户的公开回复用产品和体验语言讲清变化与下一步，同时保持内部结构化 JSON、路径和源码改动本身严格准确。

## 自动插件与能力边界

左侧「自动插件」按项目默认开启，可随时关闭，并在每轮任务卡片上列出实际生效的插件项：

- **有限明确白名单按意图匹配**：开启后，工作台仅从本机 `~/.codex/skills/codex-*/SKILL.md` 的有限白名单（如 `codex-frontend-ui`、`codex-page-testing`、`codex-debug`、`codex-product-discovery`、`codex-requirements`、`codex-writing-zh`、`codex-code-review`、`codex-test-strategy` 等）按意图匹配 1 至 2 项已安装指南，无需每次手动输入 `@` 或 `/`；普通问候不强塞，视频、营销及安全敏感技能不纳入，且绝不默认启用外发数据插件。
- **手动优先与上下文限额**：你手动引用的 Skill 或文件始终优先，自动插件会自动去重、限制单轮最多匹配 2 项且控制总字符长度，避免重复挤占上下文。
- **严格只读与能力透明**：自动插件只读取用户私有可读的 Skill 快照文本，绝不读取账号配置、密钥或任意敏感文件，也不会自动赋予命令执行、联网、生图或安装软件权限。打开「自动插件」面板可查看工作台自带能力（语法检查、`node --test`、Vitest、typecheck、build、本地预览）以及外部交接能力（Grok Bot Routine）的实际就绪、缺失或受限状态。

## 让 Codex 生图

在群里输入「让 Codex 生图」，补充画面描述，选择「确认生图」。如果只是讨论生图功能，选择「只发消息」。生图可能消耗账号额度。普通文字协作不会自动打开生图工具。

![AgentHub 的真实生图回执：Codex 返回暖色咖啡馆页面和小白面板预览，群内可下载 PNG](docs/images/image.png)

*上图是工作台截图，其中的咖啡馆界面是 Codex 生成的设计预览，并非已经实现的网页。*

## 引用文件和 Skill

输入 `@` 搜索成员、项目文档或通过「关联工程」绑定目录中的文件，也可以直接选择本机文件或文件夹。输入 `-`、`——` 或 `/` 搜索 `~/.codex/skills/codex-*/SKILL.md`。用方向键选择、Enter 或 Tab 确认、Esc 关闭。点标签能检查即将发送的内容。

![输入 @agentPanel 后，候选框列出匹配的工程文件；输入框上方已选中页面测试 Skill](docs/images/references.png)

每轮最多 6 个 UTF-8 文本引用，单项 64 KiB，合计 96 KiB。Skill 提供工作指南，不会自动安装工具、执行脚本或赋予文件写入权限。手动选择的文件夹只在当前页面、当前项目中可用。

## 看进度与结果

每位成员的「工作过程」显示对应 CLI 确实报告的事件、经过时间和公开工作说明。不同 CLI 提供的粒度不同。工作台不显示模型的私有推理。点击「停止」可中断本地任务；重启后已中断的运行不会自动重发。

![Claude Code 的公开工作说明和 Cursor 的启动、收到任务、会话及生成回复时间线](docs/images/progress.png)

模型调用使用各自账号。只有 CLI 回传了费用估算时才显示金额，缺失不等于免费。一般群聊是受限的文字协作，能提供方案、代码、测试用例和文件草稿。它不会因为被分配了“测试”或“发布”角色就自动运行浏览器、执行命令、推送 Git 或修改外部工程。

## 从源码运行

安装 Git 和 Node.js 26。服务端只用 Node 内置模块，不需要安装 npm 依赖。先退出正在运行的桌面版，再执行：

```sh
git clone https://github.com/Bniya-cn/AgentHub.git
cd AgentHub
node server.mjs
```

打开 [本机工作台](http://127.0.0.1:48739/)。服务只监听本机回环地址。按 Ctrl+C 结束。可用 `AGENTHUB_PORT` 和 `AGENTHUB_DATA` 指定独立测试端口及数据目录，不要让两个进程共用一个数据目录。

```sh
node --test "test/*.test.mjs"
```

**macOS**：安装 Xcode 命令行工具后，在仓库根目录执行：

```sh
bash build.sh ../AgentHub.app
open ../AgentHub.app
```

**Windows x64**：在有 Python 3.10+ 和 .NET 10 Runtime 的构建机上运行以下命令。构建脚本下载并校验固定版本的编译器、.NET Framework 参考程序集、WebView2 SDK 和 Node.js，输出 `dist/AgentHub-Windows-x64.zip`。

```sh
python windows/build.py
```

包内 `Check.cmd` 在临时目录检查服务、访问控制、保存、重启及退出，不会发送模型任务。通过后仍需打开应用检查窗口和各 CLI。

## 数据与连接

项目、消息、引用快照、草稿、图片和文件版本保存在本机。macOS 默认目录为 `~/Library/Application Support/AgentHub-M2/`，Windows 为 `%LOCALAPPDATA%\AgentHub\Data`。原生会话由相应 CLI 管理。模型服务会收到本轮使用的任务、共享内容和选中的引用；本地保存不等于离线推理。

「外部交接」可复制任务单并手动回填。Grok Bot Routine 还支持通过进程环境配置 `AGENTHUB_GROK_URL` 和 `AGENTHUB_GROK_KEY`，在界面确认后发送。HTTP 200 仅代表已接收，仍须核对远端结果。请不要将私钥、令牌或真实数据库提交到仓库。

## 许可

AgentHub 源码采用 [MIT](LICENSE)。第三方 CLI、模型服务、WebView2 和 Node.js 适用各自的许可及服务条款；Windows 分发包内附所含运行组件的许可。

## 参考与致谢

- [Codeg](https://github.com/spacering-net/codeg) 的[多 Agent 协作](https://docs.codeg.app/guide/multi-agent)为会话续接、任务委派和结果回传提供了参考。AgentHub 独立实现了桌面窗口、任务调度和 SQLite 存储，不依赖 Codeg 运行时。
- [agentchattr](https://github.com/bcurts/agentchattr) 启发了本地群聊和点名协作；[Grok Bot](https://x.ai/news/introducing-grok-bot) 启发了常驻队友的交互。可选的外部投递参考了 [Routine triggers](https://docs.grok.com/grok-bot/routine-triggers)。
- [Visual Code Tuner](https://github.com/Bniya-cn/visual-code-tuner) 是用于验证协作、文件引用和设计预览的实际案例。
