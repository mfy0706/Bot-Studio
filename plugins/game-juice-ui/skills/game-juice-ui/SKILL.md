---
description: 游戏手感与 UI 的量化规范：输入缓冲/coyote/hitstop/屏震上限/缓动/数字滚动/粒子/音画同步，加上开始-暂停-结束-重开四页流程与按钮四态；每条给可测的数值
---

# 手感与 UI 作业说明书（Juice）

玩家说不出"手感好"，但一定说得出"这游戏有点钝"。钝的原因基本就这几个：**输入没缓冲、动作没反馈、镜头不动、数字直接跳、UI 是系统默认按钮**。这个插件把每一条变成可测的数字。

## 1. 硬规矩（可测的）

1. **输入缓冲**：跳跃/攻击键按下后 100~150ms 内落地或被允许时立即生效（`bufferTimer`）。
2. **Coyote time**：离开平台后 80~120ms 内仍可跳。
3. **hitstop**：命中/受击时全局时间缩放为 0，持续 40~80ms（Boss 受击可到 100ms），不许超过 120ms。
4. **屏震上限**：位移 ≤ 6px（逻辑像素）、时长 ≤ 200ms、带衰减；设置里必须能给"关屏震"。
5. **所有数值都缓动**：血条、分数、冷却用 `lerp(cur, target, 1 - exp(-dt * k))`，`k` 取 8~16，不许直接赋值。
6. **每个操作至少两路反馈**：视觉（缩放/闪光/粒子/屏震）+ 声音（音高随机 ±8%）。只有一路就算没做。
7. **按钮四态**：常态/悬停/按下/禁用，按下必须有 0.95 缩放或位移反馈；点击区 ≥ 44×44 逻辑像素。
8. **四页 UI 齐全**：开始页、游戏中 HUD、暂停页、结算页；每页都能用手柄/键盘/触屏返回。
9. **动能切场景不黑屏**：切换用 200ms 淡入淡出或滑动，禁止硬切。
10. **验收要用录像或数值**：给出"按键→生效"的延迟测量（`performance.now()` 打点）与 FPS，两样都写进 `docs/report.md`。

## 2. 四件事的代码骨架

```js
// 1) 固定步长 + 时间缩放（hitstop 就用 timeScale）
const STEP = 1 / 60;
let acc = 0, timeScale = 1, hitstop = 0;
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1); last = now;
  if (hitstop > 0) { hitstop -= dt; timeScale = 0; } else timeScale = 1;
  acc += dt * timeScale;
  while (acc >= STEP) { update(STEP); acc -= STEP; }
  render(acc / STEP);
  requestAnimationFrame(frame);
}

// 2) 跳跃：缓冲 + coyote
const JUMP_BUFFER = 0.12, COYOTE = 0.1;
let buffer = 0, airTime = 0;
function onJumpPress() { buffer = JUMP_BUFFER; }
function update(dt) {
  buffer = Math.max(0, buffer - dt);
  airTime = grounded ? 0 : airTime + dt;
  if (buffer > 0 && airTime < COYOTE) { vy = -JUMP_V; buffer = 0; airTime = COYOTE; }
}

// 3) 屏震（带衰减，且给玩家开关）
let shake = 0;
function shakeIt(v) { if (shakeEnabled) shake = Math.min(shake + v, 6); }
// render 里：const s = shake; shake *= 0.88; ctx.translate((Math.random()-0.5)*s, (Math.random()-0.5)*s);

// 4) 数字缓动（血条/分数）
scoreShown += (score - scoreShown) * (1 - Math.exp(-dt * 12));
```

## 3. 缓动速查（别再用 linear）

| 场景 | 曲线 |
| --- | --- |
| UI 弹出 | `cubic-bezier(.2,.9,.3,1.2)`（轻微过冲） |
| 伤害数字上飘 | `easeOutCubic`，400ms，同时淡出 |
| 相机跟随 | 指数平滑 `1 - exp(-dt*8)` |
| 冷却遮罩 | `linear`（进度必须线性，否则误导玩家） |
| 场景转场 | `easeInOutQuad`，200~300ms |

CSS 里直接用：`transition: transform .18s cubic-bezier(.2,.9,.3,1.2);`，注意 `prefers-reduced-motion` 时要降级成无动画。

## 4. UI 规范

```text
HUD 层级：场景(0) → 特效(1) → HUD(2) → 弹窗(3) → 加载遮罩(4) → toast(5)
字号阶梯：12 / 14 / 18 / 24 / 32（逻辑像素），正文 ≥ 12
面板：底 rgba(20,22,28,.85) + 1px 描边 + 圆角 8
按钮：最小 44×44；按下 transform: scale(.95)
配色：状态色只用一套（危险 #E4572E / 成功 #4ADE80 / 提示 #60A5FA）
```

触屏特别注意：

- 拇指区在屏幕下半部，主要按钮不要放右上角。
- 虚拟摇杆死区 10%，外观要跟手（按下即跟，不要先吸附）。
- 双击缩放要禁：`touch-action: none; user-select: none;`。

## 5. 音画同步

- 音效在**状态改变的那一帧**播放，不要等动画回调。
- 同一音效 30ms 内不要重复播放（否则叠成噪音），用冷却表。
- 音高随机 `pitch = 0.92 + Math.random() * 0.16`。
- 关键节奏（Boss 蓄力、连击）配音乐重音，让玩家"听得出时机"。

## 6. 反例清单（出现任意一条就打回）

- 按了跳，角色要 200ms 后才动。
- 吃到金币只加分，不闪、不震、不出声。
- 血条瞬间从 100 掉到 30。
- 死亡直接重开，没有结算页。
- 按钮 hover 没变化，按下去也没反馈。
- 屏震 20px 且不能关，玩十分钟想吐。
- 暂停后背景还在跑，回来时角色已经被打死。

## 7. 验收口径

1. 输入延迟：`keydown` 到角色速度变化 ≤ 1 帧（16.7ms），把测量代码和数字贴出来。
2. 手感参数集中在一个文件（如 `src/feel.js`），改数值就能调，不许散落各处。
3. 录一段 10 秒操作视频或 3 张关键帧截图，放 `docs/shots/`。
4. `docs/report.md` 写清：哪些反馈做了、哪些没做、为什么。
