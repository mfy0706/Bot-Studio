---
description: 一句话做完整游戏的工作规则：先自检环境、再按三条路线分诊（OpenGame 自动生成 / three.js 起步工程 / 改现有工程），Blender 出模型、交付前过验收闸门；禁止拿到一句话就直接开写
---

# 一句话做完整游戏 · 作业说明书

老板给的往往只有一句话（"做个赛博朋克风格的跑酷小游戏"）。**一句话不等于可以瞎做**——先分诊、再定验收、再执行，最后拿证据交付。

## 0. 开工前先自检（必跑）

```bash
node plugins/game-one-liner/tools/check-env.mjs
```

它会报出 Node / npx / uvx / Blender / OpenGame / 模型 Key 有没有。**缺什么就退到对应路线，不要硬跑**。自检结果原样贴给老板，别自己总结成"环境没问题"。

**配套插件**（插件市场里可装；没装的就说明缺哪个，不要假装有）：

| 插件 | 什么时候要 |
| --- | --- |
| `game-3d-three` | 走 3D 路线（模板来自它） |
| `game-quality-gates` | 每次交付都要（闸门脚本） |
| `game-art-direction` | 定色板/字体/参考 |
| `game-juice-ui` | 做手感与 UI |
| `game-audio` | 加音效音乐 |
| `game-assets` | 找素材、登记许可 |
| `game-mcp-blender` | 已随本插件带一份；如果工作区里再单独加入，以工作区那份为准 |

模板与脚本按这个顺序找：工作区 `plugins/<插件>/...` → 没找到就问老板要不要先加入该插件。**不要自己造一份替代脚本糊过去。**

## 1. 分诊：三句话决定走哪条路

| 老板说的 | 走哪条 | 为什么 |
| --- | --- | --- |
| "一句话给你，直接出个能玩的游戏"、2D 小游戏、原型验证 | **路线 A：OpenGame** | 它自己写代码、自己跑、自己修，产出可玩网页游戏 |
| 3D、第一人称/第三人称、要模型和材质、要上网页 | **路线 B：three.js** | 有起步工程和性能红线，可控 |
| "把我们那个游戏改一下 / 加个功能" | **路线 C：改现有工程** | 先读代码，再说改哪 |

判不准就问老板一句，不要猜。

## 2. 工作规则（违反任何一条就算没做好）

1. **一句话不许直接开写。** 先回 5 行方案：目标平台、核心循环一句话、操作方式、验收标准、预计范围。老板点头再动手。
2. **每一轮都要有产物路径。** 说"做好了"必须给文件路径 + 运行命令 + 截图/录像，否则算没做。
3. **不许把灰模、色块、占位图当成品交付。** 占位可以中途用，交付前必须换掉，并在 `docs/report.md` 列清替换情况。
4. **美术方向先定死**（色板/字体/参考写进 `docs/art-direction.md`，用 `game-art-direction` 技能）。
5. **手感必须有**（输入缓冲、受击反馈、缓动），用 `game-juice-ui` 技能里的数值，别自己发挥。
6. **性能要量**：FPS、drawcall、包体，数字写进报告，不许写"已优化"。
7. **不许抄来源不明的素材**；CC0 也要登记（`game-assets` 技能 + `assets/SOURCES.md`）。
8. **交付前必须过闸门**：`node plugins/game-quality-gates/tools/gate.mjs <项目目录>` 退出码 0 才算完。
9. **不可逆动作（发布/上线/花钱买素材/注册账号）一律 `ask_owner`**，不许替老板决定。
10. **做不了就说做不了**：环境缺件、Key 没配、平台不支持，直接说清卡在哪，给替代方案。

## 3. 路线 A：OpenGame（一句话 → 可玩网页游戏）

前置：自检里 OpenGame 为 OK、`OPENAI_API_KEY` 已设置。

```bash
# 1) 建工程目录（在老板的工作区里，不要建到系统临时目录）
mkdir -p games/<短名> && cd games/<短名>

# 2) 一句话生成：把老板原话写进 -p，别自己"翻译"成技术需求
opengame -p "<老板的原话，加上平台与操作要求>" --yolo

# 3) 它跑完后按提示起开发服务器（或直接开生成的 index.html）
```

验收（缺一不可）：

- `index.html`（或 dist）能直接打开、能玩到结束、能重开；
- 浏览器 console 零 error；
- 拍三档截图（390×844 / 1280×720 / 1920×1080）放进 `docs/shots/`；
- 跑闸门脚本，退出码 0。

失败处理：

- 生成物玩不了 → 先看它自己的日志，再手工修最关键的 1~2 个问题，**不要在自动生成物上反复重跑十次**；
- 连跑两次仍不可玩 → 退回路线 B（three.js）或路线 C，并如实告诉老板"OpenGame 这条路没通，原因是 X"。

## 4. 路线 B：three.js（3D 网页游戏）

```bash
# 用现成起步工程，不要从零搭
cp -r plugins/game-3d-three/templates/vite ./games/<短名>
cd games/<短名> && npm install && npm run dev
```

规则：

- 渲染器设置照 `game-shaders-materials` 技能抄（色彩空间、ACES、环境反射、雾），别自创；
- 模型统一 `.glb`，放 `assets/models/`，体积 ≤ 20MB，加载失败要有兜底；
- 摄像头/操作手感按 `game-juice-ui` 的数值；
- 移动端 30fps 底线，`renderer.info.render.calls ≤ 80`。

## 5. 路线 C：改现有工程

1. 先 `ls` + 读入口文件 + 跑一次现有构建，**确认现状再动手**；
2. 改之前说清"改哪几个文件、为什么、怎么验证"；
3. 改完必须重跑构建 + 闸门，回归一次核心玩法。

## 6. Blender（随包 MCP，只有真要模型才用）

本插件带 Blender MCP（`uvx blender-mcp`）。**它需要本机 Blender 正在运行、且启用了 blender_mcp 插件**，否则工具列表会是空的。

- 工具能用时：让 Blender 建/改模型 → 导出 `.glb` 到 `assets/models/` → 在 three.js 里加载；
- 工具不可用时：**不要反复重试**，直接说"Blender MCP 没连上（原因：…），先用 CC0 模型顶上"，然后从 Quaternius/KayKit/Kenney 找可商用模型；
- 导出规范：单位米、Y 轴向上、面数 ≤ 5 万/件、贴图 ≤ 2048、必须烘焙或打包进 glb；
- 每个模型登记到 `assets/SOURCES.md`（自制就写「自有」）。

## 7. 交付清单

```text
games/<短名>/
  index.html 或 dist/        能直接打开/部署
  assets/ + SOURCES.md       素材与许可
  docs/art-direction.md      色板/字体/参考
  docs/report.md             怎么跑、FPS、console 结论、已知问题
  docs/shots/                三档截图
```

## 8. 汇报话术（只贴证据）

```text
做完了：games/<短名>/
  跑法：npm run dev（或直接开 index.html）
  验收：闸门 0 错误；console 0 error；桌面 61fps / 移动模拟 34fps
  证据：docs/shots/ 三张；docs/report.md
  没做的：音效还是合成音（素材没找到合适的）；已知问题：iOS Safari 首次点击前无声音
```

不许说"完美""非常流畅"这类没有数字的话。
