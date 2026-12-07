---
description: 交付前必须过的验收闸门：必交文档、素材许可、包体与单资源预算、占位残留、HTML 基础项、报告证据；用本地脚本 tools/gate.mjs 一键检查并返回退出码，附性能预算与三档设备验收口径
---

# 交付闸门作业说明书

"做完了"这三个字，必须由**命令输出**证明，而不是由语气证明。这个插件给一条能反复跑的闸门。

## 1. 一条命令

```bash
node plugins/game-quality-gates/tools/gate.mjs <项目目录>
```

- 退出码 `0`：可以交付（可能带警告，警告要在 `docs/report.md` 里说明）。
- 退出码 `1`：**不许交付**，按 FAIL 逐条修。

它检查：

| 项 | 规则 |
| --- | --- |
| 必交文档 | `docs/art-direction.md`、`docs/report.md`；有 `assets/` 就要求 `assets/SOURCES.md` |
| 入口 | 有 `index.html` 或 `dist/`，否则直接 FAIL |
| 包体 | `dist/` ≤ 8MB（首包），超了先压资源再谈优化 |
| 单资源 | 模型 ≤ 20MB、贴图 ≤ 4MB、HDRI ≤ 12MB、音频 ≤ 3MB |
| 占位残留 | 源文件里的「占位/placeholder/TODO/FIXME」只警告，但必须在报告里交代 |
| HTML | 必须有 `<title>`、`viewport`；直接引远程脚本会警告（离线白屏风险） |
| 报告质量 | ≥ 200 字，且含 FPS/console 的结论，否则警告 |

## 2. 性能预算（硬指标）

| 指标 | 桌面 | 移动 |
| --- | --- | --- |
| 帧率 | ≥ 55fps（p95 帧时间 ≤ 18ms） | ≥ 30fps（p95 ≤ 33ms） |
| 首次可交互 | ≤ 3s | ≤ 5s（4G） |
| 首包 | ≤ 5MB | ≤ 3MB |
| drawcall | ≤ 150 | ≤ 80 |
| 三角面 | ≤ 30 万 | ≤ 8 万 |
| 堆内存 | ≤ 300MB | ≤ 150MB |
| console error | 0 | 0 |

测量方式（都要留证据）：

```bash
# 桌面：Lighthouse 出报告（对本地起的静态服务）
npx lighthouse http://localhost:5173 --only-categories=performance --chrome-flags="--headless" --output=html --output-path=docs/lighthouse.html
```

- 场景内实时：接 [mrdoob/stats.js](https://github.com/mrdoob/stats.js)（MIT）显示 FPS/MS/内存，截图放进 `docs/shots/`。
- WebGL 调用排查：[BabylonJS/Spector.js](https://github.com/BabylonJS/Spector.js)（MIT）抓一帧看 drawcall 与纹理。
- 参考基线：[GoogleChrome/lighthouse](https://github.com/GoogleChrome/lighthouse)（Apache-2.0）。

## 3. 三档设备验收（必须真跑）

| 档位 | 模拟方式 | 要看什么 |
| --- | --- | --- |
| 低端 | Chrome DevTools 4x CPU 降速 + 弱网 Fast 3G | 能否进游戏、是否卡死、加载条是否动 |
| 中端 | 默认 + 移动尺寸 390×844 | 触屏操作是否顺手、UI 是否遮挡 |
| 桌面 | 1280×720、1920×1080 | 是否拉伸、字体是否模糊 |

每档截 1 张图 + 记 1 条 FPS 数字，写进 `docs/report.md` 的表格：

```markdown
| 设备/档位 | FPS | 首屏 | 备注 |
| --- | --- | --- | --- |
| 4x 降速 | 34 | 4.8s | 音乐加载慢，已改懒加载 |
```

## 4. 交付前 12 条自查

1. `gate.mjs` 退出码 0。
2. 从零打开（清缓存）能玩到结束。
3. 失败与重开都正常，不残留上一局状态。
4. 窗口从 390 拉到 1920，UI 不错位。
5. 静音开关有效，刷新后保持。
6. 切标签页 10 秒回来，不卡死、音频不叠加。
7. console 无 error、无未捕获 Promise。
8. 所有素材在 `SOURCES.md` 登记，许可可商用。
9. `docs/report.md` 有 FPS、console 结论、已知问题。
10. 构建命令能一次跑通（退出码 0）。
11. 没有把 `node_modules`、`.env`、密钥打进交付物。
12. 老板要的上架材料（截图、图标、简介）齐了。

## 5. 常见"看起来做完了"的假交付

- 只在自己机器上跑过，没清缓存试。
- 只测了 1920 宽屏，手机上一片挤压。
- FPS 只在静止时看，一打怪就掉到 20。
- 素材许可是"网上找的"，一问三不知。
- 报告写"已优化"，没有前后对比数字。
- TODO 留在代码里，交接的人不敢动。
