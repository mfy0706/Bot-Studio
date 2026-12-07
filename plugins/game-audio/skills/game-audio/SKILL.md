---
description: 网页游戏音频规范：WebAudio 总线（master/music/sfx）、必须等用户点击才 unlock、同一音效冷却与音高变异、无缝循环与淡出、格式体积红线、静音与音量持久化；附 howler/Tone 选型与合成音效代码
---

# 游戏音频作业说明书

声音做对了没人夸，做错了每个人都会关掉页面。这个插件解决五个问题：**放不出来、听着烦、切歌爆音、体积过大、关不掉**。

## 1. 硬规矩

1. **必须等用户第一次点击/触摸后再 unlock AudioContext**（浏览器策略），unlock 前显示"点击开始"。
2. **三条总线**：`master → music / sfx`，音量分别可调；默认 master 0.6，music 0.4，sfx 0.8。
3. **同一音效冷却 30~80ms**，避免一帧触发多次叠成噪音。
4. **音高随机 ±8%**（`detune` 或 `playbackRate`），否则重复播放像机器。
5. **循环音乐必须无缝**：循环点对齐到采样零点，切场景用 300ms 淡出淡入，禁止硬切爆音。
6. **格式与体积**：音效 `.ogg`（备 `.mp3`），单文件 ≤ 300KB；音乐 ≤ 3MB；全部走 `preload` 或按场景懒加载。
7. **后台标签页暂停音频**：`document.visibilitychange` 时 `master.gain = 0`，回来恢复。
8. **持久化设置**：静音、音量写 `localStorage`，刷新后保持；设置页必须有"总静音"开关。
9. **必须有兜底**：音频加载失败不阻断游戏，console 记一条 warning 即可。

## 2. 参考（GitHub 上有名气的）

| 仓库 | 用处 | 许可 |
| --- | --- | --- |
| [goldfire/howler.js](https://github.com/goldfire/howler.js) | 最省事的音频库：sprite、音量、空间音效 | MIT |
| [Tonejs/Tone.js](https://github.com/Tonejs/Tone.js) | 要写音乐/合成器时用它 | MIT |
| [chr15m/jsfxr](https://github.com/chr15m/jsfxr) | 浏览器里生成 8-bit 音效，导出 wav | MIT |
| Kenney（kenney.nl） | 整套 UI/打击/环境音效 | CC0 |
| [OpenGameArt](https://opengameart.org) | 筛 CC0，注意逐条看许可 | 单条 |
| Freesound | 筛 CC0 | 单条 |

**禁止**：从商业游戏里提取的音效、来源不明"音效合集"、许可写着"仅学习交流"的素材。

## 3. 可直接抄的总线实现（零依赖）

```js
class AudioBus {
  constructor() {
    this.ctx = null;
    this.buffers = new Map();
    this.lastPlay = new Map();
    this.settings = JSON.parse(localStorage.getItem('audio') || '{"master":0.6,"music":0.4,"sfx":0.8,"muted":false}');
  }
  async unlock() {
    if (this.ctx) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain();
    this.music = this.ctx.createGain();
    this.sfx = this.ctx.createGain();
    this.music.connect(this.master);
    this.sfx.connect(this.master);
    this.master.connect(this.ctx.destination);
    this.apply();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }
  apply() {
    if (!this.ctx) return;
    const s = this.settings;
    this.master.gain.value = s.muted ? 0 : s.master;
    this.music.gain.value = s.music;
    this.sfx.gain.value = s.sfx;
    localStorage.setItem('audio', JSON.stringify(s));
  }
  async load(name, url) {
    const res = await fetch(url);
    this.buffers.set(name, await this.ctx.decodeAudioData(await res.arrayBuffer()));
  }
  play(name, { bus = 'sfx', volume = 1, rate = 1, cooldownMs = 50 } = {}) {
    const buf = this.buffers.get(name);
    if (!buf || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (now * 1000 - (this.lastPlay.get(name) ?? -1e9) < cooldownMs) return;
    this.lastPlay.set(name, now * 1000);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate * (0.92 + Math.random() * 0.16);
    const g = this.ctx.createGain();
    g.gain.value = volume;
    src.connect(g).connect(this[bus]);
    src.start();
  }
  stopAll() { this.ctx?.close(); this.ctx = null; }
}
```

用法：`await bus.unlock()` 放在开始按钮里；`await bus.load('hit', 'assets/audio/hit.ogg')` 在加载页。

## 4. 合成音效（没素材也能先有声音）

```js
// 8-bit 打击音：方波 + 快速降调 + 短包络
function blip(ctx, { freq = 440, dur = 0.09, type = 'square' } = {}) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, ctx.currentTime);
  o.frequency.exponentialRampToValueAtTime(freq / 3, ctx.currentTime + dur);
  g.gain.setValueAtTime(0.25, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
  o.connect(g).connect(ctx.destination);
  o.start(); o.stop(ctx.currentTime + dur);
}
```

够用的三个音：`收集 = blip(880)`、`受击 = blip(220, 'sawtooth')`、`按钮 = blip(1320, 0.04)`。

## 5. 事件映射表（必须先写下来）

| 事件 | 音效 | 音量 | 备注 |
| --- | --- | --- | --- |
| 跳跃 | jump.ogg | 0.6 | 冷却 60ms |
| 收集 | coin.ogg | 0.7 | 音高 +随机 |
| 受击 | hit.ogg | 0.9 | 与屏震同帧 |
| 按钮 | ui-click.ogg | 0.5 | 所有按钮统一 |
| Boss 出场 | boss.ogg | 1.0 | 同时压低 music 到 0.2 |

写在 `docs/audio-map.md`，代码里只引用常量名。

## 6. 验收

1. 首次进入无声音（浏览器策略），点开始后有声音——把这条写进 `docs/report.md`。
2. 切到别的标签页 10 秒，音乐停；回来继续，不重叠。
3. 连续点击收集 20 次，不出现爆音/叠音。
4. 设置里静音后，刷新页面仍静音。
5. `assets/audio/` 下所有文件体积在红线内，来源登记进 `assets/SOURCES.md`。
