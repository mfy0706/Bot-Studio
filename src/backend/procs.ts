// 子进程登记簿：应用退出时按「进程树」杀干净。
// 为什么需要：Windows 上 child.kill() 只杀直接子进程，`cmd → node → ...` 的孙进程会残留，
// 表现就是老板关了窗口，助手/命令还在后台继续跑。
import { spawn, type ChildProcess } from 'node:child_process';

const alive = new Set<ChildProcess>();

/** 登记一个子进程；退出时统一清理（保留 spawn 的原始类型，stdout 等句柄不丢） */
export function track<T extends ChildProcess>(p: T): T {
  alive.add(p);
  p.once('exit', () => alive.delete(p));
  p.once('error', () => alive.delete(p));
  return p;
}

/** 杀一个子进程及其整棵子树 */
export function killTree(p: ChildProcess | null | undefined): void {
  if (!p || p.exitCode !== null || !p.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // 下面的 kill 兜底
    }
  }
  try {
    p.kill();
  } catch {
    // 已经没了
  }
}

/** 杀光所有登记在册的进程树，返回杀了几个 */
export function killAllTrees(): number {
  const all = [...alive];
  alive.clear();
  for (const p of all) killTree(p);
  return all.length;
}

export function aliveCount(): number {
  return alive.size;
}
