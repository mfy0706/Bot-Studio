// 游戏流水线桥接：复用旧 bot（E:\AIxiangmu\bot\src\orchestrator.js）的控制平面——
// 拆解 / 闸门 / 强制上报 / 证据链都在那边，这里只做类型化的转接，不重写。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface PipelineReport {
  error?: string;
  goal?: string;
  gameDir?: string;
  outcome?: string;
  pending?: null | {
    kind: 'answer' | 'approval' | 'waiver' | 'gate';
    stageName: string;
    ask: string;
    questions?: Array<{ key: string; question: string; recommended: string }>;
    blocking?: Array<{ name: string; reason: string }>;
  };
  waivers?: string[];
  stages?: Array<{ id: string; name: string; status: string; entryId: string | null }>;
  ohmygame?: string;
}

export interface OrchestratorLike {
  runGame(goal: string, opts?: { resume?: boolean }): Promise<PipelineReport>;
  continueGame(opts?: { answer?: string; decision?: string }): Promise<PipelineReport>;
  gameStatus(): PipelineReport;
  toolsStatus(): Record<string, unknown>;
  drill(id: string): unknown;
}

/** 旧 bot 的根目录默认是 studio/ 的上一级（E:\AIxiangmu\bot） */
export function defaultLegacyBotRoot(hereDir: string): string {
  return path.resolve(hereDir, '..', '..', '..');
}

export interface StageDef {
  id: string;
  name: string;
}

export async function loadOrchestrator(legacyBotRoot: string): Promise<OrchestratorLike> {
  const file = path.join(legacyBotRoot, 'src', 'orchestrator.js');
  if (!fs.existsSync(file)) {
    throw new Error(`找不到旧 bot 的编排器：${file}`);
  }
  const mod = (await import(pathToFileURL(file).href)) as { Orchestrator: new () => OrchestratorLike };
  const o = new mod.Orchestrator();
  try {
    const stages = (await import(pathToFileURL(path.join(legacyBotRoot, 'src', 'pipeline', 'game.js')).href)) as { GAME_STAGES: StageDef[] };
    (o as OrchestratorLike & { stageDefs?: StageDef[] }).stageDefs = stages.GAME_STAGES;
  } catch {
    // 阶段清单拿不到也能跑，只是"未开始"时没有空表
  }
  return o;
}
