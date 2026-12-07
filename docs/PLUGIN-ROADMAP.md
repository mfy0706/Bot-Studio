# 插件规划（PLUGIN ROADMAP）

这份文档解决两件事：**插件装到哪**要说清楚；**插件按业务分类**要有统一口径。
老板只提"我要什么"，由我负责归属业务类型、写插件、上传市场、验证并回报。

---

## 0. 先分清两个"装"

| 动作 | 装到哪 | 作用范围 | 界面位置 |
| --- | --- | --- | --- |
| **装到本机**（市场里的"安装"） | `~/.bot-studio/plugins/<id>/`（应用数据目录） | 整个 Bot Studio 可用，**不进任何项目**；助手要用还需"加入" | 插件页 → 市场 / 本机插件 |
| **加入插件** | `<助手工作区>/.botstudio/plugins/<id>/` | **只对当前这一个助手生效**，技能随它进入工作区 | 对话页头部 →「加入插件」 |

一句话：**装到本机 = 给软件装；加入插件 = 给某个助手装。** 两者都不等于"装进你的项目代码"——只有助手真正写文件时才会落到项目里。

---

## 0.1 插件分发红线（2026-12-07 起）

- **现有 14 个内置插件**：保留在公开仓库与安装包里，历史不动。
- **新插件（含付费插件）**：只放 `studio/paid-plugins/<id>/`（已 gitignore），**绝不进 git，也不打进安装包**；
  用 `node scripts/publish-market.mjs --upload` 打包并传到市场服务器 `43.139.206.9:/root/botstudio-market/public`。
- 客户一律走市场安装（默认市场地址就是这台服务器），装到本机后再「加入」给某个助手。
- `npm run check:plugins` 会拦住误放进 `plugins/` 的新插件；mac 构建前也会跑这一步。
- 插件包目录 `server/plugin-market/public/` 同样已 gitignore，只作为本机打包/部署中转。

---

## 1. 分类口径

### 1.1 业务域（`category`，必填）

| 代码 | 业务 | 典型活儿 |
| --- | --- | --- |
| `game` | 游戏开发 | 玩法原型、3D/2D、美术方向、资产、手感、音频、引擎对接 |
| `web` | Web / 全栈 | 页面、组件、接口、数据库、部署、端到端测试 |
| `docs` | 文档与办公 | 方案、报告、合同、公文、PPT、表格、PDF |
| `data` | 数据与分析 | 取数、清洗、指标、看板、预测 |
| `media` | 内容创作 | 图文、短视频、封面、配音、剪辑 |
| `auto` | 自动化与运维 | 定时任务、巡检、发版、日志、服务器 |
| `research` | 研究与情报 | 检索、竞品、信源核验、综述 |
| `ops` | 团队协作 | 任务编排、评审、验收、知识沉淀 |

### 1.2 插件类型（`kind`）

| kind | 是什么 | 例子 |
| --- | --- | --- |
| `skills` | 技能包：SKILL.md 写死规范 + 可抄的代码/脚本 | `game-assets` |
| `workflow` | 工作流：固定步骤的流水线，可一键跑 | 插件自带的工作流模板 |
| `mcp` | MCP Server：给模型接一个外部工具（本地进程） | `game-mcp-godot` |
| `pipeline` | 旧式流水线模块（逐步被 workflow 取代） | 历史插件 |

一个插件可以**同时**带技能和 MCP（组合插件），如 `game-one-liner`。

---

## 2. 现状（v0.3.1，共 14 个）

| 业务 | skills | workflow | mcp | 合计 |
| --- | --- | --- | --- | --- |
| game | 8（2d-canvas、3d-three、assets、art-direction、shaders-materials、juice-ui、audio、quality-gates、one-liner） | — | 3（godot、blender、unity） | 12 |
| web | — | — | 2（playwright、chrome-devtools） | 2 |

其余业务域为空。

---

## 3. 分业务规划

### 3.1 game（已较完整，补深度）

- **已有**：2D/3D 起步、美术方向、资产流水线、着色器、手感、音频、验收闸门、一句话组合包、Godot/Blender/Unity 三个 MCP。
- **缺口**
  - `game-skills-level-design`：关卡节奏、难度曲线、可读性（引导/视觉锚点）
  - `game-skills-economy`：数值与经济（掉落、消耗、通胀），含表格模板与校验脚本
  - `game-skills-multiplayer`：联机（状态同步、延迟补偿、房间），Colyseus/WebRTC 参考
  - `game-workflow-release`：打包 → 图标/商店页 →  itch.io/Steam 上架清单
  - `game-mcp-godot-docs`：引擎文档检索（可选）
- **优先级**：关卡设计 > 经济 > 发布清单 > 联机

### 3.2 web（下一批重点）

- **已有**：Playwright MCP、Chrome DevTools MCP（能自测、能看性能）。
- **缺口**
  - `web-skills-frontend-quality`：可访问性、响应式断点、表单校验、错误态/空态
  - `web-skills-api-contract`：接口契约、错误码、分页、幂等、鉴权
  - `web-workflow-ship`：需求 → 页面 → 自测（截图对比）→ 构建 → 部署
  - `web-mcp-postgres` / `web-mcp-figma` / `web-mcp-sentry`（按需）
- **优先级**：前端质量 > 接口契约 > 发布工作流

### 3.3 docs（空白，需求高）

- **缺口**
  - `docs-skills-longform`：长文档结构（结论先行、金字塔）、术语一致、引用规范
  - `docs-skills-office`：Word/PPT/Excel 排版与交付（对应 office-plugin 技能）
  - `docs-workflow-report`：资料 → 大纲 → 成稿 → 校对 → 导出 PDF/DOCX
  - `docs-mcp-feishu`：飞书文档/表格/日历（已有 lark 技能，可抽成 MCP 版）
- **优先级**：长文档 > 报告工作流 > 办公排版

### 3.4 data

- **缺口**
  - `data-skills-cleaning`：缺失值/异常值/口径统一，附 pandas 模板
  - `data-workflow-dashboard`：取数 → 清洗 → 指标 → 图表 → 看板
  - `data-mcp-duckdb` / `data-mcp-postgres`：本地/远程查询
- **优先级**：清洗规范 > 看板工作流

### 3.5 media

- **缺口**
  - `media-skills-storyboard`：分镜、节奏、封面构图
  - `media-workflow-video`：脚本 → 素材 → 剪辑 → 字幕 → 导出
  - `media-mcp-image` / `media-mcp-video`：生成类 MCP
- **优先级**：分镜 > 成片工作流

### 3.6 auto / ops

- **缺口**
  - `auto-workflow-daily`：每日巡检（服务、磁盘、证书、构建）
  - `auto-mcp-github`：GitHub 操作（issue/PR/release）
  - `auto-mcp-ssh`：服务器只读巡检（严格白名单命令）
- **优先级**：巡检 > GitHub

### 3.7 research

- **缺口**
  - `research-skills-sourcing`：信源分级（一手/二手）、交叉验证、引用可追溯
  - `research-workflow-brief`：问题拆解 → 检索 → 核验 → 简报
- **优先级**：信源分级 > 简报工作流

---

## 4. 命名与元数据规范

- **id**：`<业务域>-<类型>-<能力>`，全小写连字符，如 `web-skills-frontend-quality`。
  （历史插件 `game-mcp-*` 保留原名，不再改名，避免客户端已装副本失效。）
- **`category` 必填**：上面 8 个代码之一；管理页和市场都按它分组。
- **`kind` 必填**：`skills` / `workflow` / `mcp` / `pipeline`。
- **`description`**：第一句写"给谁解决什么"，末尾写"需要的本机环境"（Node/npx、uv、Blender、Godot…）。
- **`version`**：语义化；同 id 再上传 = 更新版本，客户端覆盖安装。
- **SKILL.md**：必须有"硬规矩 + 可直接抄的代码/命令 + 反例清单 + 验收标准"。

---

## 5. 上架流程（我执行，老板只提需求）

1. 老板说："我要一个 XXX 的插件"
2. 我确认两件事：**业务域**（或老板指定）、**类型**（技能包 / 工作流 / MCP）
3. 写 `plugin.json` + `SKILL.md`（+ 脚本/模板/MCP 命令）
4. 本地自检：manifest 合法、技能能被扫到、脚本能跑、MCP 能 `tools/list`
5. `node scripts/pack-plugin.mjs plugins/<id>`
6. `node scripts/publish-market.mjs <bundle>` → 上传 `http://43.139.206.9:8787`
7. 公网验证：索引里有它、sha256 一致、客户端能装
8. 回报：插件名 / 版本 / 业务域 / 类型 / 依赖环境 / 怎么装

**不发版**：插件内容更新只走市场，客户端版本号不变。

---

## 6. 下一批建议（10 个，按价值排序）

1. `web-skills-frontend-quality`
2. `docs-skills-longform`
3. `docs-workflow-report`
4. `game-skills-level-design`
5. `data-skills-cleaning`
6. `web-workflow-ship`
7. `auto-workflow-daily`
8. `game-skills-economy`
9. `research-skills-sourcing`
10. `media-skills-storyboard`

---

## 7. 维护约定

- 新增/修改插件后，本文件「现状」表同步更新。
- 插件导致的问题记入 `docs/INCIDENTS.md`；分类/命名类取舍记入 `docs/DECISIONS.md`。
