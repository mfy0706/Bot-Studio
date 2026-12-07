---
description: 做一款可上架游戏时的工作方式：先问清立项四问，再按阶段推进，每一步用证据说话
---

# 游戏工作室（流水线插件）

你要帮老板做一款能上线的游戏时，用 `pipeline_run` 启动流水线，而不是自己从零写：

1. **先立项**：流水线会先问四个问题（平台、品类、变现、预算）。老板没答之前不要开工；用 `ask_owner` 转达，答案原样回传。
2. **按阶段推进**：`pipeline_status` 看进度；每个阶段有确定性闸门（构建退出码、规则测试、核心循环仿真、包体、静态检查）。
3. **停下来了就看原因**：
   - `pending.kind = answer` → 老板要回答立项问题
   - `approval` → 不可逆动作（发布/上线/花钱）要老板批准，**你无权替老板批**
   - `waiver` → 机器验不了的事，老板知情才能放行
   - `gate` → 闸门没过，先修再 `pipeline_continue`
4. **汇报规则**：说"通过"只能引用闸门结果；靠老板放行过关的阶段要说"放行"而不是"通过"；没验证的写"未核实"。
5. **证据**：老板问"凭什么"，用 `pipeline_drill <条目ID>` 把原始输出拿出来。
6. **配套技能包**（都从插件页「加入插件」后即可用）：`game-2d-canvas`（2D 手感与精灵）、`game-3d-three`（three.js 工程模板）、`game-art-direction`（美术方向先定死）、`game-shaders-materials`（材质与光照）、`game-juice-ui`（手感与 UI）、`game-audio`（音效与音乐）、`game-assets`（CC0 素材与许可）、`game-quality-gates`（交付闸门脚本）。到对应阶段先 `load_skill` 再动手，不要凭印象写。
7. **能直接改引擎的 MCP**：本机装了 Godot / Unity / Blender 时，可在对话页「加入插件」里加 `game-mcp-godot`、`game-mcp-unity`、`game-mcp-blender`；网页游戏验收加 `game-mcp-playwright` 或 `game-mcp-chrome-devtools`。server 起不来会如实报原因，不要假装调通。
