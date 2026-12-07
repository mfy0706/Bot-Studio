---
description: 网页 3D 的材质与着色器规范：PBR 参数别瞎调、IBL+色调映射要有、阴影与雾要控成本、后处理要克制、GLSL 要能跑在手机上；附可直接抄的 three.js 设置与噪声音色器
---

# 材质与着色器作业说明书

灰模打一盏平行光，和"有质感"之间差的是这四件事：**光照模型、材质参数、环境反射、后处理克制**。本插件给可执行的规范，不给玄学。

## 1. 硬规矩

1. **渲染器一次配好**：`outputColorSpace = SRGBColorSpace`、`toneMapping = ACESFilmicToneMapping`、`toneMappingExposure` 在 0.9~1.2。写错这两行，后面怎么调都是灰的。
2. **必须有环境光来源**：要么 HDRI（`RGBELoader` + `PMREMGenerator`），要么 `RoomEnvironment`。只用 `AmbientLight` 等于没有反射，金属会变黑块。
3. **金属度只有 0 或 1**：`metalness` 别填 0.3、0.6 这种中间值（那是"脏"的来源）；介于两者之间的材质请用 0 加贴图。
4. **粗糙度靠贴图不靠手调**：同一材质内 `roughness` 差异用 roughnessMap 表达；纯色块至少给 0.55~0.85。
5. **阴影只给一盏灯**：`shadow.mapSize` ≤ 2048，`camera` 收紧到场景范围（`shadow.camera.left/right/top/bottom`），否则阴影糊成一片。
6. **雾必须开**：`scene.fog = new THREE.Fog(背景色, 近, 远)`，让远景自然淡出；没有雾的 3D 一定有"贴在纸上"的廉价感。
7. **后处理最多两样**：Bloom 或 Vignette 二选一再加色调映射。叠加三四层后处理 = 手机上直接 20fps。
8. **自定义着色器必须能降级**：片元里循环次数固定且 ≤ 8，禁止在片元里写 `while` 与动态长度循环；移动端自动切到低配版本（少一层噪声/少一次采样）。
9. **每个材质给 fallback**：加载贴图失败要退回纯色，不许整块变紫或变黑。

## 2. 参考（GitHub 上有名气的）

| 仓库 | 用处 | 许可 |
| --- | --- | --- |
| [mrdoob/three.js](https://github.com/mrdoob/three.js) | 官方 examples/jsm 里有现成材质与后处理 | MIT |
| [patriciogonzalezvivo/thebookofshaders](https://github.com/patriciogonzalezvivo/thebookofshaders) | GLSL 入门到噪声，例子可直接改 | 代码 MIT / 文字 CC-BY-NC-SA（只学思路） |
| [greggman/webgl-fundamentals](https://github.com/greggman/webgl-fundamentals) | WebGL 原理与矩阵/纹理，排错用 | MIT |
| [KhronosGroup/glTF-Sample-Assets](https://github.com/KhronosGroup/glTF-Sample-Assets) | 标准 PBR 测试模型（验证你的光照对不对） | 各模型单独许可 |
| [pmndrs/drei](https://github.com/pmndrs/drei) | React 场景常用件（Environment/SoftShadows） | MIT |

## 3. 可直接抄的渲染器与光照

```js
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); // 上限 2，手机上就是这行救命
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

// 环境反射：不用下载 HDRI 也能有质感
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

// 主光（唯一投影来源）
const key = new THREE.DirectionalLight(0xffe6c4, 2.2);
key.position.set(6, 10, 6);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 60 });
key.shadow.bias = -0.0005;
scene.add(key);

// 补光：不投影，只提亮暗部
scene.add(new THREE.HemisphereLight(0x9fc4ff, 0x3a2f2a, 0.6));

// 雾：颜色取背景色，远端淡出
scene.fog = new THREE.Fog(0x1a1c24, 22, 70);
```

## 4. 材质速查

| 想要 | 参数 |
| --- | --- |
| 哑光布料/石头 | `MeshStandardMaterial({ roughness: 0.85, metalness: 0 })` |
| 塑料 | `roughness: 0.4, metalness: 0, clearcoat 用 MeshPhysicalMaterial` |
| 金属 | `roughness: 0.25~0.45, metalness: 1` + 必须有 environment |
| 玻璃/水面 | `MeshPhysicalMaterial({ transmission: 1, roughness: 0.05, thickness: 0.5 })`（手机上慎用） |
| 卡通/描边 | `MeshToonMaterial` + 背面放大 1.03 的描边网格 |
| 草地/地面 | 用 `repeat` 贴图 + 顶点位移，别堆几何体 |

贴图设置一律：

```js
tex.colorSpace = THREE.SRGBColorSpace; // 只有颜色贴图要设，法线/粗糙度不能设
tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
```

## 5. GLSL：够用的噪声（可换成渐变色块）

```glsl
// 2D value noise，片元里最多叠 4 次
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), u.x),
             mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), u.x), u.y);
}
```

- 用 `varying` 传 UV 而不是在片元里算世界坐标（贵）。
- 时间参数 `uniform float uTime` 由 JS 每帧传，不要在着色器里 `performance.now()`。
- 移动端降级：`const int OCTAVES = LOW_QUALITY ? 2 : 4;` 用 `#define` 或 uniform 控制。

## 6. 性能红线

- 单帧 drawcall ≤ 150（用 `renderer.info.render.calls` 实测）。
- 三角面 ≤ 30 万（桌面）/ 8 万（移动）。
- 单张纹理 ≤ 2048（移动）/ 4096（桌面）。
- 后处理链 ≤ 2 个 pass。
- 任何一帧 `renderer.info.render.triangles` 暴涨 → 检查是不是每帧 new 几何体。

## 7. 验收（必须有证据）

1. `docs/shots/` 里贴同一机位三张：无环境光、有环境光、开启后处理——说明差别。
2. console 无 GL 报错（`THREE.WebGLProgram: Shader Error` 一个都不许有）。
3. `renderer.info` 的 calls/triangles 数字写进 `docs/report.md`。
4. 手机尺寸模拟下跑 30 秒，FPS 不低于 30。

## 8. 常见翻车点

- `outputColorSpace` 没设 → 全场景发灰发白。
- `metalness: 1` 但没 environment → 金属变黑。
- 所有物体 `castShadow` + `receiveShadow` + 大范围 shadow camera → 阴影锯齿、帧率腰斩。
- 着色器里写 `for (int i = 0; i < uCount; i++)` 且 `uCount` 变化 → 部分手机会编译失败或极慢。
- 后处理把 UI 也一起模糊了 → UI 要放在独立 `scene` 或用 CSS 覆盖层。
