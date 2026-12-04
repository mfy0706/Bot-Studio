// 额外 PATH：老板可以在设置里加"助手的其他文件夹"，探测和启动 CLI 时先查这些目录。
// 只影响本进程 spawn 出去的命令，不改系统环境变量。
let extra: string[] = [];

export function setExtraPaths(paths: string[]): void {
  extra = paths.map((p) => p.trim()).filter(Boolean);
}

export function extraPaths(): string[] {
  return [...extra];
}

export function cliEnv(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base = { ...process.env, ...(overrides ?? {}) };
  if (!extra.length) return base;
  const sep = process.platform === 'win32' ? ';' : ':';
  base.PATH = [...extra, base.PATH ?? base.Path ?? ''].filter(Boolean).join(sep);
  return base;
}