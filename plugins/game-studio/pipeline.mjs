// 游戏工作室插件的流水线入口：复用旧 bot 的控制平面（拆解 / 闸门 / 强制上报 / 证据链），不重写。
// ctx.legacyBotRoot = 旧 bot 根目录（含 src/orchestrator.js），由 Studio 在加载时传入。
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function create(ctx) {
  const root = ctx.legacyBotRoot;
  const mod = await import(pathToFileURL(path.join(root, 'src', 'orchestrator.js')).href);
  const o = new mod.Orchestrator();
  let stages = [];
  try {
    stages = (await import(pathToFileURL(path.join(root, 'src', 'pipeline', 'game.js')).href)).GAME_STAGES;
  } catch {
    // 阶段清单拿不到也能跑
  }
  return {
    stages,
    run: (goal, opts) => o.runGame(goal, opts),
    status: () => o.gameStatus(),
    continue: (opts) => o.continueGame(opts),
    drill: (id) => o.drill(id),
    tools: () => o.toolsStatus(),
  };
}
