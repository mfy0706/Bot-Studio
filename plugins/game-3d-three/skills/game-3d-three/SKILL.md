---
description: 用 Three.js 做「有质感」的 3D 游戏：先定美术方向、先找 CC0 资产，再搭 PBR 场景与后处理；禁止拿方块/球体堆出来的几何场景当成品
---

# 3D 游戏（Three.js）作业说明书

这个插件解决老板最常骂的一件事：**AI 做的游戏像几何体堆出来的，又土又难看**。土不是引擎的错，是流程的错——没定风格、没找资产、没光照、没后处理、UI 用默认样式。照下面的顺序做事，每一步都要留证据。

## 0. 先用模板，别从零写

插件目录（已复制进你的工作区）：

- `plugins/game-3d-three/templates/single-html/index.html`：**单 HTML、免构建**，双击就能跑。适合快速出可玩原型、给老板看效果。
- `plugins/game-3d-three/templates/vite/`：**可构建工程**（Vite + three）。适合做完整游戏、要上架/要分包。
- `plugins/game-3d-three/assets/`：放你下载的模型/贴图/HDRI，附 `SOURCES.md` 记录来源与许可。

开工第一步：把选中的模板**整份复制**到项目目录（如 `game/` 或老板指定的目录），再在副本上改。不要直接改插件目录里的原件。

## 1. 硬规矩（违反任何一条就算没做好）

1. **不许只用 BoxGeometry / SphereGeometry / CylinderGeometry 原样堆场景当交付。** 这些只能做灰盒和占位；交付前必须换成有细节的资产（glTF 模型、程序化建模的 Lathe/Extrude/Tube、带贴图的 PBR 材质）。
2. **先定美术方向，写进 `docs/art-direction.md`**：一句话风格（例：低多边形海岛 / 赛博夜城 / 写实废墟）、主色 3 个（给十六进制）、光照基调（黄昏/正午/夜景霓虹）、参考图链接。没写这份文件不许开始搭场景。
3. **先找资产再动手。** 用联网工具/命令行去这些 CC0 或免费商用库找，下载后登记进 `assets/SOURCES.md`（名称、作者、来源链接、许可、本地文件路径）：
   - Poly Haven（HDRI、PBR 材质、模型，全 CC0）
   - Kenney（2D/3D 素材包，CC0）
   - Quaternius（低多边形模型，CC0）
   - KayKit（角色/场景包，CC0）
   - Sketchfab 筛选 CC0 / CC-BY（CC-BY 要写署名）
   下载前先看许可；许可不明的一律不用。
4. **光照三件套必须有**：环境贴图（RoomEnvironment 或 HDRI）+ 一盏投影主光（DirectionalLight，`castShadow`）+ 能接影的地面/物体（`receiveShadow`）。
5. **色彩管线必须对**：`renderer.outputColorSpace = THREE.SRGBColorSpace`、`renderer.toneMapping = THREE.ACESFilmicToneMapping`、贴图设 `colorSpace`；不设就会出现"灰扑扑/过曝"。
6. **必须有一层后处理**：至少 `EffectComposer + RenderPass + UnrealBloomPass + OutputPass`，可选暗角（模板里有）。后处理是"电影感"最便宜的一步。
7. **必须有 UI/HUD 和完整流程**：开始页、加载进度、暂停、重开、得分/生命；UI 不许用浏览器默认按钮，用模板里的样式改。
8. **验收要有证据**：浏览器打开无 console 报错；用截图核对画面；Vite 工程必须 `npm run build` 退出码 0；最后写 `docs/report.md`（怎么跑、资产来源、已知问题、目标帧率与实测帧率）。

## 2. 推荐顺序

1. **立项三问**（老板没答就问 `ask_owner`）：平台（桌面网页/手机）、品类（跑酷/射击/解谜/经营）、参考作品。
2. **美术方向**：写 `docs/art-direction.md`，定风格、配色、光照。
3. **资产清单**：先列要什么（角色、场景件、地面材质、HDRI、音效），再找，再登记。
4. **灰盒**：用原语快速验证玩法和镜头，**明确标注"灰盒"**，别拿它交付。
5. **换皮**：灰盒通过后，逐个替换为真实资产 + PBR 材质，统一色调。
6. **光照与后处理**：环境贴图、主光阴影、雾、Bloom、暗角。
7. **玩法与手感**：输入（键鼠/触屏）、相机跟随、受击反馈、音效。
8. **UI/HUD 与流程**：开始/暂停/结束/重开。
9. **性能**：看帧率，合并 draw call（InstancedMesh）、限制阴影贴图 2048、贴图压缩、移动端降档。
10. **自验与汇报**：截图 + console + build 结果一起交给老板。

## 3. 常见"土"的原因（自查清单）

- 默认灰白材质、没有环境贴图 → 换成 PBR + IBL。
- 没有阴影、没有雾 → 场景像悬浮在真空里。
- 几何原语直接当模型 → 换成 glTF 或程序化精细建模。
- 相机死板、没有缓动 → 用阻尼跟随 / 目标点插值。
- UI 是默认白底黑字 → 统一字体、字重、字距、半透明毛玻璃。
- 没有动画和音效 → 至少让主角有 idle/移动动画（glTF AnimationMixer）。
- 色彩不统一 → 用一个主色 + 一个点缀色，全部 UI/特效/光照向它靠。

## 4. 技术要点速查

- 加载：`GLTFLoader` + `LoadingManager`，onProgress 驱动加载条；失败要显示原因，不能白屏。
- 动画：`AnimationMixer` + `clipAction`，切换用 `crossFadeTo`，别硬切。
- 材质：`MeshStandardMaterial` / `MeshPhysicalMaterial`；金属度/粗糙度别都填 0 或 1。
- 环境：`PMREMGenerator` + `RoomEnvironment`（免下载）或 HDRI（`RGBELoader`）。
- 阴影：`light.shadow.mapSize = 2048`，收紧 `shadow.camera` 范围，别让阴影糊成一片。
- 后处理顺序：Render → Bloom → OutputPass；开了 OutputPass 就别再手动 sRGB 转换。
- 性能：`renderer.setPixelRatio(Math.min(devicePixelRatio, 2))`；同屏物体多用 `InstancedMesh`；不可见时停渲染。
- 调试：临时加 `?debug=1` 显示帧率/三角面数，交付时可关。

## 5. 交付物

```text
game/
  index.html            （单 HTML 模板）或 vite 工程
  assets/               模型、贴图、音效
  assets/SOURCES.md     每个资产的来源与许可
  docs/art-direction.md 美术方向
  docs/report.md        运行方式、验收证据、已知问题
```

汇报时只贴关键证据：截图路径、console 输出、build 退出码。不要只说"做好了"。
