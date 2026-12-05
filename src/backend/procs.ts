// 子进程登记簿：应用退出时按「进程树」杀干净。
// 为什么需要：Windows 上 child.kill() 只杀直接子进程，`cmd → node → ...` 的孙进程会残留；
// mac/linux 上同理，只发 SIGTERM 给直接子进程，它拉起的孙进程会继续跑（表现就是"退出后还没结束"）。
import { spawnSync, type ChildProcess } from 'node:child_process';

const alive = new Set<ChildProcess>();

/** 登记一个子进程；退出时统一清理（保留 spawn 的原始类型，stdout 等句柄不丢） */
export function track<T extends ChildProcess>(p: T): T {
  alive.add(p);
  p.once('exit', () => alive.delete(p));
  p.once('error', () => alive.delete(p));
  return p;
}

/** mac/linux：用 ps 把某个 pid 的所有后代捞出来（父在前、子在后） */
function posixDescendants(pid: number): number[] {
  try {
    const out = spawnSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8', windowsHide: true, timeout: 3_000 });
    const rows = String(out.stdout ?? '')
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number))
      .filter((r) => r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]));
    const children = new Map<number, number[]>();
    for (const [p, pp] of rows) {
      const arr = children.get(pp);
      if (arr) arr.push(p);
      else children.set(pp, [p]);
    }
    const res: number[] = [];
    const walk = (p: number) => {
      for (const c of children.get(p) ?? []) {
        res.push(c);
        walk(c);
      }
    };
    walk(pid);
    return res;
  } catch {
    return [];
  }
}

/** 杀一个子进程及其整棵子树 */
export function killTree(p: ChildProcess | null | undefined): void {
  if (!p || p.exitCode !== null || !p.pid) return;
  if (process.platform === 'win32') {
    try {
      // 必须同步等 taskkill 落地：异步 spawn 时主进程可能已经 exit，孙进程就漏杀了
      spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5_000 });
    } catch {
      // 下面的 kill 兜底
    }
    try {
      p.kill();
    } catch {
      // 已经没了
    }
    return;
  }
  // mac/linux：先杀最深的后代（倒序），再杀自己，避免杀了父进程后孙进程被 launchd 收养继续跑
  for (const pid of posixDescendants(p.pid).reverse()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 已经退出
    }
  }
  try {
    p.kill('SIGKILL');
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
