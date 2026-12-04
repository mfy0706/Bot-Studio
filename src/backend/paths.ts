// 数据目录：默认在用户目录下的 .bot-studio；可用 BOT_STUDIO_DATA_DIR 覆盖（测试用）。
import os from 'node:os';
import path from 'node:path';

export interface StudioPaths {
  dataDir: string;
  agentsRoot: string;
  sharedRoot: string;
  transfersRoot: string;
}

export function resolvePaths(dataDir = process.env.BOT_STUDIO_DATA_DIR): StudioPaths {
  const root = dataDir || path.join(os.homedir(), '.bot-studio');
  return {
    dataDir: root,
    agentsRoot: path.join(root, 'agents'),
    sharedRoot: path.join(root, 'shared'),
    transfersRoot: path.join(root, 'shared', 'transfers'),
  };
}
