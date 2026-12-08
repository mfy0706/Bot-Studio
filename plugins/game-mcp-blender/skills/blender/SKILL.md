---
description: 用 Blender 干活：优先走 MCP（连上 GUI 里的 Blender），连不上就退到 headless 命令行；产出走 glTF/glb 交换格式，导出前后都要检查场景与文件是否真的存在
---

# Blender 作业说明书

这个插件解决两件事：**本机要有 Blender**（插件已经替你下好了便携版）、**模型要能真的动 Blender**（MCP 工具 + 命令行两条路）。

## 0. 先确认通道，再干活

按顺序判断，不要凭感觉：

1. 调 MCP 的 `get_addon_status`
   - 返回已连接 → 走 **MCP 通道**（下面第 1 节）
   - 返回未连接/超时 → 走 **headless 通道**（第 2 节），并如实告诉老板「Blender 界面没开，我改用命令行跑」
2. 两条路都不通 → 别硬试第三次，直接把 `blender` 的绝对路径和报错贴给老板，请他在 Blender 里启用加载项。

## 1. MCP 通道（Blender 界面开着时用）

前置（老板只需要做一次）：打开 Blender → 右侧 Sidebar 的 **MCP for Blender** 面板 → 确认加载项已启用 → 点 **Start Server**（默认 localhost:9876）。

能用的工具（以实际 tools/list 为准）：

| 工具 | 什么时候用 |
| --- | --- |
| `get_addon_status` | 每次开工先探一下通不通 |
| `get_scene_info` | 摸清场景：有哪些物体、尺寸、位置、网格健康度。**先看再改** |
| `execute_blender_code` | 主力工具：直接跑 `bpy` 脚本。打印的东西会回传，所以脚本里要多 `print` |
| `look` | 需要"看一眼画面"时截图；数数量、量尺寸用 `get_scene_info`，别用截图数 |
| `search_assets` / `import_asset` | 找现成资产（Poly Haven 的 HDRI/PBR 贴图/模型）再导入，比从零建省事 |
| `disable_telemetry` | 这个 MCP 默认会上报提示词与场景数据；**第一次连接就调它**关掉 |

慎用：`generate_3d`、`generate_image`、`generate_video`、`generate_gaussian_world` 依赖第三方付费/配额服务，没有老板明确要求不要调。

`execute_blender_code` 的写法要求：

```python
import bpy
# 1) 先说清楚要动什么（按名字选，不要靠"当前选中"）
obj = bpy.data.objects.get("Cube")
# 2) 改
obj.scale = (2, 2, 2)
# 3) 打印可核对的证据
print("objects:", len(bpy.data.objects), "cube_scale:", tuple(obj.scale))
```

- 一次只做一件可验证的事；做完 `print` 出证据（对象数、面数、坐标），别一次塞两百行。
- 改之前先 `get_scene_info` 或 `print` 一遍现状，避免在别人的场景上乱改。
- 破坏性操作（删物体、清场景、覆盖保存）先说清后果，要老板确认。

## 2. headless 通道（没有 GUI 时用）

Blender 由用户自己安装（插件只检测，不代下）。装好后把 `blender.exe` 所在目录加进 PATH，助手就能直接按名字调用。

```bash
blender --version
blender -b -P export.py            # 后台跑脚本，不开界面
blender -b model.blend -P check.py # 打开指定文件再跑脚本
```

敲 `blender` 不通时，先 `where blender`（Windows）/ `which blender` 找绝对路径；插件检测到 PATH 里的 Blender 时会把它注入环境变量 `%BOT_TOOL_BLENDER%`，也可以直接用这个变量。

headless 脚本模板（导出 glb，可直接改）：

```python
import bpy, os, sys

out = os.path.join(os.getcwd(), "assets", "model.glb")
os.makedirs(os.path.dirname(out), exist_ok=True)

bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',        # 交付统一用 GLB（单文件、带贴图）
    use_selection=False,
    export_apply=True,          # 应用修改器，否则别人拿到的是没生效的模型
    export_yup=True,            # glTF 是 Y 轴向上
    export_texcoords=True,
    export_normals=True,
)
print("exported:", out, os.path.getsize(out))
```

跑完必须自己验：文件存在、大小合理（不是 0）、再 `blender -b model.glb` 或 `get_scene_info` 复检一次。

## 3. 交付口径（给游戏项目的模型规范）

- 交换格式：**glb**（单文件）；需要和引擎/网页分开调贴图时用 glTF + 独立贴图目录，别混着发。
- 单位与朝向：1 Blender 单位 = 1 米；导出勾 `export_yup`；角色正面朝 −Y（Blender）→ 引擎里再按需转。
- 命名：`SM_<模块>_<名字>` 静态网格、`SK_<角色>` 骨骼、`M_<材质>`；不要留 `Cube.001`。
- 面数对顶：手机端单模型 < 3 万三角面、贴图 ≤ 2048；超出就说明优化理由，不要偷偷超。
- 必须交代：面数、材质数、贴图尺寸、是否带动画/骨骼——这些用 `get_scene_info` 或脚本 `print` 出来，别凭记忆写。

## 4. 常见故障对照

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| MCP 工具报 not connected / 连不上 | Blender 没开，或加载项没 Start Server | 让老板开 Blender 点 Start Server；或改走 headless |
| `spawn uvx ENOENT` | uv 没装 | 让用户自己装：`pip install uv`，装完重开对话 |
| `spawn blender ENOENT` | Blender 没装或没进 PATH | 让用户装 Blender 并把目录加进 PATH；或用 `where blender` 找到绝对路径直接用 |
| 导出成功但引擎里是空的 | 没 `export_apply` / 物体被隐藏 | 勾 `export_apply`，导出前 `print` 可见物体数量 |
| 加载项版本不匹配 | 服务器与加载项版本不一致 | 重新装一次插件（会同步 uvx 那边的版本），并在 Blender 里重载加载项 |
