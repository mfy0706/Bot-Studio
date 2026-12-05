---
description: 游戏素材的来源、许可、命名、目录、优化与自检规范：只用可商用素材，逐个登记来源，交付前用本地脚本查一遍
---

# 游戏资产作业说明书

目标：**不把来路不明的素材带进交付，不把 30MB 的模型塞进网页游戏**。所有素材必须能回答三个问题：从哪来、什么许可、放在哪。

## 1. 目录与命名（照这个来）

```text
assets/
  SOURCES.md          每个资产的来源与许可（必填）
  manifest.json       游戏运行时读的逻辑名 → 文件映射
  models/             .glb / .gltf（优先 .glb）
  textures/           .webp / .png / .ktx2
  hdri/               .hdr / .exr
  audio/              .ogg / .mp3
  fonts/              .woff2
```

- 文件名：全小写 + 连字符，英文，不带空格与中文（例：`hero-idle.webp`、`rock-01.glb`）。
- 同一素材的变体用后缀：`-01`、`-02`；状态用语义：`-idle`、`-run`、`-hurt`。
- 不用 `final`、`new`、`copy`、`最终版` 这类名字。

## 2. 来源（只要可商用的）

| 来源 | 内容 | 许可 | 备注 |
| --- | --- | --- | --- |
| Poly Haven | HDRI / PBR 材质 / 模型 | CC0 | 有 API，可批量取 |
| Kenney | 2D/3D 素材、UI、音效 | CC0 | 最省事的整套素材 |
| Quaternius | 低多边形角色/场景 | CC0 | 风格统一，适合小游戏 |
| KayKit | 角色/地牢/城堡套件 | CC0 | 注意保留原包说明 |
| OpenGameArt | 杂项 | 看单件 | 必须筛 CC0 或 CC-BY |
| itch.io 免费包 | 杂项 | 看单件 | 很多只许非商用，逐条看 |
| Google Fonts | 字体 | OFL | 别用系统字体当美术字体 |

**禁止**：来源不明的"素材包合集"、破解/提取自商业游戏的资源、许可写着"仅学习交流"的素材。

## 3. 登记格式（SOURCES.md）

必须是 6 列的 Markdown 表格，自检脚本就按这个解析：

| 名称 | 类型 | 作者 | 来源链接 | 许可 | 本地路径 |
| --- | --- | --- | --- | --- | --- |
| hero-idle | 贴图 | Kenney | https://kenney.nl/assets/... | CC0 | assets/textures/hero-idle.webp |

- 许可能写：`CC0`、`CC-BY-4.0`、`OFL`、`MIT`、`自有`、`免费商用`。写"网上找的/未知"会被脚本判为可疑。
- CC-BY 必须在游戏「关于/开始页」给署名，署名文字写进 `docs/report.md`。

## 4. manifest.json（推荐）

游戏代码不要写死文件路径，统一从清单取：

```json
{
  "hero": { "file": "models/hero.glb", "license": "CC0", "author": "Quaternius" },
  "coin": { "file": "textures/coin.webp", "license": "CC0", "author": "Kenney" }
}
```

## 5. 优化（先瘦身再交付）

```bash
# glTF/GLB：压纹理、去冗余、Draco（体积通常降 50%+）
npx @gltf-transform/cli optimize in.glb out.glb --compress draco --texture-compress webp

# 贴图：转 WebP 并限尺寸（长边 2048 封顶；移动端 1024）
ffmpeg -i in.png -vf "scale='min(2048,iw)':-2" out.webp

# 音频：统一 OGG，单声道 44.1k 足够
ffmpeg -i in.wav -ac 1 -ar 44100 -q:a 4 out.ogg
```

体积红线（脚本会查）：模型 ≤ 20MB、单张贴图 ≤ 4MB、HDRI ≤ 12MB、音频 ≤ 3MB；超了就压，压不下来就换素材。

## 6. 交付前自检（必须跑）

```bash
node plugins/game-assets/tools/verify-assets.mjs <项目目录>
```

它会检查：

- `SOURCES.md` 里登记的每个文件是否真的存在；
- 每个资产是否都有可商用许可；
- `assets/` 里有没有**未登记**的文件；
- 体积是否超红线；
- 有 `manifest.json` 时，清单引用的文件是否存在。

有错误（exit code 1）就不许交付；警告要在 `docs/report.md` 里说明。

## 7. 安全

- 只从本文档列出的站点下载；下载站给的压缩包先看目录结构，别执行里面的 `.exe`、`.sh`、`.bat`。
- 不跑素材包里附带的"安装器/脚本"；需要转换就用上面的标准命令。
- 模型/贴图里带外链的 `.gltf`（引用远程纹理）要改成内嵌或本地化，避免交付后图片裂开。
