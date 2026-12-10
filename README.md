<div align="center">

# Bot Studio

**本地优先的 AI 队友工作台 · A local-first AI teammate workbench**

在你自己电脑上开一间「工作室」：建几个 AI 助手，每个有自己的工位、记忆和技能；它们能接活、互相派活、在任务里协作；不可逆的动作必须你点头才能做。

*Run your own studio of AI teammates on your own machine — each with its own workspace, memory and skills. They take work, hand work to each other, collaborate in shared tasks, and never do anything irreversible without your approval.*

[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D4?style=flat-square)](https://github.com/mfy0706/Bot-Studio/releases/latest)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/Node-%E2%89%A522-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)

[中文](#中文) · [English](#english)

📖 **文档 / Documentation**：[用户手册（怎么用）](docs/用户手册.md) · [架构说明（怎么改）](docs/架构说明.md) · [更新日志](CHANGELOG.md)

</div>

---

## 中文

### 这是什么

Bot Studio 是一个跑在你自己电脑上的 AI 助手工作台。它不是聊天框，而是一间可以长期开工的「工作室」：每个助手有独立工作区、持久化队列、长期记忆和专属技能，关掉软件再打开，活儿还在，记忆还在。

所有数据（对话、记忆、知识库、密钥）都留在本机，不上传任何服务器。

### 核心能力

| 能力 | 说明 |
|---|---|
| **常驻助手** | 每个助手是独立的 agent，有自己的工作区、持久化队列、`MEMORY.md` 长期记忆、`skills/` 专属技能和知识库。可暂停、取消，重启后自动恢复 |
| **多人任务** | 把多个助手放进一个任务，指定负责人、绑定本地文件夹。消息默认由负责人接，也可以点名某个成员 |
| **自动组队** | 一句模糊需求（比如「做个塔防游戏」），主 agent 可以自己判断要不要组队：建任务、按岗位建人、写专属技能、拉进任务、逐个派活 |
| **审批与提问** | 执行命令、改文件、发布上线这类动作会挂起等你批；需要你拍板的事先问，不自己猜 |
| **内置浏览器** | 助手能自己打开网页、读正文、点按钮、填表单、等页面加载；窗口就开在你眼前，操作过程看得见 |
| **工作流画布** | 点阵画布，拖节点、连线、缩放、自动整理；文本 / 提示词 / 模型 / 输出节点可直接运行 |
| **日程与队列** | 定时任务（cron，月历视图）、任务队列面板、终端、资料库、插件市场 |
| **本机自动化 API** | 可选开启的本机 HTTP 接口，只监听 `127.0.0.1`，需要令牌 |

### 对话界面对齐主流 AI IDE

- **图片直达模型**——输入框可点按钮选图、直接拖拽、或选择其他文件；发送前显示缩略图可逐张删除。图片以多模态格式真正传给模型（需要模型支持视觉输入）
- **多行输入**——`Enter` 发送，`Shift + Enter` 换行，输入框随内容自动长高（1~10 行）
- **思考过程可视化**——模型返回的思考内容实时流式显示，正文开始后自动收起，点标题可展开；工具调用折叠为「N 个步骤」，展开可见每步的工具名、摘要与成功/失败状态
- **停止**——运行中随时可停，已生成的半截回答会保存，上下文不丢
- **插队**——助手干活时你可以继续输入：`排队发送` 排到队尾，`插队` 立即中断当前回合并优先执行新指令；被中断的那一轮会以「已中断」落库，下一轮仍能接上上下文
- **权限档位**——`先询问`（每条命令都要批）/ `仅工作区`（工作区内自动放行，越界才问）/ `全权`（自动批准；发布、付费类动作仍只有你能批）

### 快速开始

#### 安装版（推荐）

1. 到 [Releases](https://github.com/mfy0706/Bot-Studio/releases/latest) 下载 `Bot Studio-x.x.x-x64.exe`
2. 双击安装，可自选目录，**数据默认跟着安装目录走**（装在 D 盘就存 D 盘，不占 C 盘）
3. 首次打开是三步向导：选服务商并填密钥 → 给助手起名并选工作空间 → 点「开始使用」

首次运行 Windows 可能提示「未知发布者」（安装包未做代码签名），点「更多信息 → 仍要运行」即可。

> 📖 **装好之后怎么用**：权限档位、上下文预算、步数上限、自动续跑、团队派活、常见问题——都写在 [用户手册](docs/用户手册.md) 里，遇到问题先查它的 FAQ。

#### 从源码

```bash
npm install
npm start          # 构建并启动
npm run dev        # 开发模式（界面热更新）
npm test           # 后端测试
```

要求 Node ≥ 22（用到内置 `node:sqlite`）。

### 支持的模型接入

| 方式 | 说明 |
|---|---|
| OpenAI 兼容接口 | 任意兼容服务（DeepSeek、通义千问、智谱 GLM、本地 Ollama / LM Studio 等），可存多套配置随时切换 |
| Claude Code / Codex / OpenCode | 本机已安装对应 CLI 时直接复用，登录状态由本机探测 |
| 自定义命令行助手 | 自己填一行命令（`{prompt}` 占位），或接入 ACP 协议助手 |

> 部分第三方 CLI 的登录入口由厂商控制，界面上会如实标注可用状态，不会假装可用。

### 数据与隐私

- 助手、对话、知识库、插件全部存在本机 SQLite 与文件目录
- 密钥保存在本机数据目录，不上传任何服务器
- 数据目录可在「设置 → 通用 → 数据目录」迁移到其他磁盘，重启自动迁移
- 本机 API 只监听 `127.0.0.1`，需令牌访问

### 技术栈

Electron · React · Ant Design · Vite · TypeScript · Node 内置 SQLite

### 目录结构

```
src/
  main/       Electron 主进程（窗口、IPC、内置浏览器宿主）
  backend/    后端：助手与队列、驱动适配、存储、插件、工作流、日程
  renderer/   界面（React）
  shared/     前后端共用的类型与常量
docs/         用户手册 + 架构说明（改功能要同步更新）
plugins/      内置插件（工作流模板等）
scripts/      构建、演示数据、插件打包、浏览器 MCP 服务
build/        安装器脚本
```

### 开发与打包

```bash
npm run typecheck  # 类型检查
npm run build      # 只构建
npm test           # 测试

npm run dist:dir   # 免安装目录版 → release/win-unpacked/Bot Studio.exe
npm run dist       # NSIS 安装包（脚本带 --publish always，本地打包请改用下面的命令）
```

本地离线打包（复用 `node_modules` 里已有的 Electron，不联网下载）：

```bash
npx electron-builder --win --publish never --config.electronDist="<项目路径>\node_modules\electron\dist"
```

界面自检参数（开发用）：

```bash
npx electron . --screenshot=out.png --visible-shot --data-dir=<临时目录>
```

### 已知限制

- 仅支持 Windows（x64）
- 安装包未做代码签名，首次安装会被 SmartScreen 拦一下
- 图片理解与思考过程显示取决于所选模型是否支持视觉输入、是否返回思考内容
- 依赖第三方 CLI 的能力受其版本与登录方式限制

---

## English

### What it is

Bot Studio is a desktop workspace where AI assistants live and work on your own machine. It is not a chat box — it is a studio you can keep running: every assistant has its own workspace, durable task queue, long-term memory and its own skills. Close the app and reopen it: the work is still there, the memory is still there.

All data — conversations, memory, knowledge bases, API keys — stays on your computer. Nothing is uploaded to any server.

### Highlights

| Capability | Details |
|---|---|
| **Persistent assistants** | Each assistant is a long-running agent with its own workspace, durable queue, `MEMORY.md` memory, `skills/` and knowledge base. Pause, cancel, and it resumes after restart |
| **Multi-agent tasks** | Put several assistants into one task, assign an owner, bind a local folder. Messages go to the owner by default, or you can address a specific member |
| **Auto team building** | Given a vague request ("make a tower-defense game"), the lead agent can decide on its own to build a team: create the task, hire by role, write role-specific skills, staff the task and dispatch work |
| **Approvals & questions** | Running commands, editing files, publishing — all suspend until you approve. Anything that needs your call gets asked first, never guessed |
| **Built-in browser** | Assistants can open pages, read content, click, fill forms and wait for loads — in a window you can watch |
| **Workflow canvas** | Dot-grid canvas with drag, connect, zoom and auto-layout. Text / prompt / model / output nodes run directly |
| **Schedules & queues** | Cron routines with a month calendar, queue panel, terminal, library, plugin marketplace |
| **Local automation API** | Optional local HTTP API bound to `127.0.0.1` only, token-protected |

### Chat experience, aligned with modern AI IDEs

- **Images reach the model** — pick images with a button, drag & drop, or attach other files; thumbnails are shown before sending and can be removed one by one. Images are sent in multimodal format (the model must support vision)
- **Multiline input** — `Enter` to send, `Shift + Enter` for a new line, the box grows with your content (1–10 lines)
- **Visible reasoning** — streamed reasoning content appears live and auto-collapses once the answer starts; click the header to expand. Tool calls fold into "N steps" showing each tool, its summary and success/failure
- **Stop** — abort the current turn anytime; the partial answer is kept and context is preserved
- **Queue & interject** — while the assistant is working you can keep typing: *Queue* appends to the end, *Interject* aborts the current turn immediately and runs your new instruction first. The aborted turn is persisted as interrupted, so the next turn still has the context
- **Permission levels** — *Ask first* (approve every command) / *Workspace only* (auto-approve inside the workspace, ask when leaving it) / *Full access* (auto-approve; publishing and paid actions still require you)

### Quick start

#### Installer (recommended)

1. Download `Bot Studio-x.x.x-x64.exe` from [Releases](https://github.com/mfy0706/Bot-Studio/releases/latest)
2. Run it — the install directory is selectable, and **app data follows the install directory** (install on D: and data stays on D:)
3. First launch is a three-step wizard: pick a provider and paste a key → name your assistant and pick a workspace → click "Start"

The installer is unsigned, so Windows SmartScreen may warn about an unknown publisher — choose *More info → Run anyway*.

> 📖 **How to use it after installing**: permission levels, context budget, tool-round limits, auto-continue, team dispatch and an FAQ are covered in the [User Guide (Chinese)](docs/用户手册.md).

#### From source

```bash
npm install
npm start          # build and launch
npm run dev        # dev mode with hot reload
npm test           # backend tests
```

Requires Node ≥ 22 (uses the built-in `node:sqlite`).

### Model providers

| Mode | Details |
|---|---|
| OpenAI-compatible API | Any compatible service (DeepSeek, Qwen, Zhipu GLM, local Ollama / LM Studio, …). Multiple profiles, switchable anytime |
| Claude Code / Codex / OpenCode | Reuses the CLI already installed on your machine; login state is detected locally |
| Custom CLI assistant | Provide one command line with a `{prompt}` placeholder, or attach an ACP-compatible assistant |

> Some third-party CLIs control their own login flow. The UI states availability honestly instead of pretending a provider works.

### Data & privacy

- Assistants, conversations, knowledge bases and plugins live in a local SQLite database and local folders
- API keys are stored in the local data directory and never uploaded
- The data directory can be moved to another drive in *Settings → General → Data directory*; migration happens on restart
- The local API binds to `127.0.0.1` only and requires a token

### Tech stack

Electron · React · Ant Design · Vite · TypeScript · Node built-in SQLite

### Project layout

```
src/
  main/       Electron main process (window, IPC, embedded browser host)
  backend/    Assistants & queues, driver adapters, storage, plugins, workflows, schedules
  renderer/   UI (React)
  shared/     Types and constants shared by both sides
plugins/      Built-in plugins (workflow templates, etc.)
scripts/      Build, demo data, plugin packaging, browser MCP server
build/        Installer scripts
```

### Development & packaging

```bash
npm run typecheck  # type check
npm run build      # build only
npm test           # tests

npm run dist:dir   # unpacked build → release/win-unpacked/Bot Studio.exe
npm run dist       # NSIS installer (script uses --publish always; use the command below for local builds)
```

Local offline packaging (reuses the Electron already in `node_modules`, no download):

```bash
npx electron-builder --win --publish never --config.electronDist="<project>\node_modules\electron\dist"
```

UI self-check flags (development):

```bash
npx electron . --screenshot=out.png --visible-shot --data-dir=<temp dir>
```

### Known limitations

- Windows (x64) only
- The installer is unsigned; SmartScreen will warn on first run
- Image understanding and reasoning display depend on whether the chosen model supports vision input and returns reasoning content
- Third-party CLI support is limited by those tools' versions and login methods

---

<div align="center">

**Bot Studio** · Built for people who want AI that works on their own machine, under their own control.

</div>
